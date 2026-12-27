import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_YAML_BYTES,
  SAMPLE_COMPOSE_YAML,
  SAMPLE_K8S_YAML,
  parseClientYamlFiles,
} from "./parseClientYaml.ts";

describe("parseClientYamlFiles", () => {
  it("parses SAMPLE_COMPOSE_YAML with services, containers, edges, and labels", () => {
    const res = parseClientYamlFiles([
      { name: "docker-compose.yml", content: SAMPLE_COMPOSE_YAML },
    ]);

    assert.equal(res.format, "compose");
    assert.equal(res.fileCount, 1);
    assert.equal(res.topology.schemaVersion, "1.0.0");

    const svcNames = res.topology.services.map((s) => s.name);
    assert.deepEqual(svcNames, [
      "api-gateway",
      "notification-worker",
      "orders-service",
      "payments-service",
    ]);

    const contKinds = res.topology.containers.map((c) => c.kind).sort();
    assert.deepEqual(contKinds, ["kafka", "postgres", "redis"]);

    const orders = res.topology.services.find((s) => s.name === "orders-service");
    assert.equal(orders?.owner, "commerce-team");
    assert.equal(orders?.domain, "orders");
    assert.equal(orders?.source, "compose");

    assert.ok(
      res.topology.edges.some((e) => e.from === "svc:orders-service" && e.to === "container:postgres")
    );
    assert.ok(
      res.topology.edges.some((e) => e.from === "svc:payments-service" && e.to === "container:postgres")
    );
  });

  it("parses SAMPLE_K8S_YAML with Ingress, Deployments, StatefulSets, Services, and catalog metadata", () => {
    const res = parseClientYamlFiles([{ name: "stack.yaml", content: SAMPLE_K8S_YAML }]);

    assert.equal(res.format, "kubernetes");
    assert.equal(res.topology.containers.length, 3);

    const orders = res.topology.services.find((s) => s.id === "svc:orders-api");
    assert.ok(orders);
    assert.equal(orders.owner, "commerce-team");
    assert.equal(orders.domain, "orders");
    assert.equal(orders.catalog?.tier, "tier-1");
    assert.equal(orders.catalog?.repoUrl, "https://github.com/acme/orders-api");

    assert.ok(
      res.topology.edges.some((e) => e.from === "svc:ingress-public-edge" && e.to === "svc:orders-api")
    );
    assert.ok(
      res.topology.edges.some((e) => e.from === "svc:orders-api" && e.to === "container:postgres")
    );
    assert.ok(
      res.topology.edges.some((e) => e.from === "svc:billing-api" && e.to === "container:postgres")
    );
  });

  it("merges Compose and Kubernetes files and deduplicates shared containers", () => {
    const res = parseClientYamlFiles([
      { name: "docker-compose.yml", content: SAMPLE_COMPOSE_YAML },
      { name: "k8s.yaml", content: SAMPLE_K8S_YAML },
    ]);

    assert.equal(res.format, "mixed");
    assert.equal(res.fileCount, 2);
    const pgContainers = res.topology.containers.filter((c) => c.id === "container:postgres");
    assert.equal(pgContainers.length, 1);
  });

  it("allows safe flat Compose x- extension anchors", () => {
    const yaml = `
x-defaults: &defaults
  restart: unless-stopped
services:
  web:
    image: nginx:alpine
    depends_on:
      - api
  api:
    image: acme/api:1.0
    environment:
      APP_ENV: prod
  meta: *defaults
`;
    const res = parseClientYamlFiles([{ name: "compose.yml", content: yaml }]);
    assert.equal(res.format, "compose");
    assert.ok(res.topology.services.some((s) => s.name === "web"));
  });

  it("rejects payloads larger than 2 MiB", () => {
    const big = `services:\n  app:\n    image: "${"a".repeat(MAX_YAML_BYTES)}"\n`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "huge.yml", content: big }]),
      /maximum file size/i
    );

    const half = `services:\n  app:\n    image: "${"a".repeat(MAX_YAML_BYTES / 2 + 100)}"\n`;
    assert.throws(
      () =>
        parseClientYamlFiles([
          { name: "part1.yml", content: half },
          { name: "part2.yml", content: half },
        ]),
      /combined yaml payload exceeds/i
    );
  });

  it("rejects billion-laughs exponential alias bombs", () => {
    const bomb = `
lol: &a ["lol", "lol", "lol", "lol"]
lol1: &b [*a, *a, *a, *a]
lol2: &c [*b, *b, *b, *b]
services:
  app:
    image: nginx
    labels: *c
`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "bomb.yml", content: bomb }]),
      /nested alias/i
    );
  });

  it("rejects flat alias expansion bombs exceeding 50,000 expanded nodes", () => {
    const items = Array.from({ length: 1800 }, (_, i) => `k${i}`).join(", ");
    const refs = Array.from({ length: 30 }, (_, i) => `  r${i}: *big`).join("\n");
    const yaml = `
x-big: &big [${items}]
services:
  app:
    image: nginx
${refs}
`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "expand.yml", content: yaml }]),
      /expanded node count/i
    );
  });

  it("rejects nested alias inside an anchored subtree", () => {
    const yaml = `
x-a: &a
  k: v
x-b: &b
  nested: *a
services:
  app:
    image: nginx
`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "nested.yml", content: yaml }]),
      /nested alias/i
    );
  });

  it("rejects nesting depth greater than 32", () => {
    let deep = "leaf";
    for (let i = 0; i < 35; i += 1) {
      deep = `{ a: ${deep} }`;
    }
    const yaml = `services:\n  app:\n    image: nginx\n    labels: ${deep}\n`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "deep.yml", content: yaml }]),
      /nesting depth/i
    );
  });

  it("rejects more than 200 Kubernetes documents and more than 1 Compose document", () => {
    const k8sDocs = Array.from(
      { length: 201 },
      (_, i) => `kind: Service\nmetadata:\n  name: svc-${i}\n`
    ).join("\n---\n");
    assert.throws(
      () => parseClientYamlFiles([{ name: "many-k8s.yaml", content: k8sDocs }]),
      /document count/i
    );

    const multiCompose = `services:\n  a:\n    image: app:1\n---\nservices:\n  b:\n    image: app:2\n`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "multi-compose.yml", content: multiCompose }]),
      /single yaml document/i
    );
  });

  it("blocks __proto__, constructor, and prototype keys without polluting Object.prototype", () => {
    const yaml = `
services:
  __proto__:
    image: evil:1
  constructor:
    image: evil:2
  prototype:
    image: evil:3
  safe-api:
    image: acme/api:1.0
    labels:
      __proto__: polluted
      constructor: polluted
      prototype: polluted
      owner: core
`;
    const res = parseClientYamlFiles([{ name: "proto.yml", content: yaml }]);
    assert.deepEqual(res.topology.services.map((s) => s.name), ["safe-api"]);
    assert.equal(res.topology.services[0].owner, "core");
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it("strips unsafe javascript: URLs from Kubernetes catalog annotations", () => {
    const yaml = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-api
  namespace: prod
  annotations:
    aine.dev/repo: "javascript:alert(1)"
    aine.dev/runbook: "data:text/html,<script>alert(1)</script>"
    aine.dev/dashboard: "https://grafana.acme.example/d/web"
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: web-api
          image: acme/web-api:1.0
`;
    const res = parseClientYamlFiles([{ name: "xss.yaml", content: yaml }]);
    const svc = res.topology.services.find((s) => s.name === "web-api");
    assert.ok(svc?.catalog);
    assert.equal(svc.catalog.repoUrl, undefined);
    assert.equal(svc.catalog.runbookUrl, undefined);
    assert.equal(svc.catalog.dashboardUrl, "https://grafana.acme.example/d/web");
  });

  it("handles large flat YAML quickly (< 1000 ms) and rejects duplicate keys in O(N)", () => {
    const labels10k = Array.from({ length: 10_000 }, (_, i) => `      k${i}: v${i}`).join("\n");
    const yaml10k = `services:\n  api:\n    image: acme/api:1\n    labels:\n${labels10k}\n`;
    const t0 = performance.now();
    const okRes = parseClientYamlFiles([{ name: "large-ok.yml", content: yaml10k }]);
    const okMs = performance.now() - t0;
    assert.equal(okRes.topology.services.length, 1);
    assert.ok(okMs < 1000, `Expected 10k-key YAML < 1000 ms, took ${okMs.toFixed(1)} ms`);

    const labels20k = Array.from({ length: 20_000 }, (_, i) => `      k${i}: v${i}`).join("\n");
    const yaml20k = `services:\n  api:\n    image: acme/api:1\n    labels:\n${labels20k}\n`;
    const t1 = performance.now();
    assert.throws(
      () => parseClientYamlFiles([{ name: "large-over.yml", content: yaml20k }]),
      /node count/i
    );
    const overMs = performance.now() - t1;
    assert.ok(overMs < 1000, `Expected 20k-key rejection < 1000 ms, took ${overMs.toFixed(1)} ms`);

    const dup = `services:\n  api:\n    image: acme/api:1\n  api:\n    image: acme/api:2\n`;
    assert.throws(
      () => parseClientYamlFiles([{ name: "dup.yml", content: dup }]),
      /duplicate yaml key/i
    );
  });

  it("enforces cumulative Kubernetes document limit across multiple files", () => {
    const makeBatch = (offset: number) =>
      Array.from(
        { length: 150 },
        (_, i) => `kind: Service\nmetadata:\n  name: svc-${offset + i}\n`
      ).join("\n---\n");
    assert.throws(
      () =>
        parseClientYamlFiles([
          { name: "batch1.yaml", content: makeBatch(0) },
          { name: "batch2.yaml", content: makeBatch(150) },
        ]),
      /cumulative document count/i
    );
  });

  it("rejects/ignores __proto__ and constructor in Kubernetes metadata and env names", () => {
    const yaml = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: __proto__
  namespace: constructor
spec:
  template:
    spec:
      containers:
        - name: bad
          image: evil:1
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: good-api
  namespace: constructor
spec:
  replicas: 2
  status:
    readyReplicas: 0
  template:
    spec:
      containers:
        - name: good-api
          image: acme/good:1
          env:
            - name: __proto__
              value: polluted
`;
    const res = parseClientYamlFiles([{ name: "k8s-proto.yaml", content: yaml }]);
    assert.deepEqual(res.topology.services.map((s) => s.name), ["good-api"]);
    assert.equal(res.topology.services[0].owner, undefined);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it("unpacks Kubernetes List and disambiguates multi-namespace and Compose case/slug collisions", () => {
    const k8sList = `
apiVersion: v1
kind: List
items:
  - apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: api
      namespace: prod
    spec:
      replicas: 2
      template:
        spec:
          containers:
            - name: api
              image: acme/api:1
    status:
      readyReplicas: 0
  - apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: api
      namespace: staging
    spec:
      replicas: 1
      template:
        spec:
          containers:
            - name: api
              image: acme/api:2
`;
    const k8sRes = parseClientYamlFiles([{ name: "list.yaml", content: k8sList }]);
    assert.equal(k8sRes.topology.services.length, 2);
    assert.equal(new Set(k8sRes.topology.services.map((s) => s.id)).size, 2);
    assert.equal(k8sRes.topology.services.find((s) => s.domain === "prod")?.health, "Degraded");

    const composeCollisions = `
services:
  api:
    image: acme/api:1
  API:
    image: acme/api:2
  "my app":
    image: acme/app:1
  my-app:
    image: acme/app:2
`;
    const compRes = parseClientYamlFiles([{ name: "collide.yml", content: composeCollisions }]);
    assert.equal(compRes.topology.services.length, 4);
    assert.equal(new Set(compRes.topology.services.map((s) => s.id)).size, 4);
  });

  it("avoids false env-var edges and excludes management UIs from infrastructure containers", () => {
    const yaml = `
services:
  api:
    image: acme/api:1
    environment:
      LOG_PREFIX: "api:info"
      REDIRECT: "https://my-app:8080/cb"
      FEATURE_FLAG: enable-ordering-v2
      BROKER: kafka:9092
  app:
    image: acme/app:1
  ordering:
    image: acme/ordering:1
  kafka:
    image: apache/kafka:3.7
  kafka-ui:
    image: provectuslabs/kafka-ui:latest
`;
    const res = parseClientYamlFiles([{ name: "clean-edges.yml", content: yaml }]);
    assert.equal(res.topology.containers.length, 1);
    assert.equal(res.topology.containers[0].kind, "kafka");
    assert.ok(res.topology.services.some((s) => s.name === "kafka-ui"));
    assert.deepEqual(
      res.topology.edges.map((e) => `${e.from}->${e.to}`),
      ["svc:api->container:kafka"]
    );
  });

  it("rejects empty separator-only YAML files", () => {
    assert.throws(
      () => parseClientYamlFiles([{ name: "empty.yaml", content: "---\n---\n" }]),
      /contains no documents/i
    );
  });

  it("extracts owners using unified priority across Compose and Kubernetes", () => {
    const compose = `
services:
  alpha:
    image: acme/alpha:1
    labels:
      aine.dev/owner: "aine-owner"
      owner: "plain-owner"
      com.aine.owner: "com-aine"
      org.opencontainers.image.authors: "oci-author"
  beta:
    image: acme/beta:1
    labels:
      - "com.aine.owner=com-aine-beta"
      - "org.opencontainers.image.authors=oci-author"
  gamma:
    image: acme/gamma:1
    labels:
      - "org.opencontainers.image.authors=oci-gamma"
      - "app.kubernetes.io/part-of=part-of-fallback"
`;
    const compRes = parseClientYamlFiles([{ name: "owners.yml", content: compose }]);
    const byName = new Map(compRes.topology.services.map((s) => [s.name, s.owner]));
    assert.equal(byName.get("alpha"), "aine-owner");
    assert.equal(byName.get("beta"), "com-aine-beta");
    assert.equal(byName.get("gamma"), "oci-gamma");

    const k8s = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ann-svc
  namespace: ns-fallback
  annotations:
    aine.dev/owner: "ann-owner"
    backstage.io/source-location: "url:https://github.com/acme/ann-svc"
  labels:
    aine.dev/owner: "lbl-aine-owner"
    owner: "lbl-owner"
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/ann-svc:1
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: lbl-svc
  namespace: ns-fallback
  labels:
    aine.dev/owner: "lbl-aine-owner"
    owner: "lbl-owner"
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/lbl-svc:1
---
apiVersion: v1
kind: Service
metadata:
  name: standalone-svc
  namespace: ns-fallback
  annotations:
    aine.dev/owner: "standalone-owner"
`;
    const k8sRes = parseClientYamlFiles([{ name: "k8s-owners.yaml", content: k8s }]);
    const k8sByName = new Map(k8sRes.topology.services.map((s) => [s.name, s.owner]));
    assert.equal(k8sByName.get("ann-svc"), "ann-owner");
    assert.equal(k8sByName.get("lbl-svc"), "lbl-aine-owner");
    assert.equal(k8sByName.get("standalone-svc"), "standalone-owner");
    const annSvc = k8sRes.topology.services.find((s) => s.name === "ann-svc");
    assert.equal(annSvc?.catalog?.repoUrl, "https://github.com/acme/ann-svc");
  });

  it("normalizes canonical Compose container aliases, avoids collisions, and merges with K8s", () => {
    const aliasCompose = `
services:
  db:
    image: postgres:16
  cache:
    image: redis:7
  orders-db:
    image: postgres:16
  api:
    image: acme/api:1
    depends_on:
      - db
      - cache
      - orders-db
`;
    const aliasRes = parseClientYamlFiles([{ name: "docker-compose.yml", content: aliasCompose }]);
    const byId = new Map(aliasRes.topology.containers.map((c) => [c.id, c]));
    assert.equal(byId.get("container:postgres")?.name, "PostgreSQL");
    assert.equal(byId.get("container:redis")?.name, "Redis");
    assert.equal(byId.get("container:orders-db")?.name, "orders-db");
    assert.ok(
      aliasRes.topology.edges.some((e) => e.from === "svc:api" && e.to === "container:postgres")
    );

    const collidingCompose = `
services:
  db:
    image: postgres:16
  postgres:
    image: postgres:16
`;
    const collideRes = parseClientYamlFiles([
      { name: "docker-compose.yml", content: collidingCompose },
    ]);
    assert.equal(collideRes.topology.containers.length, 2);
    assert.deepEqual(
      collideRes.topology.containers.map((c) => c.id).sort(),
      ["container:db", "container:postgres"]
    );

    const mergedRes = parseClientYamlFiles([
      { name: "docker-compose.yml", content: aliasCompose },
      { name: "k8s.yaml", content: SAMPLE_K8S_YAML },
    ]);
    assert.equal(mergedRes.format, "mixed");
    assert.equal(
      mergedRes.topology.containers.filter((c) => c.id === "container:postgres").length,
      1
    );
    assert.equal(
      mergedRes.topology.containers.filter((c) => c.id === "container:redis").length,
      1
    );
  });

  it("matches K8s .svc and .svc.cluster.local FQDNs while rejecting host-boundary false positives", () => {
    const k8s = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ledger-api
  namespace: core-ledger
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/ledger-api:1.0
          env:
            - name: FRAUD_URL
              value: "http://fraud-engine.risk-fraud.svc:8080/v1/score"
            - name: DATABASE_URL
              value: "postgres://postgres-primary.core-ledger.svc.cluster.local:5432/ledger"
            - name: KAFKA_BROKERS
              value: "kafka-brokers.core-ledger.svc:9092"
            - name: RAPID_URL
              value: "http://rapid:8080"
            - name: FOO_BAR_URL
              value: "http://foo-bar.svc:8080"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: fraud-engine
  namespace: risk-fraud
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/fraud-engine:1.0
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: core-ledger
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/api:1.0
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: foo
  namespace: core-ledger
spec:
  template:
    spec:
      containers:
        - name: app
          image: acme/foo:1.0
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres-primary
  namespace: core-ledger
spec:
  template:
    spec:
      containers:
        - name: postgres
          image: postgres:16
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: kafka-brokers
  namespace: core-ledger
spec:
  template:
    spec:
      containers:
        - name: kafka
          image: bitnami/kafka:3.7
`;
    const res = parseClientYamlFiles([{ name: "fqdn-stack.yaml", content: k8s }]);
    const edgeTargetsFromLedger = new Set(
      res.topology.edges.filter((e) => e.from === "svc:ledger-api").map((e) => e.to)
    );

    assert.ok(edgeTargetsFromLedger.has("svc:fraud-engine"), "should match .svc HTTP FQDN");
    assert.ok(
      edgeTargetsFromLedger.has("container:postgres"),
      "should match .svc.cluster.local Postgres FQDN"
    );
    assert.ok(
      edgeTargetsFromLedger.has("container:kafka"),
      "should match .svc Kafka host:port FQDN"
    );
    assert.equal(
      edgeTargetsFromLedger.has("svc:api"),
      false,
      "must not match rapid:8080 against api"
    );
    assert.equal(
      edgeTargetsFromLedger.has("svc:foo"),
      false,
      "must not match foo-bar.svc:8080 against foo"
    );
  });
});
