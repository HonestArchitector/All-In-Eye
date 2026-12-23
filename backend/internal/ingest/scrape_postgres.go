package ingest

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// PostgresScraper inspects tables from information_schema.tables using pure-stdlib
// PostgreSQL Wire Protocol v3 (supports trust, cleartext, and md5 authentication).
type PostgresScraper struct {
	TargetName string
	Host       string
	Port       int
	Database   string
	User       string
	Password   string
	Schemas    []string
}

func (s *PostgresScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "PostgreSQL"
}

func (s *PostgresScraper) Kind() string { return "postgres" }

func (s *PostgresScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	if strings.TrimSpace(s.Host) == "" || strings.TrimSpace(s.Database) == "" || strings.TrimSpace(s.User) == "" {
		return domain.IngestBatch{}, fmt.Errorf("postgres host, database, and user are required")
	}
	port := s.Port
	if port == 0 {
		port = 5432
	}
	schemas := s.Schemas
	if len(schemas) == 0 {
		schemas = []string{"public"}
	}

	tables, err := queryPostgresTables(ctx, net.JoinHostPort(s.Host, strconv.Itoa(port)), s.Database, s.User, s.Password, schemas)
	if err != nil {
		return domain.IngestBatch{}, fmt.Errorf("postgres information_schema scrape: %w", err)
	}

	sort.Strings(tables)
	containerID := SlugifyID("container", s.Name())
	batch := domain.IngestBatch{
		Containers: []domain.Container{
			{
				ID:   containerID,
				Name: s.Name(),
				Kind: domain.ContainerPostgres,
			},
		},
	}

	for _, tbl := range tables {
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          SlugifyID("res", containerID, "table", tbl),
			ContainerID: containerID,
			Name:        tbl,
			Kind:        domain.ResourceTable,
		})
	}
	return batch, nil
}

func queryPostgresTables(ctx context.Context, addr, database, user, password string, schemas []string) ([]string, error) {
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	}

	// Send StartupMessage (protocol 3.0 = 196608)
	if err := writePGStartup(conn, user, database); err != nil {
		return nil, err
	}

	// Read authentication / startup handshake until ReadyForQuery ('Z')
	for {
		msgType, payload, err := readPGMessage(conn)
		if err != nil {
			return nil, err
		}
		switch msgType {
		case 'R': // Authentication
			if len(payload) < 4 {
				return nil, fmt.Errorf("malformed postgres auth message")
			}
			authType := binary.BigEndian.Uint32(payload[:4])
			switch authType {
			case 0: // AuthenticationOk
			case 3: // CleartextPassword
				if err := writePGPassword(conn, password); err != nil {
					return nil, err
				}
			case 5: // MD5Password
				if len(payload) < 8 {
					return nil, fmt.Errorf("malformed postgres md5 salt")
				}
				salt := payload[4:8]
				hash := pgMD5Password(user, password, salt)
				if err := writePGPassword(conn, hash); err != nil {
					return nil, err
				}
			default:
				return nil, fmt.Errorf("unsupported postgres auth method %d (supported: trust, cleartext, md5)", authType)
			}
		case 'E': // ErrorResponse
			return nil, fmt.Errorf("postgres error: %s", parsePGError(payload))
		case 'Z': // ReadyForQuery
			goto sendQuery
		}
	}

sendQuery:
	quotedSchemas := make([]string, 0, len(schemas))
	for _, sc := range schemas {
		safe := strings.ReplaceAll(strings.TrimSpace(sc), "'", "''")
		if safe != "" {
			quotedSchemas = append(quotedSchemas, "'"+safe+"'")
		}
	}
	if len(quotedSchemas) == 0 {
		quotedSchemas = []string{"'public'"}
	}

	sql := fmt.Sprintf(
		"SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema IN (%s) ORDER BY table_schema, table_name",
		strings.Join(quotedSchemas, ","),
	)
	if err := writePGSimpleQuery(conn, sql); err != nil {
		return nil, err
	}

	var tables []string
	multiSchema := len(quotedSchemas) > 1

	for {
		msgType, payload, err := readPGMessage(conn)
		if err != nil {
			return nil, err
		}
		switch msgType {
		case 'D': // DataRow
			cols, err := parsePGDataRow(payload)
			if err != nil {
				return nil, err
			}
			if len(cols) >= 2 {
				name := cols[1]
				if multiSchema && cols[0] != "" && cols[0] != "public" {
					name = cols[0] + "." + cols[1]
				}
				if name != "" {
					tables = append(tables, name)
				}
			}
		case 'E':
			return nil, fmt.Errorf("postgres query error: %s", parsePGError(payload))
		case 'Z': // ReadyForQuery (query complete)
			// Send Terminate ('X') politely
			_, _ = conn.Write([]byte{'X', 0, 0, 0, 4})
			return tables, nil
		}
	}
}

func writePGStartup(w io.Writer, user, database string) error {
	var body bytes.Buffer
	_ = binary.Write(&body, binary.BigEndian, int32(196608)) // 3.0
	body.WriteString("user\x00" + user + "\x00")
	body.WriteString("database\x00" + database + "\x00")
	body.WriteByte(0)

	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(body.Len()+4))
	frame.Write(body.Bytes())
	_, err := w.Write(frame.Bytes())
	return err
}

func writePGPassword(w io.Writer, password string) error {
	var frame bytes.Buffer
	frame.WriteByte('p')
	_ = binary.Write(&frame, binary.BigEndian, int32(len(password)+1+4))
	frame.WriteString(password)
	frame.WriteByte(0)
	_, err := w.Write(frame.Bytes())
	return err
}

func writePGSimpleQuery(w io.Writer, query string) error {
	var frame bytes.Buffer
	frame.WriteByte('Q')
	_ = binary.Write(&frame, binary.BigEndian, int32(len(query)+1+4))
	frame.WriteString(query)
	frame.WriteByte(0)
	_, err := w.Write(frame.Bytes())
	return err
}

func readPGMessage(r io.Reader) (byte, []byte, error) {
	var header [5]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return 0, nil, err
	}
	msgType := header[0]
	length := int(binary.BigEndian.Uint32(header[1:5]))
	if length < 4 || length > 16<<20 {
		return 0, nil, fmt.Errorf("invalid postgres message length %d", length)
	}
	payload := make([]byte, length-4)
	if len(payload) > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return 0, nil, err
		}
	}
	return msgType, payload, nil
}

func parsePGDataRow(payload []byte) ([]string, error) {
	r := bytes.NewReader(payload)
	var colCount int16
	if err := binary.Read(r, binary.BigEndian, &colCount); err != nil {
		return nil, err
	}
	cols := make([]string, 0, colCount)
	for i := int16(0); i < colCount; i++ {
		var colLen int32
		if err := binary.Read(r, binary.BigEndian, &colLen); err != nil {
			return nil, err
		}
		if colLen < 0 {
			cols = append(cols, "")
			continue
		}
		buf := make([]byte, colLen)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		cols = append(cols, string(buf))
	}
	return cols, nil
}

func parsePGError(payload []byte) string {
	parts := bytes.Split(payload, []byte{0})
	for _, p := range parts {
		if len(p) > 1 && p[0] == 'M' {
			return string(p[1:])
		}
	}
	return "unknown error"
}

func pgMD5Password(user, password string, salt []byte) string {
	inner := md5.Sum([]byte(password + user))
	innerHex := hex.EncodeToString(inner[:])
	outer := md5.Sum(append([]byte(innerHex), salt...))
	return "md5" + hex.EncodeToString(outer[:])
}
