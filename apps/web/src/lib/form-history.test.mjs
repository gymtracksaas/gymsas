import assert from "node:assert/strict";
import test from "node:test";

import { createFormHistory } from "./form-history.ts";

function popup() {
  const state = { entries: ["list", "form"], index: 1, changed: false, question: null };
  const calls = [];
  const history = createFormHistory({
    push() {
      state.entries.splice(state.index + 1, Infinity, "form");
      state.index += 1;
    },
    go: (delta, reason) => {
      calls.push([delta, reason]);
      travel(delta);
    },
    isChanged: () => state.changed,
    ask: (leave) => { state.question ??= leave; },
  });
  function travel(delta) {
    state.index += delta;
    history.traversed(state.entries[state.index] === "form");
  }
  return {
    state, history, calls,
    back: () => travel(-1),
    type() { state.changed = true; history.edited(); },
    keep() { state.question = null; },
    discard() { const leave = state.question; state.question = null; leave(); },
    page: () => state.entries[state.index],
  };
}

test("a form without a change adds no entry and Back leaves at once", () => {
  const view = popup();
  view.history.edited();
  assert.deepEqual(view.state.entries, ["list", "form"]);
  view.back();
  assert.equal(view.page(), "list");
  assert.equal(view.state.question, null);
});

test("closing a form without a change goes back one entry", () => {
  const view = popup();
  view.history.leave();
  assert.equal(view.page(), "list");
  assert.equal(view.history.isLeaving(), true);
});

test("the first change adds one entry only", () => {
  const view = popup();
  view.type();
  view.type();
  assert.deepEqual(view.state.entries, ["list", "form", "form"]);
});

test("Back on a changed form asks, and keeping protects the next Back too", () => {
  const view = popup();
  view.type();
  for (let press = 0; press < 2; press += 1) {
    view.back();
    assert.equal(view.page(), "form");
    assert.notEqual(view.state.question, null);
    view.keep();
  }
  assert.deepEqual(view.state.entries, ["list", "form", "form"]);
});

test("two Back presses before the answer stay on the form with one question", () => {
  const view = popup();
  view.type();
  view.back();
  const { question } = view.state;
  view.back();
  assert.equal(view.page(), "form");
  assert.equal(view.state.question, question);
  view.discard();
  assert.equal(view.page(), "list");
});

test("discarding leaves exactly the popup", () => {
  const view = popup();
  view.type();
  view.back();
  view.discard();
  assert.equal(view.state.index, 0);
});

test("saving and closing goes back over both entries", () => {
  const view = popup();
  view.type();
  view.state.changed = false;
  view.history.leave();
  view.history.settle();
  assert.equal(view.state.index, 0);
});

test("leaving before the deferred settle goes back over both entries once and never settles", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = popup();
  view.type();
  view.state.changed = false;
  setTimeout(() => view.history.settle(), 0);
  view.history.leave();
  t.mock.timers.tick(0);
  assert.deepEqual(view.calls, [[-2, undefined]]);
  assert.equal(view.page(), "list");
});

test("a confirmation after a save sits on the form entry so a replacing link returns to the list", () => {
  const view = popup();
  view.type();
  view.state.changed = false;
  view.history.settle();
  assert.equal(view.state.index, 1);
  view.type();
  assert.equal(view.state.index, 2, "another form is protected again");
});

test("Back leaves when the change was undone", () => {
  const view = popup();
  view.type();
  view.state.changed = false;
  view.back();
  assert.equal(view.page(), "list");
  assert.equal(view.state.question, null);
});
