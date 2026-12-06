import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { WorkersController } from "../src/controllers/workers-controller.js";
import { HttpError } from "../src/lib/http-error.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "1".repeat(32);
const scriptName = "hello-worker";
const scriptPath = `accounts/${accountId}/workers/scripts/${scriptName}`;
const scripts = [
  'export default { fetch() { return new Response("module worker"); } };',
  'addEventListener("fetch", event => event.respondWith(new Response("classic worker")));',
];

function createMock({ existing = true, settingsError, bindings, settingsResult } = {}) {
  const previousBindings = bindings || [
    { name: "message", type: "plain_text", text: " value " },
    { name: "MESSAGE", type: "plain_text", text: "upper value" },
    { name: "api_key", type: "secret_text", text: "secret value" },
    { name: "cache", type: "kv_namespace", namespace_id: "2".repeat(32) },
    { name: "assets", type: "r2_bucket", bucket_name: "app-assets" },
    { name: "database", type: "d1", id: "database-id" },
    { name: "jobs", type: "queue", queue_name: "app-jobs" },
    { name: "upstream", type: "service", service: "other-worker" },
    { name: "config", type: "json", json: '{"enabled":true}' },
  ];
  const deployed = {
    bindings: existing ? structuredClone(previousBindings) : [],
    compatibility_date: "2024-09-23",
    compatibility_flags: ["nodejs_compat", "streams_enable_constructors"],
  };
  const requests = [];
  const cloudflareClient = {
    async get(path) {
      requests.push({ method: "GET", path });
      if (path === "accounts") {
        return { result: [{ id: accountId }] };
      }

      assert.equal(path, `${scriptPath}/settings`);
      if (settingsError) {
        throw settingsError;
      }
      if (!existing) {
        throw new HttpError(404, "Worker does not exist");
      }

      if (settingsResult !== undefined) {
        return { result: settingsResult };
      }

      return {
        result: {
          ...deployed,
          bindings: deployed.bindings.map(({ text, ...binding }) =>
            binding.type === "secret_text" ? binding : { ...binding, ...(text === undefined ? {} : { text }) }
          ),
        },
      };
    },
    async putMultipart(path, form) {
      assert.equal(path, scriptPath);
      const metadata = JSON.parse(await form.get("metadata").text());
      const script = await form.get(metadata.main_module || metadata.body_part).text();
      requests.push({ method: "PUT", path, metadata, script });
      const keptTypes = new Set(metadata.keep_bindings || []);
      deployed.bindings = [
        ...deployed.bindings.filter((binding) => keptTypes.has(binding.type)),
        ...(metadata.bindings || []),
      ];
      deployed.compatibility_date = metadata.compatibility_date;
      deployed.compatibility_flags = metadata.compatibility_flags || [];
      return { result: { id: scriptName } };
    },
  };
  const service = new WorkersService({ cloudflareClient });
  const controller = new WorkersController({ workersService: service });
  return { controller, service, requests, deployed, previousBindings };
}

test("Worker create and update retain all existing binding types and compatibility settings during code uploads", async () => {
  for (const [index, operation] of ["create", "update"].entries()) {
    const { controller, deployed, previousBindings, requests } = createMock();
    const result = await controller[operation]({
      params: { scriptName },
      url: new URL("https://panel.test/worker"),
      request: Readable.from([Buffer.from(JSON.stringify({
        accountId, name: scriptName, script: scripts[index],
      }))]),
    });

    assert.equal(result.statusCode, operation === "create" ? 201 : 200);
    assert.deepEqual(deployed.bindings, previousBindings);
    assert.equal(deployed.compatibility_date, "2024-09-23");
    assert.deepEqual(deployed.compatibility_flags, ["nodejs_compat", "streams_enable_constructors"]);
    assert.deepEqual(requests.map(({ method, path }) => [method, path]), [
      ["GET", "accounts"], ["GET", `${scriptPath}/settings`], ["PUT", scriptPath],
    ]);
    const upload = requests.at(-1);
    assert.equal(upload.script, scripts[index]);
    assert.equal(index === 0 ? upload.metadata.main_module : upload.metadata.body_part, index === 0 ? "worker.js" : "script");
    assert.deepEqual(upload.metadata.keep_bindings, [...new Set(previousBindings.map((binding) => binding.type))]);
    assert.equal(Object.hasOwn(upload.metadata, "bindings"), false);
  }
});

test("Worker settings read failures stop uploads before any PUT", async () => {
  for (const status of [403, 429, 503]) {
    const error = new HttpError(status, "Cannot read existing Worker settings");
    const { service, requests } = createMock({ settingsError: error });
    await assert.rejects(
      service.uploadWorker(accountId, scriptName, { script: scripts[0] }),
      (received) => received === error
    );
    assert.deepEqual(requests.map((request) => request.method), ["GET", "GET"]);
  }

  const { service, requests } = createMock({ bindings: [{ name: "invalidBinding" }] });
  await assert.rejects(
    service.uploadWorker(accountId, scriptName, { script: scripts[0] }),
    (error) => error.statusCode === 502
  );
  assert.equal(requests.some((request) => request.method === "PUT"), false);
});

test("new Worker uploads accept settings 404 and choose today's date only for missing settings", async () => {
  for (const script of scripts) {
    const { service, requests } = createMock({ existing: false });
    await service.uploadWorker(accountId, scriptName, { script });
    const metadata = requests.at(-1).metadata;
    assert.equal(metadata.compatibility_date, new Date().toISOString().slice(0, 10));
    assert.deepEqual(metadata.compatibility_flags, []);
    assert.deepEqual(metadata.keep_bindings, []);
    assert.equal(requests.at(-1).method, "PUT");
  }

  const { service, deployed, requests } = createMock();
  delete deployed.compatibility_date;
  await service.uploadWorker(accountId, scriptName, { script: scripts[0] });
  assert.equal(Object.hasOwn(requests.at(-1).metadata, "compatibility_date"), false);
});

test("an explicit Worker compatibility date changes only the date while retaining bindings and flags", async () => {
  const { service, deployed, previousBindings } = createMock();
  await service.uploadWorker(accountId, scriptName, {
    script: scripts[0], compatibilityDate: "2025-04-01",
  });
  assert.equal(deployed.compatibility_date, "2025-04-01");
  assert.deepEqual(deployed.bindings, previousBindings);
  assert.deepEqual(deployed.compatibility_flags, ["nodejs_compat", "streams_enable_constructors"]);
});

test("malformed raw Worker settings stop code uploads with 502 before any PUT", async () => {
  for (const settingsResult of [
    null,
    [],
    "settings",
    { bindings: {} },
    { bindings: null },
    { bindings: [], compatibility_flags: "nodejs_compat" },
    { bindings: [], compatibility_flags: ["nodejs_compat", 1] },
    { bindings: [], compatibility_flags: null },
    { bindings: [], compatibility_date: { date: "2024-09-23" } },
    { bindings: [], compatibility_date: "2024-9-23" },
    { bindings: [], compatibility_date: "" },
  ]) {
    const { service, requests } = createMock({ settingsResult });
    await assert.rejects(
      service.uploadWorker(accountId, scriptName, { script: scripts[0] }),
      (error) => error.statusCode === 502,
      `malformed settings: ${JSON.stringify(settingsResult)}`
    );
    assert.deepEqual(requests.map((request) => request.method), ["GET", "GET"]);
  }
});

test("empty and omitted optional Worker bindings and flags remain valid for code uploads", async () => {
  for (const settingsResult of [
    { bindings: [], compatibility_flags: [], compatibility_date: "2024-09-23" },
    { bindings: [] },
    {},
  ]) {
    const { service, requests } = createMock({ settingsResult });
    await service.uploadWorker(accountId, scriptName, { script: scripts[0] });
    const upload = requests.at(-1);
    assert.equal(upload.method, "PUT");
    assert.deepEqual(upload.metadata.keep_bindings, []);
    assert.deepEqual(upload.metadata.compatibility_flags, []);
    assert.equal(upload.metadata.compatibility_date, settingsResult.compatibility_date);
  }
});
