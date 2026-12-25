package ingest

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"sort"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// KafkaScraper queries Kafka broker metadata via pure-stdlib Kafka Wire Protocol (MetadataRequest v1)
// to discover topics without external driver dependencies.
type KafkaScraper struct {
	TargetName      string
	Brokers         []string
	ExcludeInternal bool
	DialContext     func(ctx context.Context, network, addr string) (net.Conn, error)
}

func (s *KafkaScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "Kafka"
}

func (s *KafkaScraper) Kind() string { return "kafka" }

func (s *KafkaScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	if len(s.Brokers) == 0 {
		return domain.IngestBatch{}, fmt.Errorf("kafka brokers list is empty")
	}

	var topics []string
	var lastErr error
	for _, broker := range s.Brokers {
		t, err := fetchKafkaTopicsMetadataV1WithDialer(ctx, strings.TrimSpace(broker), s.ExcludeInternal, s.DialContext)
		if err == nil {
			topics = t
			lastErr = nil
			break
		}
		lastErr = err
	}
	if lastErr != nil {
		return domain.IngestBatch{}, fmt.Errorf("kafka metadata scrape: %w", lastErr)
	}

	sort.Strings(topics)
	containerID := SlugifyID("container", s.Name())
	batch := domain.IngestBatch{
		Containers: []domain.Container{
			{
				ID:   containerID,
				Name: s.Name(),
				Kind: domain.ContainerKafka,
			},
		},
	}

	for _, topic := range topics {
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          SlugifyID("res", containerID, "topic", topic),
			ContainerID: containerID,
			Name:        topic,
			Kind:        domain.ResourceTopic,
		})
	}
	return batch, nil
}

// fetchKafkaTopicsMetadataV1 sends a MetadataRequest (API Key 3, Version 1) with null topics array (-1)
// to fetch all topics from the broker and parses the MetadataResponse v1 payload.
func fetchKafkaTopicsMetadataV1(ctx context.Context, addr string, excludeInternal bool) ([]string, error) {
	return fetchKafkaTopicsMetadataV1WithDialer(ctx, addr, excludeInternal, nil)
}

func fetchKafkaTopicsMetadataV1WithDialer(ctx context.Context, addr string, excludeInternal bool, dialCtx func(ctx context.Context, network, addr string) (net.Conn, error)) ([]string, error) {
	if dialCtx == nil {
		var dialer net.Dialer
		dialCtx = dialer.DialContext
	}
	conn, err := dialCtx(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(6 * time.Second))
	}

	// Build MetadataRequest v1:
	// api_key (int16=3), api_version (int16=1), correlation_id (int32=1),
	// client_id (string="aine"), topics (int32=-1 for all topics).
	var body bytes.Buffer
	_ = binary.Write(&body, binary.BigEndian, int16(3))
	_ = binary.Write(&body, binary.BigEndian, int16(1))
	_ = binary.Write(&body, binary.BigEndian, int32(1))
	clientID := "aine"
	_ = binary.Write(&body, binary.BigEndian, int16(len(clientID)))
	body.WriteString(clientID)
	_ = binary.Write(&body, binary.BigEndian, int32(-1))

	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(body.Len()))
	frame.Write(body.Bytes())

	if _, err := conn.Write(frame.Bytes()); err != nil {
		return nil, fmt.Errorf("write kafka metadata request: %w", err)
	}

	var respSize int32
	if err := binary.Read(conn, binary.BigEndian, &respSize); err != nil {
		return nil, fmt.Errorf("read kafka response size: %w", err)
	}
	if respSize <= 0 || respSize > 16<<20 {
		return nil, fmt.Errorf("invalid kafka response size: %d", respSize)
	}

	payload := make([]byte, respSize)
	if _, err := io.ReadFull(conn, payload); err != nil {
		return nil, fmt.Errorf("read kafka response payload: %w", err)
	}

	return parseKafkaMetadataResponseV1(payload, excludeInternal)
}

const maxKafkaItems = 50000

func parseKafkaMetadataResponseV1(payload []byte, excludeInternal bool) ([]string, error) {
	r := bytes.NewReader(payload)

	// correlation_id (int32)
	var corrID int32
	if err := binary.Read(r, binary.BigEndian, &corrID); err != nil {
		return nil, err
	}

	// brokers array: [node_id(int32), host(string), port(int32), rack(nullable_string)]
	var brokerCount int32
	if err := binary.Read(r, binary.BigEndian, &brokerCount); err != nil {
		return nil, err
	}
	if brokerCount < 0 || brokerCount > maxKafkaItems {
		return nil, fmt.Errorf("invalid kafka broker count: %d", brokerCount)
	}
	for i := int32(0); i < brokerCount; i++ {
		var nodeID int32
		if err := binary.Read(r, binary.BigEndian, &nodeID); err != nil {
			return nil, err
		}
		if _, err := readKafkaString(r); err != nil {
			return nil, err
		}
		var port int32
		if err := binary.Read(r, binary.BigEndian, &port); err != nil {
			return nil, err
		}
		if _, err := readKafkaString(r); err != nil {
			return nil, err
		}
	}

	// controller_id (int32)
	var controllerID int32
	if err := binary.Read(r, binary.BigEndian, &controllerID); err != nil {
		return nil, err
	}

	// topics array: [error_code(int16), name(string), is_internal(bool), partitions(...)]
	var topicCount int32
	if err := binary.Read(r, binary.BigEndian, &topicCount); err != nil {
		return nil, err
	}
	if topicCount < 0 || topicCount > maxKafkaItems {
		return nil, fmt.Errorf("invalid kafka topic count: %d", topicCount)
	}
	initialCap := int(topicCount)
	if maxCap := r.Len() / 4; initialCap > maxCap {
		initialCap = maxCap
	}
	if initialCap < 0 {
		initialCap = 0
	}

	topics := make([]string, 0, initialCap)
	for i := int32(0); i < topicCount; i++ {
		var errCode int16
		if err := binary.Read(r, binary.BigEndian, &errCode); err != nil {
			return nil, err
		}
		name, err := readKafkaString(r)
		if err != nil {
			return nil, err
		}
		var isInternal byte
		if err := binary.Read(r, binary.BigEndian, &isInternal); err != nil {
			return nil, err
		}

		// Skip partitions array
		var partCount int32
		if err := binary.Read(r, binary.BigEndian, &partCount); err != nil {
			return nil, err
		}
		if partCount < 0 || partCount > maxKafkaItems {
			return nil, fmt.Errorf("invalid kafka partition count: %d", partCount)
		}
		for p := int32(0); p < partCount; p++ {
			// error_code(2) + partition_id(4) + leader(4) = 10 bytes
			if _, err := r.Seek(10, io.SeekCurrent); err != nil {
				return nil, err
			}
			// replicas array of int32
			if err := skipKafkaInt32Array(r); err != nil {
				return nil, err
			}
			// isr array of int32
			if err := skipKafkaInt32Array(r); err != nil {
				return nil, err
			}
		}

		if errCode != 0 || name == "" {
			continue
		}
		if excludeInternal && (isInternal != 0 || strings.HasPrefix(name, "__")) {
			continue
		}
		topics = append(topics, name)
	}
	return topics, nil
}

func readKafkaString(r *bytes.Reader) (string, error) {
	var length int16
	if err := binary.Read(r, binary.BigEndian, &length); err != nil {
		return "", err
	}
	if length <= 0 {
		return "", nil
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil {
		return "", err
	}
	return string(buf), nil
}

func skipKafkaInt32Array(r *bytes.Reader) error {
	var count int32
	if err := binary.Read(r, binary.BigEndian, &count); err != nil {
		return err
	}
	if count <= 0 {
		return nil
	}
	_, err := r.Seek(int64(count)*4, io.SeekCurrent)
	return err
}
