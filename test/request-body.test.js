import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { readJsonBody } from "../src/lib/request-body.js";
import { generateTotpSecret } from "../src/services/panel-auth-service.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/temp-dir.js";

const zoneId = "a".repeat(32);
const recordId = "b".repeat(32);

async function startPanel(t, { configured = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "network-json-body-"));
  const config = createConfig({ DATA_DIR: dataDir, PORT: "0", SETUP_TOKEN: "local-json-body-token" });
  const container = createContainer(config);
  const server = createServer(container.app);
  let session;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    container.sqliteStore.close();
    await removeTempDir(dataDir);
  });

  if (configured) {
    const secret = generateTotpSecret();
    const result = container.panelAuthService.createPanelUserSetup({
      password: "synthetic-json-body-password",
      totpCode: makeTotp(secret),
      totpSecret: secret,
      username: "operator",
    });
    assert.equal(result.statusCode, 201);
    const account = container.sqliteStore.createCloudflareAccount({
      apiToken: "synthetic-json-body-api-token",
      authType: "api_token",
      name: "JSON body test",
    });
    session = container.credentialSessionService.create({
      activeCloudflareAccountId: account.id,
      authenticated: true,
    });
  }

  await listenOnFetchSafePort(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  config.server.publicOrigin = origin;

  return {
    container,
    async post(pathname, body) {
      const response = await fetch(`${origin}${pathname}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          ...(session ? {
            Cookie: `cf_panel_session=${session.id}`,
            "X-CSRF-Token": session.csrfToken,
          } : {}),
        },
        body: JSON.stringify(body),
      });

      return { status: response.status, body: await response.json() };
    },
  };
}

test("login and setup reject non-object JSON before processing credentials", async (t) => {
  const panel = await startPanel(t);

  for (const path of ["/api/session/connect", "/api/setup/secret"]) {
    for (const body of [null, [], ["value"], "value", 1, true]) {
      const response = await panel.post(path, body);
      assert.equal(response.status, 400, `${path}: ${JSON.stringify(body)}`);
      assert.match(response.body.error, /JSON 对象/);
    }
  }

  assert.equal(panel.container.panelAuthService.isConfigured(), false);
  assert.equal(panel.container.credentialSessionService.sessions.size, 0);
});

test("DNS bulk accepts array and object formats while single writes reject arrays", async (t) => {
  const panel = await startPanel(t, { configured: true });
  const writes = [];
  panel.container.cloudflareClient.fetchImpl = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    writes.push({ path: new URL(url).pathname, method: options.method, body });
    return new Response(JSON.stringify({
      success: true,
      result: { id: recordId, ...body },
    }), { headers: { "Content-Type": "application/json" } });
  };

  const record = {
    type: "A", name: "example.invalid", content: "192.0.2.1",
    ttl: "300", priority: "1", proxied: false,
  };
  const path = `/api/zones/${zoneId}/dns-records`;

  for (const body of [null, [record], "value", 1, false]) {
    const response = await panel.post(path, body);
    assert.equal(response.status, 400);
    assert.match(response.body.error, /JSON 对象/);
  }
  assert.deepEqual(writes, []);

  for (const body of [[record], { records: [record] }]) {
    assert.equal((await panel.post(`${path}/bulk`, body)).status, 201);
  }

  const largeRecords = Array.from({ length: 20 }, (_, index) => ({
    type: "TXT",
    name: `_large-${index}.example.invalid`,
    content: "x".repeat(4096),
  }));
  assert.ok(Buffer.byteLength(JSON.stringify({ records: largeRecords })) > 64 * 1024);
  const largeResponse = await panel.post(`${path}/bulk`, { records: largeRecords });
  assert.equal(largeResponse.status, 201);
  assert.equal(largeResponse.body.records.length, 20);

  const overLimitResponse = await panel.post(`${path}/bulk`, {
    records: [{ type: "TXT", name: "large.example.invalid", content: "x".repeat(4 * 1024 * 1024) }],
  });
  assert.equal(overLimitResponse.status, 413);

  const oversizedSingleResponse = await panel.post(path, {
    type: "TXT", name: "large.example.invalid", content: "x".repeat(70 * 1024),
  });
  assert.equal(oversizedSingleResponse.status, 413);

  for (const body of [[recordId], { recordIds: [recordId] }]) {
    assert.equal((await panel.post(`${path}/bulk-delete`, body)).status, 200);
  }
  assert.equal(writes.filter(({ method }) => method === "POST").length, 22);
  assert.deepEqual(writes.slice(-2).map(({ method }) => method), ["DELETE", "DELETE"]);
  assert.equal(writes[0].body.ttl, 300);
  assert.equal(writes[0].body.priority, 1);
  assert.equal(writes[0].body.proxied, false);
});

test("DNS bulk rejects malformed record entries before writing any record", async (t) => {
  const panel = await startPanel(t, { configured: true });
  const writes = [];
  panel.container.cloudflareClient.fetchImpl = async (...args) => {
    writes.push(args);
    throw new Error("Malformed batch reached Cloudflare");
  };
  const record = { type: "A", name: "example.invalid", content: "192.0.2.1" };

  for (const invalid of [null, [], [record], "value", 1, false]) {
    for (const body of [[record, invalid], { records: [record, invalid] }]) {
      const response = await panel.post(`/api/zones/${zoneId}/dns-records/bulk`, body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.match(response.body.error, /DNS 记录.*对象/);
      assert.deepEqual(writes, []);
    }
  }
});

test("DNS bulk rejects non-string record IDs before deleting any record", async (t) => {
  const panel = await startPanel(t, { configured: true });
  const writes = [];
  panel.container.cloudflareClient.fetchImpl = async (...args) => {
    writes.push(args);
    return new Response(JSON.stringify({ success: true, result: { id: recordId } }));
  };

  for (const invalid of [[recordId], { toString: null }, null, 1, false, {}]) {
    for (const body of [[recordId, invalid], { recordIds: [recordId, invalid] }]) {
      const response = await panel.post(`/api/zones/${zoneId}/dns-records/bulk-delete`, body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.deepEqual(writes, []);
    }
  }
});

test("DNS bulk rejects structured fields before coercion or writes", async (t) => {
  const panel = await startPanel(t, { configured: true });
  const writes = [];
  panel.container.cloudflareClient.fetchImpl = async (...args) => {
    writes.push(args);
    return Response.json({ success: true, result: { id: recordId } });
  };
  const record = { type: "A", name: "example.invalid", content: "192.0.2.1" };
  const arrayValues = {
    type: ["A"], currentType: ["A"], name: ["example.invalid"],
    content: ["192.0.2.1"], comment: ["comment"], ttl: [300], priority: [1],
  };

  for (const [field, arrayValue] of Object.entries(arrayValues)) {
    for (const [label, invalid] of [["array", arrayValue], ["object", {}], ["shadowed conversion", { toString: null }]]) {
      await t.test(`${field}: ${label}`, async () => {
        writes.length = 0;
        const response = await panel.post(`/api/zones/${zoneId}/dns-records/bulk`, {
          records: [record, { ...record, [field]: invalid }],
        });
        assert.equal(response.status, 400);
        assert.equal(typeof response.body.error, "string");
        assert.deepEqual(writes, []);
      });
    }
  }

  for (const invalid of [null, [], {}, { toString: null }, "false", 0]) {
    await t.test(`proxied: ${JSON.stringify(invalid)}`, async () => {
      writes.length = 0;
      const response = await panel.post(`/api/zones/${zoneId}/dns-records/bulk`, {
        records: [record, { ...record, proxied: invalid }],
      });
      assert.equal(response.status, 400);
      assert.equal(typeof response.body.error, "string");
      assert.deepEqual(writes, []);
    });
  }
});

test("JSON parsing preserves empty bodies, nested arrays and byte limits", async () => {
  const request = (text) => Readable.from(text === "" ? [] : [Buffer.from(text)]);
  assert.deepEqual(await readJsonBody(request("")), {});
  assert.deepEqual(await readJsonBody(request('{"records":[]}')), { records: [] });

  const text = '{"value":"白泽"}';
  const bytes = Buffer.byteLength(text);
  assert.deepEqual(await readJsonBody(request(text), { maxBytes: bytes }), { value: "白泽" });
  await assert.rejects(readJsonBody(request(text), { maxBytes: bytes - 1 }),
    (error) => error.statusCode === 413);
  await assert.rejects(readJsonBody(request("{")),
    (error) => error.statusCode === 400 && /有效的 JSON/.test(error.message));
});

test("JSON bodies reject malformed UTF-8 instead of replacing stored text", async () => {
  for (const bytes of [[0xff, 0xfe], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xe4, 0xb8]]) {
    const request = Readable.from([Buffer.from('{"value":"'), Buffer.from(bytes), Buffer.from('"}')]);
    await assert.rejects(readJsonBody(request), (error) => error.statusCode === 400);
  }

  const value = "白泽 🔑 \ufffd";
  const bytes = Buffer.from(JSON.stringify({ value }));
  const request = Readable.from([...bytes].map((byte) => Buffer.from([byte])));
  assert.deepEqual(await readJsonBody(request), { value });
  await assert.rejects(readJsonBody(Readable.from([Buffer.from('\ufeff{"value":"text"}')])),
    (error) => error.statusCode === 400);
});

test("oversized HTTP JSON bodies return a JSON 413 response", async (t) => {
  const panel = await startPanel(t);
  const response = await panel.post("/api/setup/secret", { setupToken: "x".repeat(128 * 1024) });

  assert.equal(response.status, 413);
  assert.match(response.body.error, /请求体过大/);
  assert.equal(panel.container.panelAuthService.isConfigured(), false);
});
