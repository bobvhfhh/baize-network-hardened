import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { generateTotpSecret } from "../src/services/panel-auth-service.js";
import { RateLimiterService } from "../src/services/rate-limiter-service.js";
import { allocatePanelPort, makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

const password = "strong-test-password";

async function startPanel(t, env = {}, { configured = true } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "network-rate-limit-"));
  const port = await allocatePanelPort();
  const container = createContainer(createConfig({
    DATA_DIR: dataDir,
    PORT: String(port),
    RATE_LIMIT_ATTEMPTS: "2",
    RATE_LIMIT_ADDRESS_ATTEMPTS: "20",
    SETUP_TOKEN: "local-rate-limit-setup-token",
    ...env,
  }));
  const secret = generateTotpSecret();
  const server = createServer(container.app);

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    container.sqliteStore.close();
    await removeTempDir(dataDir);
  });

  if (configured) {
    const result = container.panelAuthService.createPanelUserSetup({
      password,
      totpCode: makeTotp(secret),
      totpSecret: secret,
      username: "operator",
    });
    assert.equal(result.statusCode, 201);
    container.sqliteStore.createCloudflareAccounts([{
      email: "audit@example.invalid",
      globalApiKey: "synthetic-local-rate-limit-key",
      name: "Rate limit test",
    }]);
  }

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function post(pathname, body, headers = {}) {
    const response = await fetch(`${origin}${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, ...headers },
      body: JSON.stringify(body),
    });

    return {
      status: response.status,
      headers: response.headers,
      body: await response.json(),
    };
  }

  return {
    container,
    post,
    secret,
    login(user = "operator", submittedPassword = "incorrect-password", headers = {}) {
      return post("/api/session/connect", {
        user,
        password: submittedPassword,
      auth: makeTotp(secret, Date.now() + 30_000),
      }, headers);
    },
  };
}

test("login whitespace variants share the account attempt limit", async (t) => {
  const panel = await startPanel(t);

  assert.equal((await panel.login("operator")).status, 401);
  assert.equal((await panel.login("o perator")).status, 401);
  const blocked = await panel.login(" \topera\u00a0tor ", password);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
});

test("changing usernames and forwarded address headers cannot evade the address limit", async (t) => {
  const panel = await startPanel(t, { RATE_LIMIT_ADDRESS_ATTEMPTS: "3", TRUST_PROXY_HEADERS: "true" });

  for (let index = 1; index <= 3; index += 1) {
    const response = await panel.login(`unknown-${index}`, "incorrect-password", {
      "X-Forwarded-For": `192.0.2.${index}`,
      "X-Real-IP": `198.51.100.${index}`,
    });
    assert.equal(response.status, 401);
  }

  const blocked = await panel.login("operator", password, { "X-Forwarded-For": "203.0.113.20" });
  assert.equal(blocked.status, 429);
});

test("valid login preserves the cumulative address budget and returns a usable session", async (t) => {
  const panel = await startPanel(t, {
    RATE_LIMIT_ATTEMPTS: "8",
    RATE_LIMIT_ADDRESS_ATTEMPTS: "3",
  });

  assert.equal((await panel.login()).status, 401);
  const success = await panel.login("oper ator", password);
  assert.equal(success.status, 200);
  assert.equal(success.body.authenticated, true);
  assert.equal(success.body.setupRequired, false);
  assert.ok(success.body.csrfToken);
  assert.match(success.headers.get("set-cookie"), /cf_panel_session=.+;.*HttpOnly/);
  assert.equal((await panel.login()).status, 401);
  assert.equal((await panel.login("operator", password)).status, 429);
});

test("concurrent reuse of one TOTP code can create only one login session", async (t) => {
  const panel = await startPanel(t, {
    RATE_LIMIT_ATTEMPTS: "8",
    RATE_LIMIT_ADDRESS_ATTEMPTS: "20",
  });
  const code = makeTotp(panel.secret, Date.now() + 30_000);
  const login = () => panel.post("/api/session/connect", {
    user: "operator",
    password,
    auth: code,
  });

  const responses = await Promise.all([login(), login()]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 401]);
  assert.equal(panel.container.sqliteStore.database.prepare(
    "SELECT COUNT(*) AS count FROM panel_user WHERE last_totp_counter IS NOT NULL"
  ).get().count, 1);
});

test("capacity rejection keeps existing account limits until their window expires", async (t) => {
  const panel = await startPanel(t, {
    RATE_LIMIT_ATTEMPTS: "1",
    RATE_LIMIT_ADDRESS_ATTEMPTS: "20",
    RATE_LIMIT_MAX_BUCKETS: "2",
    RATE_LIMIT_WINDOW_MS: "1000",
  });
  let clock = 10_000;
  panel.container.credentialsController.authRateLimiter.now = () => clock;
  panel.container.credentialsController.loginAddressRateLimiter.now = () => clock;

  assert.equal((await panel.login("operator")).status, 401);
  assert.equal((await panel.login("unknown-user")).status, 401);
  assert.equal((await panel.login("another-user")).status, 429);
  assert.equal((await panel.login("operator", password)).status, 429);

  clock += 1000;
  assert.equal((await panel.login("operator", password)).status, 200);
});

test("first setup and administrator recovery retain their authentication checks", async (t) => {
  const panel = await startPanel(t, {}, { configured: false });

  assert.equal((await panel.login("operator", password)).status, 412);
  const secret = await panel.post("/api/setup/secret", { setupToken: "local-rate-limit-setup-token" });
  assert.equal(secret.status, 200);
  const admin = await panel.post("/api/setup/admin", {
    password,
    setupToken: "local-rate-limit-setup-token",
    totpCode: makeTotp(panel.secret),
    totpSecret: panel.secret,
    username: "operator",
  });
  assert.equal(admin.status, 201);
  assert.equal(admin.body.authenticated, true);
  assert.equal(admin.body.setupRequired, true);

  const recovery = await panel.login("oper ator", password);
  assert.equal(recovery.status, 200);
  assert.equal(recovery.body.authenticated, true);
  assert.equal(recovery.body.setupRequired, true);
});

test("setup token failures remain rate limited independently of login", async (t) => {
  const panel = await startPanel(t, {}, { configured: false });

  assert.equal((await panel.post("/api/setup/secret", { setupToken: "wrong-token" })).status, 401);
  assert.equal((await panel.post("/api/setup/secret", { setupToken: "wrong-token" })).status, 401);
  assert.equal((await panel.post("/api/setup/secret", {
    setupToken: "local-rate-limit-setup-token",
  })).status, 429);
});

test("rate limiter prunes expired keys and fails closed when full without evicting active keys", () => {
  let clock = 0;
  const limiter = new RateLimiterService({ limit: 1, maxBuckets: 2, now: () => clock, windowMs: 1000 });

  assert.equal(limiter.check("first").allowed, true);
  clock = 500;
  assert.equal(limiter.check("second").allowed, true);
  assert.equal(limiter.check("third").allowed, false);
  assert.equal(limiter.check("first").allowed, false);
  assert.equal(limiter.buckets.size, 2);

  clock = 1000;
  assert.equal(limiter.check("third").allowed, true);
  assert.equal(limiter.buckets.has("first"), false);
  assert.equal(limiter.check("second").allowed, false);
  assert.equal(limiter.buckets.size, 2);

  clock = 2000;
  assert.equal(limiter.check("fourth").allowed, true);
  assert.equal(limiter.buckets.size, 1);
});
