import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";
import { generateTotpSecret } from "../src/services/panel-auth-service.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

const accountId = "a".repeat(32);
const namespaceId = "b".repeat(32);
const marker = "synthetic-private-resource-content-marker";
const operations = [
  {
    type: "KV", path: `/api/developer-resources/kv/${namespaceId}/values`,
    body: { accountId, key: "private-config", value: marker },
    write: (service) => service.putKvValue(accountId, namespaceId, { key: "private-config", value: marker }),
  },
  {
    type: "R2", path: "/api/developer-resources/r2/sample-bucket/objects",
    body: { accountId, key: "private-config", content: marker },
    write: (service) => service.putR2Object(accountId, "sample-bucket", { key: "private-config", content: marker }),
  },
  {
    type: "Tunnel", path: "/api/developer-resources/tunnels/sample/configuration",
    body: { accountId, config: { ingress: [{ service: `http://user:${marker}@localhost:8080` }, { service: "http_status:404" }] } },
    write: (service) => service.updateTunnelConfiguration(accountId, "sample", {
      config: { ingress: [{ service: `http://user:${marker}@localhost:8080` }, { service: "http_status:404" }] },
    }),
  },
];

function createService(makeResponse, requestTimeoutMs = 1000) {
  const requests = [];
  const cloudflareClient = new CloudflareClient({
    authType: "api_token", apiToken: "synthetic-resource-write-token", requestTimeoutMs,
    async fetchImpl(url, options) {
      requests.push({ url, ...options });
      return options.method === "GET" && url.pathname.endsWith("/accounts")
        ? Response.json({ success: true, result: [{ id: accountId }] })
        : makeResponse(options);
    },
  });
  return { service: new DeveloperResourcesService({ cloudflareClient }), requests };
}

test("KV, R2 and Tunnel write errors keep private content out of HTTP responses and history", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cf-resource-write-"));
  const container = createContainer(createConfig({ DATA_DIR: dir }));
  const server = createServer(container.app);
  try {
    const secret = generateTotpSecret();
    const setup = container.panelAuthService.createSetup({
      apiToken: "synthetic-resource-write-token", authType: "api_token", username: "operator",
      password: "local-operator-test-pass", totpSecret: secret, totpCode: makeTotp(secret),
    });
    assert.equal(setup.statusCode, 201);
    const session = container.credentialSessionService.create({
      activeCloudflareAccountId: setup.cloudflareAccount.id, authenticated: true,
    });
    const headers = { "content-type": "application/json", cookie: `cf_panel_session=${session.id}`,
      "x-csrf-token": session.csrfToken };
    await listenOnFetchSafePort(server);
    const origin = `http://127.0.0.1:${server.address().port}`;

    for (const operation of operations) {
      for (const [name, status, makeResponse] of [
        ["403 JSON", 403, (echo) => Response.json({ success: false, errors: [{ message: echo }] }, { status: 403 })],
        ["429 text", 429, (echo) => new Response(echo, { status: 429 })],
        ["200 failure envelope", 502, (echo) => Response.json({ success: false, errors: [{ message: echo }] })],
        ["200 malformed JSON", 502, (echo) => new Response(`<html>${echo}</html>`, { headers: { "content-type": "application/json" } })],
      ]) {
        await t.test(`${operation.type}: ${name}`, async () => {
          container.operationHistoryService.clear();
          let writes = 0;
          container.cloudflareClient.fetchImpl = async (url, options) => {
            if (options.method === "GET" && url.pathname.endsWith("/accounts")) {
              return Response.json({ success: true, result: [{ id: accountId }] });
            }
            assert.equal(options.method, "PUT");
            assert.ok(String(options.body).includes(marker));
            writes += 1;
            return makeResponse(String(options.body));
          };
          const response = await fetch(`${origin}${operation.path}`, {
            method: "PUT", headers, body: JSON.stringify(operation.body),
          });
          const payload = await response.json();
          assert.equal(response.status, status);
          assert.equal(writes, 1);
          assert.equal(JSON.stringify(payload).includes(marker), false);
          const historyResponse = await fetch(`${origin}/api/operation-history`, { headers });
          assert.equal(historyResponse.status, 200);
          const history = await historyResponse.json();
          assert.equal(history.history.entries.length, 1);
          assert.equal(history.history.entries[0].status, "failed");
          assert.equal(history.history.entries[0].statusCode, status);
          assert.equal(JSON.stringify(history).includes(marker), false);
        });
      }
    }
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    container.sqliteStore.close();
    await removeTempDir(dir);
  }
});

test("R2 requires a JSON success envelope and valid upload metadata", async (t) => {
  for (const [name, body] of [
    ["failed", { success: false, errors: [{ message: marker }] }],
    ["missing success", { result: { etag: "etag" } }],
    ["nonboolean success", { success: "true", result: {} }],
    ["missing metadata", { success: true }],
    ["null metadata", { success: true, result: null }],
    ["array metadata", { success: true, result: [] }],
    ["invalid etag", { success: true, result: { etag: { value: marker } } }],
  ]) {
    await t.test(name, async () => {
      const { service } = createService(() => Response.json(body));
      await assert.rejects(operations[1].write(service), (error) =>
        error.statusCode === 502 && !error.message.includes(marker));
    });
  }
  for (const [name, makeResponse] of [
    ["HTML", () => new Response(`<html>${marker}</html>`)],
    ["empty", () => new Response("")],
    ["204", () => new Response(null, { status: 204 })],
  ]) {
    await t.test(name, async () => {
      const { service } = createService(makeResponse);
      await assert.rejects(operations[1].write(service), (error) =>
        error.statusCode === 502 && !error.message.includes(marker));
    });
  }
});

test("R2 consumes the complete confirmation and returns JSON result.etag", async () => {
  let completed = false;
  const { service, requests } = createService(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"success":true,')); },
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('"result":{"etag":"metadata-etag","key":"private-config","size":"46"}}'));
      completed = true;
      controller.close();
    },
  }), { headers: { etag: "unrelated-envelope-etag" } }));
  const result = await operations[1].write(service);
  assert.equal(completed, true);
  assert.equal(result.etag, "metadata-etag");
  assert.equal(requests.at(-1).body, marker);
  assert.equal(requests.at(-1).headers.get("content-type"), "application/octet-stream");
  const optional = createService(() => Response.json({ success: true, result: {} }));
  assert.equal((await operations[1].write(optional.service)).etag, "");
});

test("resource write confirmations retain timeout and interrupted-stream failures", async (t) => {
  for (const operation of operations) {
    await t.test(`${operation.type}: timeout`, async () => {
      let signal;
      let cancelled = 0;
      const { service } = createService((options) => {
        signal = options.signal;
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode('{"success":')); },
          cancel() { cancelled += 1; },
        }));
      }, 30);
      await assert.rejects(operation.write(service), (error) => error.statusCode === 504);
      assert.equal(signal.aborted, true);
      assert.equal(cancelled, 1);
    });
    await t.test(`${operation.type}: interrupted stream`, async () => {
      const { service } = createService(() => new Response(new ReadableStream({
        start(controller) { controller.error(new Error(`private transport detail: ${marker}`)); },
      })));
      await assert.rejects(operation.write(service), (error) =>
        error.statusCode === 502 && !error.message.includes(marker) && !error.message.includes("private transport"));
    });
  }
});

test("sensitive raw HTTP failures cancel their response streams before throwing", async () => {
  for (const operation of operations.slice(0, 2)) {
    let cancelled = 0;
    let signal;
    const { service } = createService((options) => {
      signal = options.signal;
      return new Response(new ReadableStream({
        cancel() { cancelled += 1; },
      }), { status: 403 });
    });
    await assert.rejects(operation.write(service), (error) =>
      error.statusCode === 403 && /敏感数据写入/.test(error.message));
    assert.equal(cancelled, 1);
    assert.equal(signal.aborted, true);
  }
});
