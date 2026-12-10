import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { generateTotpSecret } from "../src/services/panel-auth-service.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

async function panel(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "network-account-context-"));
  const config = createConfig({ DATA_DIR: dataDir, SETUP_TOKEN: "synthetic-account-context-setup" });
  const container = createContainer(config);
  const secret = generateTotpSecret();
  assert.equal(container.panelAuthService.createPanelUserSetup({
    password: "strong-account-context-password",
    totpCode: makeTotp(secret), totpSecret: secret, username: "operator",
  }).statusCode, 201);
  const first = container.panelAuthService.createCloudflareAccount({ apiToken: "synthetic-token-alpha", cloudflareName: "Alpha" }).account;
  const second = container.panelAuthService.createCloudflareAccount({ apiToken: "synthetic-token-beta", cloudflareName: "Beta" }).account;
  const session = container.credentialSessionService.create({ activeCloudflareAccountId: first.id, authenticated: true });
  const upstream = [];
  container.cloudflareClient.fetchImpl = async (url, options) => {
    const authorization = new Headers(options.headers).get("authorization");
    const accountId = authorization?.endsWith("beta") ? "b".repeat(32) : "a".repeat(32);
    upstream.push({ url: String(url), method: options.method, authorization, body: options.body });
    if (new URL(url).pathname.endsWith("/accounts")) {
      return Response.json({ success: true, result: [{ id: accountId, name: accountId }] });
    }
    if (options.method === "POST") {
      return Response.json({ success: true, result: { id: "c".repeat(32), name: "example.test", status: "pending", type: "full" } });
    }
    return Response.json({ success: true, result: [] });
  };
  const server = createServer(container.app);
  t.after(async () => {
    await new Promise((done) => server.close(done));
    container.sqliteStore.close();
    await removeTempDir(dataDir);
  });
  await listenOnFetchSafePort(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  config.server.publicOrigin = origin;
  async function request(pathname, { method = "GET", accountId, body, cookie = session.id, csrfToken = session.csrfToken } = {}) {
    const response = await fetch(`${origin}${pathname}`, {
      method,
      headers: {
        Cookie: `cf_panel_session=${cookie}`, Origin: origin, "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
        ...(accountId === undefined ? {} : { "X-Cloudflare-Account-Id": accountId }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  return { first, second, request, session, upstream };
}

test("a stale tab cannot create a zone using another tab's newly selected credentials", async (t) => {
  const p = await panel(t);
  assert.equal((await p.request(`/api/session/cloudflare-accounts/${p.second.id}/select`, { method: "POST", accountId: p.first.id })).status, 200);
  const stale = await p.request("/api/zones", { method: "POST", accountId: p.first.id, body: { name: "example.test" } });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /账号|刷新/);
  assert.equal(p.upstream.length, 0);
  assert.equal(p.session.activeCloudflareAccountId, p.second.id);
});

test("stale account reads and same-name resource writes stop before the upstream request", async (t) => {
  const p = await panel(t);
  await p.request(`/api/session/cloudflare-accounts/${p.second.id}/select`, { method: "POST" });
  for (const [method, path, body] of [
    ["GET", "/api/zones"],
    ["PUT", "/api/workers/same-name", { accountId: "a".repeat(32), script: "old tab code" }],
    ["DELETE", "/api/developer-resources/r2/same-name?accountId=" + "a".repeat(32)],
  ]) {
    assert.equal((await p.request(path, { method, body, accountId: p.first.id })).status, 409);
  }
  assert.deepEqual(p.upstream, []);
});

test("matching account context preserves normal zone creation and uses the selected credential", async (t) => {
  const p = await panel(t);
  await p.request(`/api/session/cloudflare-accounts/${p.second.id}/select`, { method: "POST" });
  const created = await p.request("/api/zones", { method: "POST", accountId: p.second.id, body: { name: "example.test" } });
  assert.equal(created.status, 201);
  assert.equal(p.upstream.length, 2);
  assert.equal(p.upstream.every((entry) => entry.authorization === "Bearer synthetic-token-beta"), true);
  assert.equal(JSON.parse(p.upstream[1].body).account.id, "b".repeat(32));
});

test("session recovery and logout remain available from a stale tab", async (t) => {
  const p = await panel(t);
  await p.request(`/api/session/cloudflare-accounts/${p.second.id}/select`, { method: "POST" });
  const status = await p.request("/api/session/status", { accountId: p.first.id });
  assert.equal(status.status, 200);
  assert.equal(status.body.activeCloudflareAccount.id, p.second.id);
  assert.equal((await p.request("/api/setup/status", { accountId: p.first.id })).status, 200);
  assert.equal((await p.request("/api/session/logout", { method: "POST", accountId: p.first.id })).status, 200);
  assert.equal((await p.request("/api/zones", { accountId: p.first.id })).status, 401);
  assert.deepEqual(p.upstream, []);
});

test("account context does not replace authentication, CSRF or existing API compatibility", async (t) => {
  const p = await panel(t);
  assert.equal((await p.request("/api/zones", { accountId: p.first.id, cookie: "invalid-cookie" })).status, 401);
  assert.equal((await p.request("/api/zones", { method: "POST", accountId: p.first.id, csrfToken: "", body: { name: "example.test" } })).status, 403);
  assert.equal(p.upstream.length, 0);
  assert.equal((await p.request("/api/zones")).status, 200);
  assert.equal(p.upstream.length, 1);
});
