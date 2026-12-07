import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import {
  createOtpAuthUrl,
  generateTotpSecret,
  verifyTotp,
} from "../src/services/panel-auth-service.js";
import { makeTotp } from "./helpers/panel-test-environment.js";

const setupToken = "synthetic-branding-setup-token";

function assertOtpUrl(urlText, secret, issuer = "两仪") {
  const url = new URL(urlText);
  assert.equal(url.protocol, "otpauth:");
  assert.equal(url.hostname, "totp");
  assert.equal(decodeURIComponent(url.pathname.slice(1)), `${issuer}:Cloudflare Panel`);
  assert.equal(url.searchParams.get("issuer"), issuer);
  assert.equal(url.searchParams.get("secret"), secret.replace(/\s+/g, ""));
  assert.deepEqual([...url.searchParams.keys()].sort(), ["issuer", "secret"]);
  return url;
}

async function listen(container, config) {
  const server = createServer(container.app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  config.server.publicOrigin = origin;

  return {
    async close() {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
    async request(path, { body, cookie = "" } = {}) {
      const response = await fetch(`${origin}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, headers: response.headers, body: await response.json() };
    },
  };
}

test("new TOTP URLs use Liangyi in both their default label and issuer metadata", () => {
  const secret = generateTotpSecret();
  assertOtpUrl(createOtpAuthUrl({ secret }), secret);
});

for (const [description, issuer] of [["empty", ""], ["whitespace", " \t\n "]]) {
  test(`${description} TOTP issuers fall back to Liangyi consistently`, () => {
    const secret = generateTotpSecret();
    assertOtpUrl(createOtpAuthUrl({ issuer, secret }), secret);
  });
}

test("changing the old spider issuer leaves the bound TOTP secret and code unchanged", () => {
  const secret = generateTotpSecret();
  const oldUrl = assertOtpUrl(createOtpAuthUrl({ issuer: "蜘蛛网络", secret }), secret, "蜘蛛网络");
  const newUrl = assertOtpUrl(createOtpAuthUrl({ secret }), secret);
  const now = 1_800_000_000_000;
  const oldBoundSecret = oldUrl.searchParams.get("secret");
  const newBoundSecret = newUrl.searchParams.get("secret");
  const code = makeTotp(oldBoundSecret, now);

  assert.equal(oldBoundSecret, newBoundSecret);
  assert.equal(makeTotp(newBoundSecret, now), code);
  assert.equal(verifyTotp(code, newBoundSecret, { now }), true);
  const oldParameters = new URLSearchParams(oldUrl.search);
  const newParameters = new URLSearchParams(newUrl.search);
  oldParameters.delete("issuer");
  newParameters.delete("issuer");
  assert.equal(oldParameters.toString(), newParameters.toString());
});

test("setup-secret HTTP responses provision Liangyi only after the setup token is verified", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "liangyi-branding-setup-"));
  let container;
  let panel;
  t.after(async () => {
    if (panel) await panel.close();
    if (container) container.sqliteStore.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const config = createConfig({ DATA_DIR: dataDir, SETUP_TOKEN: setupToken });
  container = createContainer(config);
  panel = await listen(container, config);

  const refused = await panel.request("/api/setup/secret", { body: { setupToken: "wrong-token" } });
  assert.equal(refused.status, 401);
  assert.equal(Object.hasOwn(refused.body, "secret"), false);
  assert.equal(Object.hasOwn(refused.body, "otpauthUrl"), false);

  const response = await panel.request("/api/setup/secret", { body: { setupToken } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const url = assertOtpUrl(response.body.otpauthUrl, response.body.secret);
  assert.match(url.searchParams.get("secret"), /^[A-Z2-7]{32}$/);
  assert.equal(container.sqliteStore.hasPanelUser(), false);
  assert.equal(container.operationHistoryService.list().total, 0);
});

test("a stored spider-issuer binding and encrypted Cloudflare token survive reopening and real HTTP login", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "liangyi-branding-existing-"));
  let container;
  let panel;
  t.after(async () => {
    if (panel) await panel.close();
    if (container) container.sqliteStore.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const config = createConfig({ DATA_DIR: dataDir, SETUP_TOKEN: setupToken });
  const password = "synthetic-branding-admin-password";
  const apiToken = "synthetic-branding-cloudflare-token";
  const legacySecret = generateTotpSecret();
  const oldUrl = assertOtpUrl(createOtpAuthUrl({ issuer: "蜘蛛网络", secret: legacySecret }), legacySecret, "蜘蛛网络");
  const boundSecret = oldUrl.searchParams.get("secret");

  container = createContainer(config);
  const setup = container.panelAuthService.createSetup({
    apiToken,
    authType: "api_token",
    cloudflareName: "Existing account",
    password,
    totpCode: makeTotp(boundSecret),
    totpSecret: boundSecret,
    username: "operator",
  });
  assert.equal(setup.statusCode, 201);
  const userBefore = container.sqliteStore.database.prepare("SELECT * FROM panel_user").get();
  const accountBefore = container.sqliteStore.database.prepare("SELECT * FROM cloudflare_accounts").get();
  assert.match(userBefore.totp_secret, /^enc:v1:/);
  assert.match(accountBefore.api_token, /^enc:v1:/);
  const secretKeyBefore = await readFile(config.database.secretPath);
  container.sqliteStore.close();
  container = undefined;

  container = createContainer(config);
  assert.deepEqual(container.sqliteStore.database.prepare("SELECT * FROM panel_user").get(), userBefore);
  assert.deepEqual(container.sqliteStore.database.prepare("SELECT * FROM cloudflare_accounts").get(), accountBefore);
  assert.deepEqual(await readFile(config.database.secretPath), secretKeyBefore);
  assert.equal(container.sqliteStore.getPanelUser().totpSecret, boundSecret);
  assert.equal(container.sqliteStore.getCloudflareAccount(accountBefore.id).apiToken, apiToken);
  const loginNow = (Number(userBefore.last_totp_counter) + 1) * 30_000;
  container.panelAuthService.now = () => loginNow;
  const upstreamRequests = [];
  container.cloudflareClient.fetchImpl = async (_url, options) => {
    upstreamRequests.push(new Headers(options.headers));
    return Response.json({ success: true, result: [] });
  };
  panel = await listen(container, config);
  const loginBody = { user: "operator", password, auth: makeTotp(boundSecret, loginNow) };
  const login = await panel.request("/api/session/connect", { body: loginBody });
  assert.equal(login.status, 200);
  assert.equal(login.body.authenticated, true);
  assert.equal(login.body.setupRequired, false);
  assert.equal(login.body.activeCloudflareAccount.id, accountBefore.id);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^cf_panel_session=[A-Za-z0-9_-]{43}$/);
  const status = await panel.request("/api/session/status", { cookie });
  assert.equal(status.body.authenticated, true);
  assert.equal(status.body.activeCloudflareAccount.id, accountBefore.id);
  assert.equal(upstreamRequests.length, 0);
  const zones = await panel.request("/api/zones", { cookie });
  assert.equal(zones.status, 200);
  assert.equal(upstreamRequests.length, 1);
  assert.equal(upstreamRequests[0].get("Authorization"), `Bearer ${apiToken}`);
  const replay = await panel.request("/api/session/connect", { body: loginBody });
  assert.equal(replay.status, 401);
  assert.equal(replay.headers.has("set-cookie"), false);
  const configured = await panel.request("/api/setup/secret", { body: { setupToken } });
  assert.equal(configured.status, 409);
  assert.equal(Object.hasOwn(configured.body, "secret"), false);
  const accountAfter = container.sqliteStore.database.prepare("SELECT * FROM cloudflare_accounts").get();
  assert.deepEqual(accountAfter, accountBefore);
  const userAfter = container.sqliteStore.database.prepare("SELECT * FROM panel_user").get();
  const { last_totp_counter: _oldCounter, updated_at: _oldUpdate, ...oldBinding } = userBefore;
  const { last_totp_counter: _newCounter, updated_at: _newUpdate, ...newBinding } = userAfter;
  assert.deepEqual(newBinding, oldBinding);
  assert.equal(Number(userAfter.last_totp_counter), loginNow / 30_000);
  assert.deepEqual(await readFile(config.database.secretPath), secretKeyBefore);
  for (const result of [login, status, zones, replay, configured]) {
    const serialized = JSON.stringify(result.body);
    for (const sensitive of [boundSecret, password, apiToken, secretKeyBefore.toString().trim()]) {
      assert.equal(serialized.includes(sensitive), false);
    }
  }
});
