import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { createWorkersActions } from "../public/js/actions/workers-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { WorkersController } from "../src/controllers/workers-controller.js";
import { HttpError } from "../src/lib/http-error.js";
import { defaultWorkerScript, WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountA = "1".repeat(32);
const accountB = "2".repeat(32);
const workerName = "production-api";
const originalScript = 'export default { fetch() { return new Response("production"); } };';
const replacementScript = 'export default { fetch() { return new Response("replacement"); } };';
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const keyFor = (accountId = accountA, name = workerName) => `${accountId}:${name}`;
const scriptPath = (accountId = accountA, name = workerName) =>
  `accounts/${accountId}/workers/scripts/${name}`;
const requestBody = (body) => Readable.from([Buffer.from(JSON.stringify(body))]);

function fixture({ existing = false, beforePut, beforeDelete, settingsError } = {}) {
  const workers = new Map();
  const requests = [];
  const initialSettings = {
    bindings: [{ name: "MESSAGE", type: "plain_text", text: "keep this value" }],
    compatibility_date: "2024-09-23",
    compatibility_flags: ["nodejs_compat"],
  };
  if (existing) {
    workers.set(keyFor(), { script: originalScript, settings: structuredClone(initialSettings) });
  }
  const identify = (path) => {
    const match = path.match(/^accounts\/([a-f0-9]{32})\/workers\/scripts\/([^/]+)(?:\/settings)?$/);
    assert.ok(match, `unexpected path: ${path}`);
    return { key: keyFor(match[1], match[2]), name: match[2] };
  };
  const cloudflareClient = {
    async get(path) {
      requests.push({ method: "GET", path });
      if (path === "accounts") return { result: [{ id: accountA }, { id: accountB }] };
      assert.ok(path.endsWith("/settings"));
      const { key } = identify(path);
      if (settingsError) throw settingsError;
      const deployed = workers.get(key);
      if (!deployed) throw new HttpError(404, "Worker not found");
      return { result: structuredClone(deployed.settings) };
    },
    async putMultipart(path, form) {
      const { key, name } = identify(path);
      const metadata = JSON.parse(await form.get("metadata").text());
      const script = await form.get(metadata.main_module || metadata.body_part).text();
      requests.push({ method: "PUT", path, script, metadata });
      if (beforePut) await beforePut(path);
      const previous = workers.get(key);
      const keptTypes = new Set(metadata.keep_bindings || []);
      const bindings = previous?.settings.bindings.filter((binding) => keptTypes.has(binding.type)) || [];
      workers.set(key, {
        script,
        settings: { ...metadata, bindings: [...bindings, ...(metadata.bindings || [])] },
      });
      return { result: { id: name } };
    },
    async deleteAny(path) {
      const { key } = identify(path);
      requests.push({ method: "DELETE", path });
      if (beforeDelete) await beforeDelete(path);
      if (!workers.delete(key)) throw new HttpError(404, "Worker not found");
      return { result: {} };
    },
  };
  const service = new WorkersService({ cloudflareClient });
  return {
    service,
    controller: new WorkersController({ workersService: service }),
    workers,
    requests,
    writes: () => requests.filter(({ method }) => method !== "GET"),
    settingsReads: () => requests.filter(({ path }) => path.endsWith("/settings")),
  };
}

test("creating an existing Worker returns 409 and preserves its script and configuration", async () => {
  const panel = fixture({ existing: true });
  const original = structuredClone(panel.workers.get(keyFor()));
  await assert.rejects(
    panel.controller.create({ request: requestBody({ accountId: accountA, name: workerName, script: replacementScript }) }),
    (error) => error.statusCode === 409
  );
  assert.deepEqual(panel.workers.get(keyFor()), original);
  assert.deepEqual(panel.writes(), []);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("creating a missing Worker uploads the requested code and returns 201", async () => {
  const panel = fixture();
  const result = await panel.controller.create({
    request: requestBody({ accountId: accountA, name: workerName, script: replacementScript }),
  });
  assert.equal(result.statusCode, 201);
  assert.equal(result.body.worker.accountId, accountA);
  assert.equal(result.body.worker.worker.name, workerName);
  assert.equal(panel.workers.get(keyFor()).script, replacementScript);
  assert.deepEqual(panel.writes().map(({ method, path }) => [method, path]), [["PUT", scriptPath()]]);
});

for (const operation of ["create", "update"]) {
  test(`Worker ${operation} accepts a 1 MB script after JSON escaping`, async () => {
    const panel = fixture({ existing: operation === "update" });
    const script = `/*${"\u0001".repeat(1024 * 1024 - 4)}*/`;
    const input = { accountId: accountA, name: workerName, script };
    assert.equal(Buffer.byteLength(script), 1024 * 1024);
    assert.ok(Buffer.byteLength(JSON.stringify(input)) > 6 * 1024 * 1024 - 32);

    const result = await panel.controller[operation]({
      request: requestBody(input),
      params: { scriptName: workerName },
      url: new URL("https://panel.test/api/workers/production-api"),
    });

    assert.equal(result.statusCode, operation === "create" ? 201 : 200);
    assert.equal(panel.workers.get(keyFor()).script, script);
    assert.equal(panel.writes().length, 1);
  });
}

test("Worker requests still reject scripts larger than 1 MB before an upload", async () => {
  const panel = fixture();
  const script = `/*${"a".repeat(1024 * 1024 - 3)}*/`;

  await assert.rejects(panel.controller.create({
    request: requestBody({ accountId: accountA, name: workerName, script }),
  }), (error) => error.statusCode === 413);
  assert.deepEqual(panel.writes(), []);
});

test("Worker requests retain a finite limit for the encoded JSON body", async () => {
  const panel = fixture();
  const request = Readable.from([Buffer.alloc(6 * 1024 * 1024 + 32 * 1024 + 1, 32)]);

  await assert.rejects(panel.controller.create({ request }), (error) => error.statusCode === 413);
  assert.deepEqual(panel.requests, []);
});

test("creation without script code retains the default Worker template", async () => {
  const panel = fixture();
  const result = await panel.controller.create({ request: requestBody({ accountId: accountA, name: workerName }) });
  assert.equal(result.statusCode, 201);
  assert.equal(panel.workers.get(keyFor()).script, defaultWorkerScript);
  assert.equal(panel.writes().length, 1);
});

test("missing, null, empty and whitespace-only update scripts cannot replace existing code", async () => {
  for (const script of [undefined, null, "", "   \n\r\t"]) {
    const panel = fixture({ existing: true });
    const original = structuredClone(panel.workers.get(keyFor()));
    await assert.rejects(
      panel.controller.update({
        params: { scriptName: workerName },
        url: new URL("https://panel.test/api/workers/production-api"),
        request: requestBody({ accountId: accountA, script }),
      }),
      (error) => error.statusCode === 400
    );
    assert.deepEqual(panel.workers.get(keyFor()), original);
    assert.deepEqual(panel.writes(), []);
  }
});

test("request-body createOnly fields cannot let create replace an existing Worker", async () => {
  for (const createOnly of [false, true, "false", null, {}]) {
    const panel = fixture({ existing: true });
    await assert.rejects(
      panel.controller.create({ request: requestBody({ accountId: accountA, name: workerName, script: replacementScript, createOnly }) }),
      (error) => error.statusCode === 409
    );
    assert.equal(panel.workers.get(keyFor()).script, originalScript);
    assert.deepEqual(panel.writes(), []);
  }
});

test("updating a missing Worker returns 404 and body fields cannot recreate it", async () => {
  for (const createOnly of [undefined, false, true, "true", {}]) {
    const panel = fixture();
    await assert.rejects(
      panel.controller.update({
        params: { scriptName: workerName },
        url: new URL("https://panel.test/api/workers/production-api"),
        request: requestBody({ accountId: accountA, script: replacementScript, createOnly }),
      }),
      (error) => error.statusCode === 404
    );
    assert.equal(panel.workers.has(keyFor()), false);
    assert.deepEqual(panel.writes(), []);
  }
});

test("updating an existing Worker still replaces code and retains its bindings", async () => {
  const panel = fixture({ existing: true });
  const bindings = structuredClone(panel.workers.get(keyFor()).settings.bindings);
  const result = await panel.controller.update({
    params: { scriptName: workerName },
    url: new URL("https://panel.test/api/workers/production-api"),
    request: requestBody({ accountId: accountA, script: replacementScript, createOnly: true }),
  });
  assert.equal(result.statusCode, 200);
  assert.equal(panel.workers.get(keyFor()).script, replacementScript);
  assert.deepEqual(panel.workers.get(keyFor()).settings.bindings, bindings);
});

test("two concurrent creates for one Worker perform one upload and reject the second", async () => {
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ async beforePut() { entered.resolve(); await release.promise; } });
  const first = panel.service.createWorker(accountA, workerName, { script: originalScript });
  await entered.promise;
  const second = assert.rejects(
    panel.service.createWorker(accountA, workerName, { script: replacementScript }),
    (error) => error.statusCode === 409
  );
  await nextTurn();
  const readsBeforeRelease = panel.settingsReads().length;
  release.resolve();
  await Promise.all([first, second]);
  assert.equal(readsBeforeRelease, 1);
  assert.equal(panel.writes().length, 1);
  assert.equal(panel.workers.get(keyFor()).script, originalScript);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("an update queued behind create reads the newly created Worker before changing it", async () => {
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ async beforePut() { entered.resolve(); await release.promise; } });
  const creation = panel.service.createWorker(accountA, workerName, { script: originalScript });
  await entered.promise;
  const update = panel.service.uploadWorker(accountA, workerName, { script: replacementScript });
  await nextTurn();
  const readsBeforeRelease = panel.settingsReads().length;
  release.resolve();
  await Promise.all([creation, update]);
  assert.equal(readsBeforeRelease, 1);
  assert.equal(panel.writes().length, 2);
  assert.equal(panel.workers.get(keyFor()).script, replacementScript);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("create queued behind an update cannot overwrite that updated Worker", async () => {
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ existing: true, async beforePut() { entered.resolve(); await release.promise; } });
  const update = panel.service.uploadWorker(accountA, workerName, { script: replacementScript });
  await entered.promise;
  const creation = assert.rejects(
    panel.service.createWorker(accountA, workerName, { script: originalScript }),
    (error) => error.statusCode === 409
  );
  await nextTurn();
  const readsBeforeRelease = panel.settingsReads().length;
  release.resolve();
  await Promise.all([update, creation]);
  assert.equal(readsBeforeRelease, 1);
  assert.equal(panel.writes().length, 1);
  assert.equal(panel.workers.get(keyFor()).script, replacementScript);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("deletion waits for an in-progress creation of the same Worker", async () => {
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ async beforePut() { entered.resolve(); await release.promise; } });
  const creation = panel.service.createWorker(accountA, workerName, { script: originalScript });
  await entered.promise;
  const deletion = panel.service.deleteWorker(accountA, workerName);
  await nextTurn();
  const deletesBeforeRelease = panel.writes().filter(({ method }) => method === "DELETE").length;
  release.resolve();
  await Promise.all([creation, deletion]);
  assert.equal(deletesBeforeRelease, 0);
  assert.equal(panel.workers.has(keyFor()), false);
  assert.deepEqual(panel.writes().map(({ method }) => method), ["PUT", "DELETE"]);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("creation waits for deletion and checks absence after the deletion completes", async () => {
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ existing: true, async beforeDelete() { entered.resolve(); await release.promise; } });
  const deletion = panel.service.deleteWorker(accountA, workerName);
  await entered.promise;
  const creation = panel.service.createWorker(accountA, workerName, { script: replacementScript });
  await nextTurn();
  const readsBeforeRelease = panel.settingsReads().length;
  release.resolve();
  await Promise.all([deletion, creation]);
  assert.equal(readsBeforeRelease, 0);
  assert.equal(panel.workers.get(keyFor()).script, replacementScript);
  assert.deepEqual(panel.writes().map(({ method }) => method), ["DELETE", "PUT"]);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("failed creation releases its queue so a subsequent create can succeed", async () => {
  let failFirst = true;
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ async beforePut() {
    if (failFirst) {
      failFirst = false;
      entered.resolve();
      await release.promise;
      throw new HttpError(503, "temporary upload failure");
    }
  } });
  const failure = assert.rejects(
    panel.service.createWorker(accountA, workerName, { script: originalScript }),
    (error) => error.statusCode === 503
  );
  await entered.promise;
  const retry = panel.service.createWorker(accountA, workerName, { script: replacementScript });
  release.resolve();
  await Promise.all([failure, retry]);
  assert.equal(panel.workers.get(keyFor()).script, replacementScript);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("different Worker names and accounts can be created while one creation waits", async () => {
  const entered = deferred();
  const release = deferred();
  const panel = fixture({ async beforePut(path) {
    if (path === scriptPath()) { entered.resolve(); await release.promise; }
  } });
  const blocked = panel.service.createWorker(accountA, workerName, { script: originalScript });
  await entered.promise;
  let otherWorkerDone = false;
  let otherAccountDone = false;
  const otherWorker = panel.service.createWorker(accountA, "other-worker", { script: replacementScript })
    .then(() => { otherWorkerDone = true; });
  const otherAccount = panel.service.createWorker(accountB, workerName, { script: replacementScript })
    .then(() => { otherAccountDone = true; });
  for (let turn = 0; turn < 8 && (!otherWorkerDone || !otherAccountDone); turn += 1) await nextTurn();
  const completedIndependently = otherWorkerDone && otherAccountDone;
  release.resolve();
  await Promise.all([blocked, otherWorker, otherAccount]);
  assert.equal(completedIndependently, true);
  assert.equal(panel.workers.size, 3);
  assert.equal(panel.workers.get(keyFor()).script, originalScript);
  assert.equal(panel.service.workerMutationLocks.size, 0);
});

test("settings read failures stop both create and update before any upload", async () => {
  for (const statusCode of [403, 429, 503]) {
    for (const operation of ["createWorker", "uploadWorker"]) {
      const panel = fixture({ existing: true, settingsError: new HttpError(statusCode, "cannot read settings") });
      const original = structuredClone(panel.workers.get(keyFor()));
      await assert.rejects(
        panel.service[operation](accountA, workerName, { script: replacementScript }),
        (error) => error.statusCode === statusCode
      );
      assert.deepEqual(panel.writes(), []);
      assert.deepEqual(panel.workers.get(keyFor()), original);
      assert.equal(panel.service.workerMutationLocks.size, 0);
    }
  }
});

test("the create modal keeps its draft and displays a duplicate-name 409 without reporting success", async (t) => {
  const originalState = { ...state };
  t.after(() => Object.assign(state, originalState));
  resetCloudflareAccountData();
  Object.assign(state, {
    activeCloudflareAccountId: "credential-a",
    csrfToken: "session-a",
    mainSection: "workers",
    workersAccountId: accountA,
    workersAccounts: [{ id: accountA }],
    workersLoaded: true,
    workersModal: "create",
    workersScript: replacementScript,
  });
  const globals = ["document", "FormData", "fetch"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const fields = new Map([["name", workerName], ["script", replacementScript]]);
  Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => ({ fields }) } });
  Object.defineProperty(globalThis, "FormData", { configurable: true, value: class {
    constructor(form) { this.fields = form.fields; }
    get(name) { return this.fields.get(name) ?? null; }
  } });
  const requests = [];
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (path, options) => {
    requests.push({ path, options });
    return Response.json({ error: "同名 Worker 已存在，请更换名称。" }, { status: 409 });
  } });
  const actions = createWorkersActions({ renderApp() {} });
  await actions.submitCreateWorker({ preventDefault() {} });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/api/workers");
  assert.equal(requests[0].options.method, "POST");
  assert.equal(state.workersModal, "create");
  assert.equal(state.workersScript, replacementScript);
  assert.match(state.workersNotice, /同名 Worker 已存在/);
  assert.equal(state.workersSaving, false);
});
