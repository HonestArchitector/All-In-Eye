import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseConnectInput } from "./connectParser.ts";

describe("parseConnectInput", () => {
  it("parses PostgreSQL URIs with credentials and sslmode", () => {
    const res = parseConnectInput("postgresql://ro_user:p%40ss@db.prod.internal:5433/orders?sslmode=verify-full");
    assert.equal(res.error, undefined);
    assert.equal(res.kind, "postgres");
    assert.equal(res.host, "db.prod.internal");
    assert.equal(res.port, 5433);
    assert.equal(res.database, "orders");
    assert.equal(res.username, "ro_user");
    assert.equal(res.password, "p@ss");
    assert.equal(res.sslMode, "verify-full");
  });

  it("parses comma-separated Kafka brokers", () => {
    const res = parseConnectInput("broker-1.internal:9092, broker-2.internal:9093");
    assert.equal(res.error, undefined);
    assert.equal(res.kind, "kafka");
    assert.deepEqual(res.brokers, ["broker-1.internal:9092", "broker-2.internal:9093"]);
  });

  it("maps AMQP URI to RabbitMQ Management HTTP API", () => {
    const res = parseConnectInput("amqps://guest:secret@mq.internal:5671/payments");
    assert.equal(res.error, undefined);
    assert.equal(res.kind, "rabbitmq");
    assert.equal(res.managementUrl, "https://mq.internal:15672");
    assert.equal(res.vhost, "payments");
    assert.equal(res.username, "guest");
    assert.equal(res.password, "secret");
    assert.equal(res.tls, true);
  });

  it("parses Redis and Rediss URIs", () => {
    const res = parseConnectInput("rediss://obs:tok@cache.internal:6380");
    assert.equal(res.error, undefined);
    assert.equal(res.kind, "redis");
    assert.equal(res.host, "cache.internal");
    assert.equal(res.port, 6380);
    assert.equal(res.tls, true);
    assert.equal(res.username, "obs");
    assert.equal(res.password, "tok");
  });

  it("auto-detects bare host:port by standard port numbers", () => {
    assert.equal(parseConnectInput("pg.local:5432").kind, "postgres");
    assert.equal(parseConnectInput("kfk.local:9092").kind, "kafka");
    assert.equal(parseConnectInput("kfk.local:29092").kind, "kafka");
    assert.equal(parseConnectInput("rmq.local:15672").kind, "rabbitmq");
    assert.equal(parseConnectInput("rmq.local:5672").managementUrl, "http://rmq.local:15672");
    assert.equal(parseConnectInput("rds.local:6379").kind, "redis");
    assert.equal(parseConnectInput("rds.local:6380").tls, true);
  });

  it("explicitly rejects dangerous non-TCP schemes", () => {
    for (const bad of [
      "unix:///var/run/docker.sock",
      "file:///etc/passwd",
      "gopher://127.0.0.1:6379/_INFO",
      "gopher:127.0.0.1:6379",
      "file:/etc/passwd",
      "unix:/var/run/docker.sock",
      "ftp://example.com/data",
      "javascript:alert(1)",
      "data:text/plain,hello",
    ]) {
      const res = parseConnectInput(bad);
      assert.ok(res.error, `expected error for ${bad}`);
      assert.match(res.error ?? "", /SSRF|blocked/i);
    }
  });
});
