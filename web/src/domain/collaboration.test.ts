import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BoardLockedError, RevisionConflictError } from "../api/client.ts";
import {
  buildForkFromConflict,
  clampPinCoords,
  dedupePresenceParticipants,
  getInitials,
  isValidPinCoords,
  MAX_PIN_COORD,
} from "./collaboration.ts";
import type { BoardEditLock, BoardPresenceEntry, DraftOverlay } from "./types.ts";

describe("collaboration helpers", () => {
  it("dedupes multiple tabs per user and propagates editing lock status", () => {
    const entries: BoardPresenceEntry[] = [
      {
        clientId: "tab-1",
        subject: "alice@example.com",
        displayName: "Alice",
        lastSeenAt: "2026-12-25T10:00:00Z",
      },
      {
        clientId: "tab-2",
        subject: "alice@example.com",
        displayName: "Alice Smith",
        lastSeenAt: "2026-12-25T10:01:00Z",
      },
      {
        clientId: "tab-3",
        subject: "bob@example.com",
        displayName: "Bob Jones",
        lastSeenAt: "2026-12-25T10:00:30Z",
      },
    ];

    const result = dedupePresenceParticipants(entries, "tab-1");
    assert.equal(result.length, 2);
    // Editor is sorted first.
    assert.equal(result[0].subject, "alice@example.com");
    assert.equal(result[0].isEditing, true);
    assert.equal(result[0].tabCount, 2);
    assert.equal(result[0].displayName, "Alice Smith");
    assert.equal(result[0].lastSeenAt, "2026-12-25T10:01:00Z");

    assert.equal(result[1].subject, "bob@example.com");
    assert.equal(result[1].isEditing, false);
    assert.equal(result[1].tabCount, 1);
  });

  it("derives crisp 1-2 uppercase initials from names and emails", () => {
    assert.equal(getInitials("Alice Smith"), "AS");
    assert.equal(getInitials("alice.smith@example.com"), "AS");
    assert.equal(getInitials("bob@example.com"), "BO");
    assert.equal(getInitials("x"), "X");
    assert.equal(getInitials("   "), "?");
    assert.equal(getInitials(undefined), "?");
  });

  it("validates and clamps canvas comment pin coordinates", () => {
    assert.equal(isValidPinCoords(0, 0), true);
    assert.equal(isValidPinCoords(-MAX_PIN_COORD, MAX_PIN_COORD), true);
    assert.equal(isValidPinCoords(MAX_PIN_COORD + 1, 0), false);
    assert.equal(isValidPinCoords(0, Number.NaN), false);
    assert.equal(isValidPinCoords(Number.POSITIVE_INFINITY, 10), false);
    assert.equal(isValidPinCoords(10, undefined), false);

    assert.deepEqual(clampPinCoords(120.34, -45.67), { x: 120.3, y: -45.7 });
    assert.deepEqual(clampPinCoords(250_000, -250_000), {
      x: MAX_PIN_COORD,
      y: -MAX_PIN_COORD,
    });
    assert.deepEqual(clampPinCoords(Number.NaN, Number.NEGATIVE_INFINITY), { x: 0, y: 0 });
  });

  it("builds a clean forked draft copy from a revision conflict", () => {
    const localDraft: DraftOverlay = {
      id: "board-orig",
      name: "Payments Redesign",
      mode: "fork",
      status: "approved",
      revision: 7,
      isShared: true,
      shareToken: "secret-token",
      shareExpiresAt: "2027-01-01T00:00:00Z",
      removedEdges: ["edge-1"],
      addedContainers: [{ id: "c1", name: "PG", kind: "postgres", x: 10, y: 20, w: 200, h: 120 }],
      addedNodes: [{ id: "n1", name: "Ledger", kind: "service", x: 50, y: 60 }],
      addedEdges: [{ id: "e1", from: "n1", to: "c1" }],
      notes: [{ id: "note-1", text: "Check latency", x: 100, y: 120 }],
      comments: [
        {
          id: "cmt-1",
          targetId: "board",
          author: "alice@example.com",
          text: "Pin note",
          x: 20,
          y: 30,
          resolved: false,
          createdAt: "2026-12-25T10:00:00Z",
        },
      ],
      positions: { n1: { x: 50, y: 60 } },
      updatedAt: "2026-12-25T10:05:00Z",
    };

    const fork = buildForkFromConflict(localDraft, "test1");
    assert.equal(fork.id, "board-fork-test1");
    assert.equal(fork.name, "Payments Redesign (Fork)");
    assert.equal(fork.status, "draft");
    assert.equal(fork.revision, undefined);
    assert.equal(fork.shareToken, undefined);
    assert.equal(fork.isShared, undefined);
    assert.equal(fork.shareExpiresAt, undefined);
    assert.equal(fork.comments, undefined);
    assert.equal(fork.updatedAt, undefined);
    assert.deepEqual(fork.removedEdges, ["edge-1"]);
    assert.equal(fork.addedNodes.length, 1);

    // Mutating the fork must not mutate the source draft.
    fork.addedNodes[0].name = "Changed";
    assert.equal(localDraft.addedNodes[0].name, "Ledger");
  });

  it("constructs RevisionConflictError and BoardLockedError with expected contract fields", () => {
    const latest: DraftOverlay = {
      id: "board-1",
      name: "Board 1",
      revision: 4,
      removedEdges: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
    };
    const revErr = new RevisionConflictError("conflict", 4, latest);
    assert.equal(revErr.status, 409);
    assert.equal(revErr.code, "revision_conflict");
    assert.equal(revErr.currentRevision, 4);
    assert.deepEqual(revErr.latestDraft, latest);

    const lock: BoardEditLock = {
      clientId: "tab-9",
      subject: "bob@example.com",
      displayName: "Bob",
      acquiredAt: "2026-12-25T10:00:00Z",
      expiresAt: "2026-12-25T10:01:30Z",
    };
    const lockErr = new BoardLockedError("locked", lock);
    assert.equal(lockErr.status, 409);
    assert.equal(lockErr.code, "board_locked");
    assert.deepEqual(lockErr.lock, lock);
  });
});
