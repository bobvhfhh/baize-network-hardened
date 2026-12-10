import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createCloudflareAccount } from "../public/js/api.js";
import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { generateTotpSecret } from "../src/services/panel-auth-service.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

const official = "https://api.cloudflare.com/client/v4";

test("only the official Cloudflare API receives credentials by default", () => {
  assert.equal(createConfig({}).cloudflare.apiBaseUrl, official);
  for (const [base, mode] of [
    ["https://proxy.example/api", undefined], ["http://127.0.0.1:8888", undefined],
    [`${official}/extra`, "official"], ["https://api.cloudflare.com:8443/client/v4", "official"],
    ["http://proxy.example/api", "custom-https"], ["http://proxy.example/api", "loopback-http"],
    ["http://127.1/api", "loopback-http"], ["http://localhost/api", "loopback-http"],
    ["http://[::2]/api", "loopback-http"], [official, "invalid"],
    ["https://name:do-not-print@proxy.example/api", "custom-https"],
    ["https://proxy.example/api?do-not-print", "custom-https"],
    ["https://proxy.example/api#do-not-print", "custom-https"],
    ["https://proxy.example/?", "custom-https"], ["https://proxy.example/#", "custom-https"],
    ["https://proxy.example/api/../other", "custom-https"], ["https://proxy.example/api/%2e%2e", "custom-https"],
    ["https://proxy.example/api\\other", "custom-https"], ["https://proxy.example/api//other", "custom-https"],
  ]) {
    const cleanError = (error) => error instanceof Error && !error.message.includes("do-not-print");
    assert.throws(() => createConfig({ CLOUDFLARE_API_BASE_URL: base, CLOUDFLARE_API_ENDPOINT_MODE: mode }), cleanError);
    assert.throws(() => new CloudflareClient({ apiBaseUrl: base, endpointMode: mode }), cleanError);
  }
  for (const [base, mode] of [[`${official}/`, "official"], ["https://proxy.example:8443/api/", "custom-https"],
    ["http://127.0.0.1:3030/", "loopback-http"], ["http://[::1]:3030/v4/", "loopback-http"]]) {
    assert.equal(createConfig({ CLOUDFLARE_API_BASE_URL: base, CLOUDFLARE_API_ENDPOINT_MODE: mode }).cloudflare.apiBaseUrl, base.slice(0, -1));
  }
});

test("request paths stay inside the configured API prefix and keep query data separate", async () => {
  const requests = [];
  const client = new CloudflareClient({
    apiToken: "synthetic-destination-token", authType: "api_token",
    apiBaseUrl: "https://proxy.example/gateway/v4", endpointMode: "custom-https",
    async fetchImpl(url, options) {
      requests.push({ url: String(url), options });
      return Response.json({ success: true, result: [] });
    },
  });
  for (const path of ["../zones", "/%2e%2e/other", "https://proxy.example/outside", "//other.example/path", "zones?raw=true", "zones#other"]) {
    await assert.rejects(client.get(path), (error) => error.statusCode === 400);
  }
  await assert.rejects(client.request("https://proxy.example/gateway/v4-other/zones"), (error) => error.statusCode === 400);
  assert.equal(requests.length, 0);
  await client.get("/zones", { name: "a/b?c" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://proxy.example/gateway/v4/zones?name=a%2Fb%3Fc");
  assert.equal(requests[0].options.redirect, "error");
  assert.equal(requests[0].options.headers.get("authorization"), "Bearer synthetic-destination-token");
});

test("the browser submits account credentials only to its own origin and rejects redirects", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/session/cloudflare-accounts");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    return Response.json({ authenticated: true });
  });
  assert.equal((await createCloudflareAccount({ apiToken: "synthetic-browser-token" })).authenticated, true);
});

test("sensitive writes keep upstream error status and hide the echoed body in responses and history", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-credential-history-"));
  const container = createContainer(createConfig({ DATA_DIR: dir }));
  const server = createServer(container.app);
  const cfId = "a".repeat(32);
  const marker = "synthetic-sensitive-payload-marker";
  const secret = generateTotpSecret();
  try {
    const setup = container.panelAuthService.createSetup({ apiToken: "synthetic-test-token", authType: "api_token",
      username: "operator", password: "local-operator-test-pass", totpSecret: secret, totpCode: makeTotp(secret) });
    assert.equal(setup.statusCode, 201);
    const session = container.credentialSessionService.create({ activeCloudflareAccountId: setup.cloudflareAccount.id, authenticated: true });
    const headers = { "content-type": "application/json", cookie: `cf_panel_session=${session.id}`, "x-csrf-token": session.csrfToken };
    let writes = 0;
    container.cloudflareClient.fetchImpl = async (url, options) => {
      if (options.method === "GET" && url.pathname.endsWith("/accounts")) return Response.json({ success: true, result: [{ id: cfId }] });
      const settings = url.pathname.endsWith("/settings");
      if (settings && options.method === "GET") return Response.json({ success: true, result: { bindings: [] } });
      const worker = url.pathname.endsWith("/secrets");
      const source = url.pathname.endsWith("/scripts/demo");
      const tunnel = url.pathname.endsWith("/cfd_tunnel");
      assert.equal(worker || settings || source || tunnel || url.pathname.endsWith("/custom_certificates"), true);
      const echo = settings || source ? await options.body.get(settings ? "settings" : "worker.js").text() : options.body;
      assert.equal(echo.includes(marker), true);
      writes++;
      return Response.json({ success: false, errors: [{ message: echo }] }, {
        status: worker ? 403 : settings ? 422 : source ? 400 : tunnel ? 409 : 200,
      });
    };
    await listenOnFetchSafePort(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const [path, method, body, status] of [
      ["/api/workers/demo/secrets", "PUT", { accountId: cfId, name: "SAMPLE", text: marker }, 403],
      ["/api/workers/demo/settings", "PATCH", { accountId: cfId, binding: { name: "SAMPLE", type: "secret_text", text: marker } }, 422],
      ["/api/workers/demo", "PUT", { accountId: cfId, script: `export default { fetch() { return new Response("${marker}"); } };` }, 400],
      ["/api/developer-resources/tunnels", "POST", { accountId: cfId, name: "sample-tunnel", tunnelSecret: marker }, 409],
      [`/api/zones/${cfId}/certificates`, "POST", { certificate: "-----BEGIN CERTIFICATE-----\nsample\n-----END CERTIFICATE-----",
        privateKey: `-----BEGIN PRIVATE KEY-----\n${marker}\n-----END PRIVATE KEY-----` }, 502],
    ]) {
      const response = await fetch(`${origin}${path}`, { method, headers, body: JSON.stringify(body) });
      const payload = await response.json();
      assert.equal(response.status, status);
      assert.match(payload.error, /敏感数据写入/);
      assert.equal(JSON.stringify(payload).includes(marker), false);
    }
    assert.equal(writes, 5);
    const history = await (await fetch(`${origin}/api/operation-history`, { headers })).json();
    assert.deepEqual(history.history.entries.map((entry) => entry.statusCode), [502, 409, 400, 422, 403]);
    assert.equal(JSON.stringify(history).includes(marker), false);
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    container.sqliteStore.close();
    await removeTempDir(dir);
  }
});
