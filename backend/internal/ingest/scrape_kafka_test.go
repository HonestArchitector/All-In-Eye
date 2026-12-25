package ingest

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
)

func TestParseKafkaMetadataResponseV1BoundsValidation(t *testing.T) {
	t.Run("negative_topic_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))  // correlation_id
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // broker_count
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // controller_id
		_ = binary.Write(&buf, binary.BigEndian, int32(-1)) // topic_count
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "topic count") {
			t.Fatalf("expected invalid topic count error, got %v", err)
		}
	})

	t.Run("huge_topic_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))
		_ = binary.Write(&buf, binary.BigEndian, int32(0))
		_ = binary.Write(&buf, binary.BigEndian, int32(0))
		_ = binary.Write(&buf, binary.BigEndian, int32(2_000_000_000))
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "topic count") {
			t.Fatalf("expected invalid topic count error, got %v", err)
		}
	})

	t.Run("huge_broker_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))
		_ = binary.Write(&buf, binary.BigEndian, int32(2_000_000_000))
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "broker count") {
			t.Fatalf("expected invalid broker count error, got %v", err)
		}
	})

	t.Run("negative_partition_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))  // correlation_id
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // broker_count
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // controller_id
		_ = binary.Write(&buf, binary.BigEndian, int32(1))  // topic_count
		_ = binary.Write(&buf, binary.BigEndian, int16(0))  // error_code
		_ = binary.Write(&buf, binary.BigEndian, int16(3))  // topic name length
		buf.WriteString("foo")                              // topic name
		buf.WriteByte(0)                                    // is_internal
		_ = binary.Write(&buf, binary.BigEndian, int32(-5)) // part_count
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "partition count") {
			t.Fatalf("expected invalid partition count error, got %v", err)
		}
	})
}
