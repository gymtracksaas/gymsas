import assert from "node:assert/strict";
import test from "node:test";
import {
  parseLastAnswer,
  parseAnswers,
  parseAnswerState,
} from "./contracts.ts";
test("accepts additive last-answer projection with no private note", () => {
  const value = {
    answer: "returns_soon",
    actorName: "Fatima",
    createdAt: "2027-01-01T10:00:00Z",
  };
  assert.deepEqual(parseLastAnswer({ ...value, note: "not displayed" }), value);
  assert.equal(parseLastAnswer(undefined), null);
  assert.throws(() => parseLastAnswer({ ...value, answer: "unknown" }));
});
test("history and actual departure state are distinct", () => {
  const item = {
    id: "answer-id",
    answer: "not_returning",
    actorName: "Fatima",
    createdAt: "2027-01-01T10:00:00Z",
    reason: "moved",
    note: null,
    state: "pending",
  };
  assert.deepEqual(
    parseAnswers({
      items: [item],
      canArchive: false,
      canResolve: false,
      hasMore: false,
    }).items,
    [item],
  );
  assert.deepEqual(parseAnswerState({ state: "departed" }), {
    state: "departed",
  });
  assert.throws(() => parseAnswerState({ state: "archived" }));
});
