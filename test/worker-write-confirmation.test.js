import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "a".repeat(32);
const workerName = "production-api";
const workerPath = `accounts/${accountId}/workers/scripts/${workerName}`;
const script = "export default { fetch() { return new Response('confirmed'); } };";

function fixture(response, { existing = true } = {}) {
  const writes = [];
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-write-confirmation-token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice(1);
      if (path === "accounts" && options.method === "GET") {
        return Response.json({ success: true, result: [{ id: accountId }] });
      }
      if (path === `${workerPath}/settings` && options.method === "GET") {
        return existing ? Response.json({ success: true, result: { bindings: [] } })
          : Response.json({ success: false }, { status: 404 });
      }
      assert.ok([workerPath, `${workerPath}/secrets`, `${workerPath}/subdomain`].includes(path), `Unexpected ${path}`);
      assert.equal(options.method, path.endsWith("/subdomain") ? "POST" : "PUT");
      writes.push({ path, body: options.body instanceof FormData ? options.body : JSON.parse(options.body) });
      return Response.json(response);
    },
  });
  return { service: new WorkersService({ cloudflareClient: client }), writes };
}

function subdomainReadFixture(response) {
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-subdomain-read-token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice(1);
      if (path === "accounts") {
        return Response.json({ success: true, result: [{ id: accountId }] });
      }
      if (path === `${workerPath}/subdomain`) return Response.json(response);
      if (path === workerPath) {
        return new Response(script, { headers: { "Content-Type": "application/javascript" } });
      }
      if (path === `${workerPath}/settings`) {
        return Response.json({ success: true, result: { bindings: [] } });
      }
      return Response.json({ success: true, result: [] });
    },
  });
  return new WorkersService({ cloudflareClient: client });
}

const invalidResponses = [
  ["missing result", { success: true }],
  ["null result", { success: true, result: null }],
  ["empty object", { success: true, result: {} }],
  ["array", { success: true, result: [] }],
  ["primitive", { success: true, result: "confirmed" }],
];

for (const createOnly of [false, true]) {
  for (const [label, response] of [
    ...invalidResponses,
    ["wrong ID", { success: true, result: { id: "another-worker" } }],
    ["numeric ID", { success: true, result: { id: 123 } }],
    ["wrong name alias", { success: true, result: { name: "another-worker" } }],
  ]) {
    test(`Worker ${createOnly ? "creation" : "upload"} rejects unconfirmed writes: ${label}`, async () => {
      const api = fixture(response, { existing: !createOnly });
      const method = createOnly ? "createWorker" : "uploadWorker";
      await assert.rejects(api.service[method](accountId, workerName, { script }), (error) => {
        assert.equal(error.statusCode, 502);
        assert.match(error.message, /重新读取/);
        return true;
      });
      assert.equal(api.writes.length, 1);
      assert.equal(api.writes[0].path, workerPath);
    });
  }

  test(`confirmed Worker ${createOnly ? "creation" : "upload"} retains normalized metadata`, async () => {
    const api = fixture({ success: true, result: { id: workerName, etag: "revision-2", handlers: ["fetch"],
      compatibility_date: "2026-01-01", compatibility_flags: ["nodejs_compat"], logpush: false } }, { existing: !createOnly });
    const method = createOnly ? "createWorker" : "uploadWorker";
    assert.deepEqual(await api.service[method](accountId, workerName, { script }), { accountId, worker: {
      id: workerName, name: workerName, etag: "revision-2", handlers: ["fetch"],
      compatibilityDate: "2026-01-01", compatibilityFlags: ["nodejs_compat"],
      createdOn: "", modifiedOn: "", usageModel: "", logpush: false,
    } });
  });
}

test("Worker upload retains the existing name alias normalization contract", async () => {
  const api = fixture({ success: true, result: { name: workerName } });
  const result = await api.service.uploadWorker(accountId, workerName, { script });
  assert.equal(result.worker.id, workerName);
  assert.equal(result.worker.name, workerName);
});

for (const [label, response] of [
  ...invalidResponses,
  ["wrong name", { success: true, result: { name: "OTHER_SECRET" } }],
  ["numeric name", { success: true, result: { name: 123 } }],
]) {
  test(`Worker Secret rejects unconfirmed writes: ${label}`, async () => {
    const api = fixture(response);
    await assert.rejects(api.service.putSecret(accountId, workerName, { name: "API_KEY", text: "synthetic-secret" }), (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /重新读取/);
      return true;
    });
    assert.deepEqual(api.writes, [{ path: `${workerPath}/secrets`, body: { name: "API_KEY", text: "synthetic-secret", type: "secret_text" } }]);
  });
}

test("confirmed Worker Secret retains normalization without returning its value", async () => {
  const api = fixture({ success: true, result: { name: "API_KEY", type: "secret_text" } });
  assert.deepEqual(await api.service.putSecret(accountId, workerName, { name: "API_KEY", text: "synthetic-secret" }),
    { name: "API_KEY", type: "secret_text" });
});

for (const [label, response] of [
  ...invalidResponses,
  ["wrong enabled", { success: true, result: { enabled: false, previews_enabled: false } }],
  ["string enabled", { success: true, result: { enabled: "true", previews_enabled: false } }],
  ["numeric enabled", { success: true, result: { enabled: 1, previews_enabled: false } }],
  ["wrong previews", { success: true, result: { enabled: true, previews_enabled: true } }],
  ["string previews", { success: true, result: { enabled: true, previews_enabled: "false" } }],
  ["null previews", { success: true, result: { enabled: true, previews_enabled: null } }],
]) {
  test(`Worker subdomain rejects unconfirmed writes: ${label}`, async () => {
    const api = fixture(response);
    await assert.rejects(api.service.updateSubdomain(accountId, workerName, { enabled: true, previewsEnabled: false }), (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /重新读取/);
      return true;
    });
    assert.deepEqual(api.writes, [{ path: `${workerPath}/subdomain`, body: { enabled: true, previews_enabled: false } }]);
  });
}

for (const [input, result, expected] of [
  [{ enabled: true, previewsEnabled: false }, { enabled: true, previews_enabled: false }, { enabled: true, previewsEnabled: false }],
  [{ enabled: false }, { enabled: false, previews_enabled: false }, { enabled: false, previewsEnabled: false }],
  [{ enabled: true }, { enabled: true, previews_enabled: true }, { enabled: true, previewsEnabled: true }],
  [{ enabled: true }, { enabled: true }, { enabled: true, previewsEnabled: false }],
]) {
  test(`confirmed Worker subdomain retains normalized upstream flags: ${JSON.stringify(result)}`, async () => {
    const api = fixture({ success: true, result });
    assert.deepEqual(await api.service.updateSubdomain(accountId, workerName, input), { accountId, subdomain: expected });
  });
}

for (const [label, response] of [
  ...invalidResponses,
  ["string enabled", { success: true, result: { enabled: "false" } }],
  ["null enabled", { success: true, result: { enabled: null } }],
  ["string preview status", { success: true, result: { enabled: true, previews_enabled: "false" } }],
  ["null preview status", { success: true, result: { enabled: true, previews_enabled: null } }],
]) {
  test(`Worker subdomain read rejects malformed status: ${label}`, async () => {
    const service = subdomainReadFixture(response);
    await assert.rejects(service.getSubdomainStatus(accountId, workerName), (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /子域状态返回格式异常/);
      return true;
    });
  });
}

test("Worker subdomain read preserves confirmed boolean status", async () => {
  const service = subdomainReadFixture({ success: true, result: { enabled: true, previews_enabled: true } });
  assert.deepEqual(await service.getSubdomainStatus(accountId, workerName), {
    enabled: true,
    previewsEnabled: true,
  });
});

test("Worker details retain a warning and unavailable subdomain status after malformed reads", async () => {
  const service = subdomainReadFixture({ success: true, result: { enabled: "false" } });
  const detail = await service.getWorker(workerName, accountId);
  assert.equal(detail.subdomain, null);
  assert.ok(detail.warnings.some((warning) => /子域状态返回格式异常/.test(warning)));
});
