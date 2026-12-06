import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountA = "1".repeat(32);
const accountB = "2".repeat(32);
const workerName = "demo";
const initialBinding = { name: "Initial", type: "plain_text", text: "original" };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function setup({ beforeRead, beforeSecret, failFirstRead = false } = {}) {
  const settings = new Map();
  const requests = [];
  let readCount = 0;
  const stateFor = (path) => {
    const [, accountId, , , worker] = path.split("/");
    const key = `${accountId}:${worker}`;
    if (!settings.has(key)) settings.set(key, { bindings: [structuredClone(initialBinding)], compatibility_flags: [] });
    return settings.get(key);
  };
  const client = {
    async get(path) {
      if (path === "accounts") return { result: [{ id: accountA }, { id: accountB }] };
      assert.ok(path.endsWith("/settings"));
      const count = ++readCount;
      requests.push({ method: "GET", path });
      const result = structuredClone(stateFor(path));
      if (beforeRead) await beforeRead(count, path);
      if (failFirstRead && count === 1) throw new HttpError(503, "first settings unavailable");
      return { result };
    },
    async patchMultipart(path, form) {
      requests.push({ method: "PATCH", path });
      const incoming = JSON.parse(await form.get("settings").text());
      const current = stateFor(path);
      const byName = new Map(current.bindings.map((binding) => [binding.name, binding]));
      const bindings = incoming.bindings.map((binding) => binding.type === "inherit" ? byName.get(binding.name) : binding);
      assert.ok(bindings.every(Boolean), "inherited binding still exists");
      Object.assign(current, incoming, { bindings });
      return { result: structuredClone(current) };
    },
    async putMultipart(path, form) {
      requests.push({ method: "PUT", path });
      const metadata = JSON.parse(await form.get("metadata").text());
      stateFor(path).compatibility_flags = metadata.compatibility_flags;
      return { result: { id: workerName } };
    },
    async put(path, body) {
      requests.push({ method: "PUT", path });
      if (beforeSecret) await beforeSecret();
      const current = stateFor(path);
      current.bindings = [...current.bindings.filter((binding) => binding.name !== body.name), { name: body.name, type: body.type }];
      return { result: { name: body.name, type: body.type } };
    },
    async delete(path) {
      requests.push({ method: "DELETE", path });
      const current = stateFor(path);
      current.bindings = current.bindings.filter((binding) => binding.name !== path.split("/").at(-1));
      return { result: {} };
    },
  };
  const service = new WorkersService({ cloudflareClient: client });
  return { service, requests, stateFor, reads: () => readCount };
}

const add = (service, name, accountId = accountA, worker = workerName) => service.updateSettings(accountId, worker, {
  binding: { name, type: "plain_text", text: name },
});
const workerPath = (accountId = accountA, worker = workerName) => `accounts/${accountId}/workers/scripts/${worker}`;
const names = (state) => state.bindings.map((binding) => binding.name).sort();

test("concurrent binding additions read and write the same Worker in sequence", async () => {
  const entered = deferred();
  const release = deferred();
  const fixture = setup({ async beforeRead(count) { if (count === 1) { entered.resolve(); await release.promise; } } });
  const first = add(fixture.service, "FromTabA");
  await entered.promise;
  const second = add(fixture.service, "FromTabB");
  await nextTurn();
  const readsBeforeRelease = fixture.reads();
  release.resolve();
  await Promise.all([first, second]);
  assert.equal(readsBeforeRelease, 1);
  assert.deepEqual(names(fixture.stateFor(workerPath())), ["FromTabA", "FromTabB", "Initial"]);
  assert.equal(fixture.service.workerMutationLocks.size, 0);
});

test("a code upload and settings edit share the Worker mutation queue", async () => {
  const entered = deferred();
  const release = deferred();
  const fixture = setup({ async beforeRead(count) { if (count === 1) { entered.resolve(); await release.promise; } } });
  const upload = fixture.service.uploadWorker(accountA, workerName, { script: 'export default { fetch() { return new Response("ok"); } };' });
  await entered.promise;
  const edit = fixture.service.updateSettings(accountA, workerName, { compatibilityFlags: ["nodejs_compat"] });
  await nextTurn();
  const readsBeforeRelease = fixture.reads();
  release.resolve();
  await Promise.all([upload, edit]);
  assert.equal(readsBeforeRelease, 1);
  assert.deepEqual(fixture.stateFor(workerPath()).compatibility_flags, ["nodejs_compat"]);
  assert.equal(fixture.service.workerMutationLocks.size, 0);
});

test("a Secret added during a pending settings edit is retained after both writes", async () => {
  const entered = deferred();
  const release = deferred();
  const fixture = setup({ async beforeRead(count) { if (count === 1) { entered.resolve(); await release.promise; } } });
  const edit = add(fixture.service, "NewBinding");
  await entered.promise;
  const secret = fixture.service.putSecret(accountA, workerName, { name: "API_KEY", text: "synthetic secret" });
  await nextTurn();
  const secretWritesBeforeRelease = fixture.requests.filter(({ path }) => path.endsWith("/secrets")).length;
  release.resolve();
  await Promise.all([edit, secret]);
  assert.equal(secretWritesBeforeRelease, 0);
  assert.deepEqual(names(fixture.stateFor(workerPath())), ["API_KEY", "Initial", "NewBinding"]);
  assert.equal(fixture.service.workerMutationLocks.size, 0);
});

test("settings edits wait for Secret creation and deletion to finish", async () => {
  const entered = deferred();
  const release = deferred();
  const fixture = setup({ async beforeSecret() { entered.resolve(); await release.promise; } });
  const secret = fixture.service.putSecret(accountA, workerName, { name: "API_KEY", text: "synthetic secret" });
  await entered.promise;
  const edit = add(fixture.service, "NewBinding");
  await nextTurn();
  const readsBeforeRelease = fixture.reads();
  release.resolve();
  await Promise.all([secret, edit]);
  assert.equal(readsBeforeRelease, 0);
  assert.deepEqual(names(fixture.stateFor(workerPath())), ["API_KEY", "Initial", "NewBinding"]);
  const deletion = fixture.service.deleteSecret(accountA, workerName, "API_KEY");
  const nextEdit = add(fixture.service, "AnotherBinding");
  await Promise.all([deletion, nextEdit]);
  assert.deepEqual(names(fixture.stateFor(workerPath())), ["AnotherBinding", "Initial", "NewBinding"]);
  assert.equal(fixture.service.workerMutationLocks.size, 0);
});

test("different Workers and accounts continue while another Worker mutation waits", async () => {
  const entered = deferred();
  const release = deferred();
  const fixture = setup({ async beforeRead(count) { if (count === 1) { entered.resolve(); await release.promise; } } });
  const blocked = add(fixture.service, "Blocked");
  await entered.promise;
  let otherWorkerDone = false;
  let otherAccountDone = false;
  const otherWorker = add(fixture.service, "OtherWorker", accountA, "other").then(() => { otherWorkerDone = true; });
  const otherAccount = add(fixture.service, "OtherAccount", accountB).then(() => { otherAccountDone = true; });
  // Advance native asynchronous Blob reads without depending on a wall-clock delay.
  for (let turn = 0; turn < 5 && (!otherWorkerDone || !otherAccountDone); turn += 1) await nextTurn();
  const completedIndependently = otherWorkerDone && otherAccountDone;
  release.resolve();
  await Promise.all([blocked, otherWorker, otherAccount]);
  assert.equal(completedIndependently, true);
  assert.deepEqual(names(fixture.stateFor(workerPath(accountA, "other"))), ["Initial", "OtherWorker"]);
  assert.deepEqual(names(fixture.stateFor(workerPath(accountB))), ["Initial", "OtherAccount"]);
  assert.equal(fixture.service.workerMutationLocks.size, 0);
});

test("a failed Worker mutation releases the queue and removes its lock", async () => {
  const entered = deferred();
  const release = deferred();
  const fixture = setup({ failFirstRead: true, async beforeRead(count) { if (count === 1) { entered.resolve(); await release.promise; } } });
  const failure = assert.rejects(add(fixture.service, "Failed"), (error) => error.statusCode === 503);
  await entered.promise;
  const next = add(fixture.service, "Succeeded");
  release.resolve();
  await Promise.all([failure, next]);
  assert.deepEqual(names(fixture.stateFor(workerPath())), ["Initial", "Succeeded"]);
  assert.equal(fixture.service.workerMutationLocks.size, 0);
});
