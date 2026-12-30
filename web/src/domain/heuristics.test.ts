import assert from "node:assert/strict";
import test from "node:test";
import {
  filterFindingsForNode,
  formatConfidencePercent,
  formatHeuristicKindLabel,
  getFindingHighlightSets,
} from "./heuristics.ts";
import type { HeuristicFinding } from "./types.ts";

const SAMPLE_FINDINGS: HeuristicFinding[] = [
  {
    id: "finding:shared_db_table:res:pg:orders",
    kind: "shared_db_table",
    title: "Shared Database Table: orders",
    fact: "2 services write to orders",
    confidence: 0.92,
    confidenceLevel: "high",
    evidence: ["Service A writes", "Service B writes"],
    nodeIds: ["res:pg:orders", "svc:a", "svc:b"],
    edgeIds: ["e1", "e2"],
  },
  {
    id: "finding:orphan_resource:res:kafka:dead",
    kind: "orphan_resource",
    title: "Orphan Topic: dead",
    fact: "0 consumers",
    confidence: 0.86,
    confidenceLevel: "high",
    evidence: ["Producers: Service A"],
    nodeIds: ["res:kafka:dead", "svc:a"],
    edgeIds: ["e3"],
  },
];

test("getFindingHighlightSets returns empty sets when disabled", () => {
  const res = getFindingHighlightSets(SAMPLE_FINDINGS, false, null);
  assert.equal(res.nodeIds.size, 0);
  assert.equal(res.edgeIds.size, 0);
});

test("getFindingHighlightSets highlights all or single active finding", () => {
  const all = getFindingHighlightSets(SAMPLE_FINDINGS, true, null);
  assert.equal(all.nodeIds.size, 4);
  assert.equal(all.edgeIds.size, 3);

  const one = getFindingHighlightSets(
    SAMPLE_FINDINGS,
    true,
    "finding:orphan_resource:res:kafka:dead"
  );
  assert.equal(one.nodeIds.has("res:kafka:dead"), true);
  assert.equal(one.nodeIds.has("res:pg:orders"), false);
  assert.deepEqual([...one.edgeIds], ["e3"]);
});

test("filterFindingsForNode and formatting helpers", () => {
  const forB = filterFindingsForNode(SAMPLE_FINDINGS, "svc:b");
  assert.equal(forB.length, 1);
  assert.equal(formatHeuristicKindLabel(forB[0].kind), "Shared DB Table");
  assert.equal(formatConfidencePercent(0.92), "92%");

  // Wave 1 labels
  assert.equal(formatHeuristicKindLabel("single_point_of_failure"), "Single Point of Failure");
  assert.equal(formatHeuristicKindLabel("hot_shard_risk"), "Hot Shard Risk");
  assert.equal(formatHeuristicKindLabel("single_az_exposure"), "Single-AZ Exposure");

  // Wave 2 labels
  assert.equal(formatHeuristicKindLabel("retry_storm_risk"), "Retry Storm Risk");
  assert.equal(formatHeuristicKindLabel("timeout_cascade"), "Timeout Cascade");
  assert.equal(formatHeuristicKindLabel("dual_write_hazard"), "Dual-Write Hazard");
});
