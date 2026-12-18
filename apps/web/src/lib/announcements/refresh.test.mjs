import test from "node:test";
import assert from "node:assert/strict";

const channels = new Set();

class FakeChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    channels.add(this);
  }
  postMessage(data) {
    for (const other of channels) if (other !== this && other.name === this.name) other.onmessage?.({ data });
  }
  close() {
    channels.delete(this);
  }
}

const target = new EventTarget();
const windowStub = {
  addEventListener: (...args) => target.addEventListener(...args),
  removeEventListener: (...args) => target.removeEventListener(...args),
  dispatchEvent: event => target.dispatchEvent(event),
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: id => clearTimeout(id),
};

globalThis.window = windowStub;
globalThis.BroadcastChannel = FakeChannel;

const { notifyAnnouncementChange, subscribeAnnouncementChanges } = await import("./refresh.ts");

const ORGANIZATION = "11111111-1111-4111-8111-111111111111";
const OTHER_ORGANIZATION = "22222222-2222-4222-8222-222222222222";
const HINT = "announcements.changed";

function remoteHint(organizationId, extra = {}) {
  const channel = new FakeChannel("gymtrack-announcement-hints");
  channel.postMessage({ type: HINT, organizationId, sender: "another-tab", ...extra });
  channel.close();
}

test("a change in this tab invalidates it immediately and sends only an organization hint to other tabs", () => {
  let invalidations = 0;
  const stop = subscribeAnnouncementChanges(ORGANIZATION, () => { invalidations++; });
  const received = [];
  const observer = new FakeChannel("gymtrack-announcement-hints");
  observer.onmessage = ({ data }) => received.push(data);
  notifyAnnouncementChange(ORGANIZATION);
  assert.equal(invalidations, 1);
  assert.equal(received.length, 1);
  assert.deepEqual(Object.keys(received[0]).sort(), ["organizationId", "sender", "type"]);
  assert.equal(received[0].organizationId, ORGANIZATION);
  observer.close();
  stop();
  assert.equal(channels.size, 0);
});

test("a hint from another tab coalesces into one invalidation, rate-caps bursts and ignores other organizations, echoes and malformed messages", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let invalidations = 0;
  const stop = subscribeAnnouncementChanges(ORGANIZATION, () => { invalidations++; });
  notifyAnnouncementChange(ORGANIZATION);
  assert.equal(invalidations, 1);
  t.mock.timers.tick(1000);
  assert.equal(invalidations, 1);

  remoteHint(OTHER_ORGANIZATION);
  remoteHint(ORGANIZATION, { type: "announcements.other" });
  remoteHint(ORGANIZATION, { sender: undefined });
  remoteHint(undefined);
  t.mock.timers.tick(1000);
  assert.equal(invalidations, 1);

  remoteHint(ORGANIZATION.toUpperCase());
  remoteHint(ORGANIZATION);
  assert.equal(invalidations, 1);
  t.mock.timers.tick(250);
  assert.equal(invalidations, 2);

  remoteHint(ORGANIZATION);
  remoteHint(ORGANIZATION);
  t.mock.timers.tick(1000);
  assert.equal(invalidations, 2);
  t.mock.timers.tick(2000);
  assert.equal(invalidations, 3);
  stop();
});

test("unsubscribing cancels a pending hint and releases the channel", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let invalidations = 0;
  const stop = subscribeAnnouncementChanges(ORGANIZATION, () => { invalidations++; });
  remoteHint(ORGANIZATION);
  stop();
  t.mock.timers.tick(1000);
  assert.equal(invalidations, 0);
  assert.equal(channels.size, 0);
});

test("browsers without BroadcastChannel keep the same-window invalidation", () => {
  const original = globalThis.BroadcastChannel;
  delete globalThis.BroadcastChannel;
  try {
    let invalidations = 0;
    const stop = subscribeAnnouncementChanges(ORGANIZATION, () => { invalidations++; });
    notifyAnnouncementChange(ORGANIZATION);
    assert.equal(invalidations, 1);
    stop();
  } finally {
    globalThis.BroadcastChannel = original;
  }
});
