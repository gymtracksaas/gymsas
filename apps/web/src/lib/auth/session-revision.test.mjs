import assert from "node:assert/strict";
import test from "node:test";
import { observeSessionRevision, SESSION_REVISION_COOKIE } from "./session-revision.ts";

test("legacy tabs pause their shared session timer while hidden and check immediately on return", (t) => {
  const timers = new Map();
  let next = 0;
  globalThis.window = Object.assign(new EventTarget(), {
    setInterval(callback, delay) {
      assert.equal(delay, 1000);
      timers.set(++next, callback);
      return next;
    },
    clearInterval(id) { timers.delete(id); },
  });
  globalThis.document = Object.assign(new EventTarget(), {
    hidden: true, cookie: `${SESSION_REVISION_COOKIE}=first`,
  });
  function visibility(hidden) {
    document.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  }

  let changes = 0;
  const first = observeSessionRevision(() => changes++);
  const second = observeSessionRevision(() => changes++);
  t.after(() => {
    first();
    second();
    delete globalThis.window;
    delete globalThis.document;
  });

  assert.equal(timers.size, 0);
  document.cookie = `${SESSION_REVISION_COOKIE}=second`;
  visibility(false);
  assert.equal(changes, 2);
  assert.equal(timers.size, 1);
  visibility(true);
  assert.equal(timers.size, 0);
  visibility(false);
  assert.equal(changes, 2);
  first();
  assert.equal(timers.size, 1);
  document.cookie = "";
  timers.values().next().value();
  assert.equal(changes, 3);
  second();
  visibility(true);
  visibility(false);
  assert.equal(timers.size, 0);
});
