import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "1".repeat(32);
const workerName = "assets-worker";
const workerPath = `accounts/${accountId}/workers/scripts/${workerName}`;
const script = "export default { fetch(request, env) { return env.ASSETS.fetch(request); } };";
const existingBindings = [
  { name: "API_KEY", type: "secret_text", text: "synthetic-secret" },
  { name: "ASSETS", type: "assets" },
  { name: "CONFIG", type: "json", json: '{"mode":"live"}' },
  { name: "_counter", type: "durable_object_namespace", class_name: "Counter", namespace_id: "2".repeat(32) },
];

function mockApi({ existing = true, settingsError, settingsResult, settingsWriteResponse, scriptResponse } = {}) {
  const requests = [];
  const deployed = {
    bindings: structuredClone(existingBindings),
    compatibility_date: "2026-01-01",
    compatibility_flags: ["nodejs_compat"],
    usage_model: "standard",
    annotations: { "workers/message": "stable production", "workers/tag": "release-1", "workers/triggered_by": "upload" },
    limits: { cpu_ms: 50 },
    observability: { enabled: false },
    logpush: false,
    placement: { mode: "smart" },
    tags: ["production"],
    tail_consumers: [{ service: "log-sink" }],
    cache_options: { enabled: false },
    assets: new Map([["/index.html", "production index"]]),
  };
  const readSettings = () => ({
    ...Object.fromEntries(Object.entries(deployed).filter(([key]) => key !== "assets" && key !== "script")),
    bindings: deployed.bindings.map(({ text, ...binding }) =>
      binding.type === "secret_text" ? binding : { ...binding, ...(text === undefined ? {} : { text }) }
    ),
  });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https", apiToken: "synthetic-worker-settings-token", authType: "api_token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice(1);
      requests.push({ method: options.method, path, headers: options.headers });
      if (path === "accounts") return Response.json({ success: true, result: [{ id: accountId }] });
      if (path === `${workerPath}/settings` && options.method === "GET") {
        if (settingsError) return Response.json({ success: false, errors: [{ message: "settings unavailable" }] }, { status: settingsError });
        if (!existing) return Response.json({ success: false }, { status: 404 });
        return Response.json({ success: true, result: settingsResult === undefined ? readSettings() : settingsResult });
      }
      if (options.method === "GET") {
        if (path === workerPath) return scriptResponse || new Response(script, { headers: { "Content-Type": "application/javascript" } });
        return Response.json({ success: true, result: [] });
      }
      if (!(options.body instanceof FormData)) {
        return Response.json({ success: false, errors: [{ message: "multipart required" }] }, { status: 400 });
      }
      const wireRequest = new Request(url, options);
      assert.match(wireRequest.headers.get("content-type"), /^multipart\/form-data; boundary=/);
      const form = await wireRequest.formData();
      if (path === `${workerPath}/settings`) {
        assert.equal(options.method, "PATCH");
        const part = form.get("settings");
        assert.ok(part instanceof Blob, "settings part carries application/json");
        assert.equal(part.type, "application/json");
        const settings = JSON.parse(await part.text());
        requests.at(-1).settings = settings;
        if (settings.bindings) {
          const currentByName = new Map(deployed.bindings.map((binding) => [binding.name, binding]));
          deployed.bindings = settings.bindings.map((binding) => {
            if (binding.type !== "inherit") return binding;
            assert.ok(currentByName.has(binding.name));
            return currentByName.get(binding.name);
          });
        }
        for (const [key, value] of Object.entries(settings)) {
          if (key !== "bindings") deployed[key] = value;
        }
        deployed.annotations = settings.annotations || {};
        return Response.json(settingsWriteResponse || { success: true, result: readSettings() });
      }
      assert.equal(path, workerPath);
      assert.equal(options.method, "PUT");
      const metadata = JSON.parse(await form.get("metadata").text());
      requests.at(-1).metadata = metadata;
      deployed.script = await form.get(metadata.main_module || metadata.body_part).text();
      if (!metadata.keep_assets && !metadata.assets) deployed.assets.clear();
      const keepTypes = new Set(metadata.keep_bindings || []);
      deployed.bindings = deployed.bindings.filter((binding) => keepTypes.has(binding.type));
      deployed.annotations = metadata.annotations || {};
      for (const key of ["limits", "observability", "logpush", "placement", "tags", "tail_consumers", "cache_options", "usage_model"]) {
        if (Object.hasOwn(metadata, key)) deployed[key] = metadata[key];
        else delete deployed[key];
      }
      return Response.json({ success: true, result: { id: workerName } });
    },
  });
  return { service: new WorkersService({ cloudflareClient: client }), client, requests, deployed, readSettings };
}

const writes = (requests) => requests.filter(({ method }) => method !== "GET");

test("code-only Worker saves retain static assets, bindings and existing configuration", async () => {
  const { service, deployed, requests } = mockApi();
  await service.uploadWorker(accountId, workerName, { script });
  assert.equal(deployed.assets.get("/index.html"), "production index");
  assert.deepEqual(deployed.bindings, existingBindings);
  assert.equal(deployed.script, script);
  assert.deepEqual(deployed.annotations, { "workers/message": "stable production", "workers/tag": "release-1" });
  assert.deepEqual(deployed.limits, { cpu_ms: 50 });
  assert.deepEqual(deployed.observability, { enabled: false });
  assert.equal(deployed.logpush, false);
  assert.deepEqual(deployed.placement, { mode: "smart" });
  assert.deepEqual(deployed.tags, ["production"]);
  assert.deepEqual(deployed.tail_consumers, [{ service: "log-sink" }]);
  assert.deepEqual(deployed.cache_options, { enabled: false });
  assert.equal(deployed.usage_model, "standard");
  assert.equal(writes(requests)[0].metadata.keep_assets, true);
});

test("new Worker creation avoids asset inheritance without a previous upload", async () => {
  const { service, requests } = mockApi({ existing: false });
  await service.createWorker(accountId, workerName, { script });
  assert.equal(writes(requests).length, 1);
  assert.equal(Object.hasOwn(writes(requests)[0].metadata, "keep_assets"), false);
  assert.deepEqual(writes(requests)[0].metadata.keep_bindings, []);
});

test("Worker settings use a JSON multipart part and retain unchanged Secrets and advanced bindings", async () => {
  const { service, requests, deployed, readSettings } = mockApi();
  const result = await service.updateSettings(accountId, workerName, {
    compatibilityDate: "2026-06-01",
    bindings: [{ name: "MODE", type: "plain_text", text: " production " }, ...readSettings().bindings],
  });
  assert.equal(result.settings.compatibilityDate, "2026-06-01");
  assert.deepEqual(deployed.bindings, [{ name: "MODE", type: "plain_text", text: " production " }, ...existingBindings]);
  assert.deepEqual(writes(requests)[0].settings.bindings, [
    { name: "MODE", type: "plain_text", text: " production " },
    ...existingBindings.map(({ name }) => ({ name, type: "inherit" })),
  ]);
  assert.deepEqual(deployed.annotations, { "workers/message": "stable production", "workers/tag": "release-1" });
});

test("settings-only changes preserve bindings without requiring secret values", async () => {
  const { service, deployed, requests } = mockApi();
  await service.updateSettings(accountId, workerName, { compatibilityFlags: ["nodejs_compat", "streams_enable_constructors"] });
  assert.deepEqual(deployed.bindings, existingBindings);
  assert.deepEqual(deployed.compatibility_flags, ["nodejs_compat", "streams_enable_constructors"]);
  assert.deepEqual(writes(requests)[0].settings.bindings, existingBindings.map(({ name }) => ({ name, type: "inherit" })));
});

test("malformed Worker settings write confirmations return 502 after the upstream write", async () => {
  for (const settingsWriteResponse of [
    { success: true },
    { success: true, result: null },
    { success: true, result: [] },
    { success: true, result: "broken" },
    { success: true, result: { bindings: {} } },
    { success: true, result: { bindings: [null] } },
    { success: true, result: { compatibility_flags: "nodejs_compat" } },
    { success: true, result: { compatibility_date: false } },
  ]) {
    const { service, deployed } = mockApi({ settingsWriteResponse });
    await assert.rejects(
      service.updateSettings(accountId, workerName, { compatibilityDate: "2026-06-01" }),
      { statusCode: 502 },
      JSON.stringify(settingsWriteResponse)
    );
    assert.equal(deployed.compatibility_date, "2026-06-01");
    assert.deepEqual(deployed.bindings, existingBindings);
  }
});

test("explicit inheritance accepts confirmed current names while explicit new Secret values update them", async () => {
  const { service, deployed } = mockApi();
  await service.updateSettings(accountId, workerName, { bindings: [
    { name: "API_KEY", type: "secret_text", text: "updated-synthetic-secret" },
    ...existingBindings.slice(1).map(({ name }) => ({ name, type: "inherit" })),
  ] });
  assert.deepEqual(deployed.bindings, [
    { name: "API_KEY", type: "secret_text", text: "updated-synthetic-secret" },
    ...existingBindings.slice(1),
  ]);
});

test("single-binding updates preserve the current settings while explicit lists retain replacement semantics", async () => {
  const { service, deployed } = mockApi();
  await service.updateSettings(accountId, workerName, { binding: { name: "MODE", type: "plain_text", text: "live" } });
  assert.deepEqual(deployed.bindings, [{ name: "MODE", type: "plain_text", text: "live" }, ...existingBindings]);
  await service.updateSettings(accountId, workerName, { bindings: [] });
  assert.deepEqual(deployed.bindings, []);
});

test("forged inheritance and modified unsupported bindings are rejected before writes", async () => {
  for (const bindings of [
    [{ name: "UNKNOWN", type: "inherit" }],
    [{ name: "API_KEY", type: "inherit", old_name: "ASSETS" }],
    [{ name: "API_KEY", type: "inherit", version_id: "latest" }],
    [{ name: "API_KEY", type: "inherit", text: "changed" }],
    [{ name: "CONFIG", type: "json", json: '{"mode":"changed"}' }],
    [{ name: "_counter", type: "durable_object_namespace", class_name: "Different" }],
    [{ name: "API_KEY", type: "inherit" }, { name: "API_KEY", type: "inherit" }],
    [null],
    [[]],
    ["API_KEY"],
  ]) {
    const { service, requests } = mockApi();
    await assert.rejects(service.updateSettings(accountId, workerName, { bindings }), (error) => error.statusCode === 400);
    assert.equal(writes(requests).length, 0, JSON.stringify(bindings));
  }
  const { service, requests } = mockApi();
  await assert.rejects(service.updateSettings(accountId, workerName, {
    binding: { name: "MODE", type: "plain_text", text: "live" }, bindings: [],
  }), (error) => error.statusCode === 400);
  assert.equal(writes(requests).length, 0);
});

test("unavailable or malformed current Worker settings stop edits before writes", async () => {
  for (const settingsError of [403, 404, 429, 503]) {
    const { service, requests } = mockApi({ settingsError });
    await assert.rejects(service.updateSettings(accountId, workerName, { compatibilityDate: "2026-06-01" }), (error) => error.statusCode === settingsError);
    assert.equal(writes(requests).length, 0);
  }
  for (const settingsResult of [
    null, [], {},
    { bindings: [null] },
    { bindings: [{ name: "API_KEY" }] },
    { bindings: [{ name: "API_KEY", type: "secret_text" }, { name: "API_KEY", type: "plain_text", text: "collision" }] },
    { bindings: [], annotations: [] },
    { bindings: [], annotations: { "workers/message": {} } },
    { bindings: [], logpush: "false" },
  ]) {
    const { service, requests } = mockApi({ settingsResult });
    // Omitted optional fields are valid; an empty object intentionally means no bindings.
    if (settingsResult && Object.keys(settingsResult).length === 0 && !Array.isArray(settingsResult)) {
      await service.updateSettings(accountId, workerName, { compatibilityDate: "2026-06-01" });
      assert.equal(writes(requests).length, 1);
      continue;
    }
    await assert.rejects(service.updateSettings(accountId, workerName, { compatibilityDate: "2026-06-01" }), (error) => error.statusCode === 502);
    assert.equal(writes(requests).length, 0);
  }
});

test("Worker source reads explicitly request JavaScript and refuse multipart bodies", async () => {
  let cancelled = false;
  const scriptResponse = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('--worker-boundary\r\nContent-Type: application/javascript\r\n\r\nexport default {}')); },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "multipart/form-data; boundary=worker-boundary" } });
  const { service, requests } = mockApi({ scriptResponse });
  await assert.rejects(service.getWorker(workerName, accountId), (error) => error instanceof HttpError && error.statusCode === 502);
  assert.equal(requests.find(({ path }) => path === workerPath).headers.get("accept"), "application/javascript");
  assert.equal(cancelled, true);
  assert.equal(writes(requests).length, 0);
});

test("raw multipart wrappers cannot be submitted as Worker JavaScript", async () => {
  for (const multipart of [
    '--worker-boundary\r\nContent-Type: application/javascript\r\n\r\nexport default {}\r\n--worker-boundary--',
    '--worker-boundary\nContent-Disposition: form-data; name="worker.js"\nContent-Type: application/javascript\n\nexport default {}\n--worker-boundary--',
  ]) {
    const { service, requests } = mockApi();
    await assert.rejects(service.uploadWorker(accountId, workerName, { script: multipart }), (error) => error.statusCode === 400);
    assert.equal(writes(requests).length, 0);
  }
});

test("valid JavaScript containing MIME text remains readable and uploadable", async () => {
  const mimeText = '--worker-boundary\r\nContent-Type: application/javascript\r\n\r\nexport default {}';
  const source = `const example = ${JSON.stringify(mimeText)};\nexport default { fetch() { return new Response(example); } };`;
  const { service, requests, deployed } = mockApi({
    scriptResponse: new Response(source, { headers: { "Content-Type": "application/javascript" } }),
  });
  const worker = await service.getWorker(workerName, accountId);
  assert.equal(worker.script, source);
  assert.equal(requests.find(({ path }) => path === workerPath).headers.get("accept"), "application/javascript");
  await service.uploadWorker(accountId, workerName, { script: source });
  assert.equal(deployed.script, source);
  assert.equal(deployed.assets.get("/index.html"), "production index");
});
