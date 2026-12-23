import assert from "node:assert/strict";
import test from "node:test";
import {
  createBoardHistory,
  pushBoardHistory,
  redoBoardHistory,
  undoBoardHistory,
} from "./boardHistory.ts";
import type { DraftOverlay } from "./types.ts";

function makeDraft(name: string): DraftOverlay {
  return {
    id: "board-1",
    name,
    removedEdges: [],
    addedNodes: [],
    addedEdges: [],
    notes: [],
  };
}

test("boardHistory supports push, undo, redo, and clears future on new push", () => {
  let h = createBoardHistory(makeDraft("v0"));
  h = pushBoardHistory(h, makeDraft("v1"));
  h = pushBoardHistory(h, makeDraft("v2"));
  assert.equal(h.present.name, "v2");
  assert.equal(h.past.length, 2);

  h = undoBoardHistory(h);
  assert.equal(h.present.name, "v1");
  assert.equal(h.future.length, 1);

  h = redoBoardHistory(h);
  assert.equal(h.present.name, "v2");

  h = undoBoardHistory(h);
  h = pushBoardHistory(h, makeDraft("v2-branch"));
  assert.equal(h.present.name, "v2-branch");
  assert.equal(h.future.length, 0);
});

test("boardHistory trims past to maxSteps", () => {
  let h = createBoardHistory(makeDraft("v0"));
  for (let i = 1; i <= 5; i++) {
    h = pushBoardHistory(h, makeDraft(`v${i}`), 3);
  }
  assert.equal(h.past.length, 3);
  assert.equal(h.past[0].name, "v2");
});
