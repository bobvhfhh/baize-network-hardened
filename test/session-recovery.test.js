import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { generateTotpSecret } from "../src/services/panel-auth-service.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

const password = "strong-session-recovery-password";
const defaultGlobalApiKey = "synthetic-default-global-api-key";
const recoveryApiToken = "synthetic-recovery-api-token";
const deletedApiToken = "synthetic-deleted-api-token";

async function startPanel(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "network-session-recovery-"));
  const config = createConfig({ DATA_DIR: dataDir, SETUP_TOKEN: "synthetic-setup-token" });
  const container = createContainer(config);
  const server = createServer(container.app);

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    container.sqliteStore.close();
    await removeTempDir(dataDir);
  });

  const secret = generateTotpSecret();
  const setup = container.panelAuthService.createSetup({
    cfApiKey: defaultGlobalApiKey,
    cfEmail: "default@example.invalid",
    cloudflareName: "Default Global API Key",
    password,
    totpCode: makeTotp(secret),
    totpSecret: secret,
    username: "operator",
  });
  assert.equal(setup.statusCode, 201);

  const recovery = container.panelAuthService.createCloudflareAccount({
    apiToken: recoveryApiToken,
    authType: "api_token",
    cloudflareName: "Recovery Token",
  });
  const deleted = container.panelAuthService.createCloudflareAccount({
    apiToken: deletedApiToken,
    authType: "api_token",
    cloudflareName: "Deleted Token",
  });
  assert.equal(recovery.statusCode, 201);
  assert.equal(deleted.statusCode, 201);

  const session = container.credentialSessionService.create({
    activeCloudflareAccountId: deleted.account.id,
    authenticated: true,
  });
  container.sqliteStore.database.prepare("DELETE FROM cloudflare_accounts WHERE id = ?").run(deleted.account.id);

  const upstreamRequests = [];
  container.cloudflareClient.fetchImpl = async (_url, options) => {
    upstreamRequests.push(new Headers(options.headers));
    return Response.json({ success: true, result: [] });
  };

  await listenOnFetchSafePort(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  config.server.publicOrigin = origin;
  const cookie = `cf_panel_session=${session.id}`;
  const loginNow = (container.sqliteStore.getPanelUser().lastTotpCounter + 1) * 30_000;
  container.panelAuthService.now = () => loginNow;

  async function request(path, { body, cookie: submittedCookie = cookie, csrfToken = session.csrfToken, method = body ? "POST" : "GET" } = {}) {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: submittedCookie,
        Origin: origin,
        "X-CSRF-Token": csrfToken,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json();
    const serialized = JSON.stringify(payload);

    for (const sensitiveValue of [password, defaultGlobalApiKey, recoveryApiToken, deletedApiToken, secret.replace(/\s+/g, "")]) {
      assert.equal(serialized.includes(sensitiveValue), false);
    }
    assert.doesNotMatch(serialized, /"(?:apiToken|globalApiKey|passwordHash|passwordSalt|totpSecret)"\s*:/);

    return { status: response.status, headers: response.headers, body: payload };
  }

  return {
    container,
    deletedAccountId: deleted.account.id,
    loginBody: { user: "operator", password, auth: makeTotp(secret, loginNow) },
    recoveryAccountId: recovery.account.id,
    request,
    session,
    upstreamRequests,
  };
}

test("sessions with a deleted selection can inspect status and explicitly select a valid account", async (t) => {
  const panel = await startPanel(t);

  assert.equal((await panel.request("/api/zones")).status, 404);
  assert.equal(panel.upstreamRequests.length, 0);

  const status = await panel.request("/api/session/status");
  assert.equal(status.status, 200);
  assert.equal(status.body.authenticated, true);
  assert.equal(status.body.activeCloudflareAccount, null);
  assert.equal(status.body.hasCredentials, false);
  assert.equal(status.body.accounts.length, 2);
  assert.equal(status.body.accounts.every((account) => !account.active), true);
  assert.equal(panel.session.activeCloudflareAccountId, panel.deletedAccountId);
  assert.equal((await panel.request("/api/setup/status")).status, 200);
  assert.equal((await panel.request("/api/zones")).status, 404);
  assert.equal(panel.upstreamRequests.length, 0);

  const selectionPath = `/api/session/cloudflare-accounts/${panel.recoveryAccountId}/select`;
  assert.equal((await panel.request(selectionPath, { body: {}, csrfToken: "" })).status, 403);
  assert.equal((await panel.request(`/api/session/cloudflare-accounts/${panel.deletedAccountId}/select`, { body: {} })).status, 404);
  assert.equal(panel.session.activeCloudflareAccountId, panel.deletedAccountId);

  const selected = await panel.request(selectionPath, { body: {} });
  assert.equal(selected.status, 200);
  assert.equal(selected.body.activeCloudflareAccount.id, panel.recoveryAccountId);
  assert.equal(panel.session.activeCloudflareAccountId, panel.recoveryAccountId);
  assert.equal((await panel.request("/api/zones")).status, 200);
  assert.equal(panel.upstreamRequests.length, 1);
  assert.equal(panel.upstreamRequests[0].get("Authorization"), `Bearer ${recoveryApiToken}`);
  assert.equal(panel.upstreamRequests[0].has("X-Auth-Key"), false);
});

test("logout revokes a session with a deleted selection and expires its cookie", async (t) => {
  const panel = await startPanel(t);

  assert.equal((await panel.request("/api/session/logout", { body: {}, csrfToken: "" })).status, 403);
  assert.equal(panel.container.credentialSessionService.sessions.has(panel.session.id), true);

  const logout = await panel.request("/api/session/logout", { body: {} });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /^cf_panel_session=;/);
  assert.match(logout.headers.get("set-cookie"), /; Max-Age=0;/);
  assert.equal(panel.container.credentialSessionService.sessions.has(panel.session.id), false);
  const status = await panel.request("/api/session/status");
  assert.equal(status.status, 200);
  assert.equal(status.body.authenticated, false);
  assert.deepEqual(status.body.accounts, []);
  assert.equal((await panel.request("/api/zones")).status, 401);
  assert.equal(panel.upstreamRequests.length, 0);
});

test("login can replace a cookie whose selected account was deleted", async (t) => {
  const panel = await startPanel(t);

  const failedLogin = await panel.request("/api/session/connect", {
    body: { ...panel.loginBody, password: "incorrect-password" },
  });
  assert.equal(failedLogin.status, 401);
  assert.equal(failedLogin.headers.has("set-cookie"), false);

  const login = await panel.request("/api/session/connect", {
    body: { ...panel.loginBody, cloudflareAccountId: panel.recoveryAccountId },
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.authenticated, true);
  assert.equal(login.body.activeCloudflareAccount.id, panel.recoveryAccountId);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.notEqual(cookie, `cf_panel_session=${panel.session.id}`);
  const status = await panel.request("/api/session/status", { cookie });
  assert.equal(status.status, 200);
  assert.equal(status.body.activeCloudflareAccount.id, panel.recoveryAccountId);
  assert.equal((await panel.request("/api/zones", { cookie })).status, 200);
  assert.equal(panel.upstreamRequests.length, 1);
  assert.equal(panel.upstreamRequests[0].get("Authorization"), `Bearer ${recoveryApiToken}`);
  assert.equal(panel.upstreamRequests[0].has("X-Auth-Key"), false);
});
