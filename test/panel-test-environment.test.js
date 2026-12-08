import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { preparePanelTestEnvironment } from "./helpers/panel-test-environment.js";

async function listen(t, server) {
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

test("registered dynamic panel ports support automatic setup and authenticated requests", async (t) => {
  const prepared = preparePanelTestEnvironment({ PORT: "0", SQLITE_PATH: ":memory:" });
  const config = createConfig(prepared.env);
  const container = createContainer(config);
  t.after(() => {
    container.sqliteStore.close();
    prepared.cleanup();
  });
  const port = await listen(t, createServer(container.app));
  config.server.publicOrigin = `http://127.0.0.1:${port}`;
  assert.equal(prepared.registerPort(port), port);

  const response = await fetch(`http://127.0.0.1:${port}/api/operation-history`);
  assert.equal(response.status, 200);
  await response.json();
  assert.equal(container.panelAuthService.getSetupState().setupRequired, false);
  assert.equal(container.sqliteStore.listCloudflareAccounts().length, 1);
});

test("cleaning a registered panel removes authentication from its actual port", async (t) => {
  const prepared = preparePanelTestEnvironment({ PORT: "0" });
  t.after(() => prepared.cleanup());
  const port = await listen(t, createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ cookie: request.headers.cookie || "" }));
  }));
  prepared.registerPort(port);
  prepared.cleanup();

  const response = await fetch(`http://127.0.0.1:${port}/api/echo`);
  assert.deepEqual(await response.json(), { cookie: "" });
});

test("panel children use isolated configuration when the parent has deployment variables", (t) => {
  const inherited = {
    HOST: "0.0.0.0",
    PUBLIC_ORIGIN: "https://parent.example.com",
    SECURE_COOKIES: "true",
    TRUST_PROXY_HEADERS: "true",
    PANEL_SECRET_KEY: "synthetic-parent-key-material-for-tests",
    PANEL_SECRET_KEY_FILE: "parent-key-file",
    CLOUDFLARE_API_ENDPOINT_MODE: "custom-https",
    CLOUDFLARE_API_BASE_URL: "https://parent.example.com/cloudflare",
    CLOUDFLARE_REQUEST_TIMEOUT_MS: "1",
    RATE_LIMIT_ATTEMPTS: "1",
    RATE_LIMIT_ADDRESS_ATTEMPTS: "1",
    RATE_LIMIT_WINDOW_MS: "1",
    RATE_LIMIT_MAX_BUCKETS: "1",
    ENABLE_D1_SQL_CONSOLE: "true",
    ENABLE_D1_SQL_MUTATIONS: "true",
    SESSION_TTL_DAYS: "1",
    DATA_DIR: "parent-data-directory",
    SETUP_TOKEN_PATH: "parent-setup-token",
  };
  const prepared = preparePanelTestEnvironment({ PORT: "0" });
  t.after(() => prepared.cleanup());
  const config = createConfig({ ...inherited, ...prepared.env });

  assert.equal(config.server.host, "127.0.0.1");
  assert.equal(config.server.publicOrigin, "http://127.0.0.1:0");
  assert.equal(config.server.secureCookies, false);
  assert.equal(config.server.trustProxyHeaders, false);
  assert.equal(config.database.secretKey, "");
  assert.equal(config.database.secretKeyFile, "");
  assert.equal(config.cloudflare.endpointMode, "official");
  assert.equal(config.cloudflare.apiBaseUrl, "https://api.cloudflare.com/client/v4");
  assert.equal(config.cloudflare.requestTimeoutMs, 15000);
  assert.deepEqual(config.features, { d1SqlConsoleAllowMutations: false, d1SqlConsoleEnabled: false });
  assert.deepEqual(config.security, {
    rateLimitAddressAttempts: 30,
    rateLimitAttempts: 8,
    rateLimitMaxBuckets: 10000,
    rateLimitWindowMs: 900000,
    setupToken: "test-setup-token",
    setupTokenPath: prepared.env.SETUP_TOKEN_PATH,
  });
  assert.equal(config.session.ttlDays, 30);
  assert.equal(config.database.path.startsWith(prepared.env.DATA_DIR), true);
});

test("panel fixtures retain explicit configuration overrides", (t) => {
  const prepared = preparePanelTestEnvironment({
    PORT: "0",
    HOST: "127.0.0.2",
    RATE_LIMIT_ATTEMPTS: "2",
    CLOUDFLARE_API_BASE_URL: "http://127.0.0.1:12345/client/v4",
  });
  t.after(() => prepared.cleanup());
  const config = createConfig(prepared.env);
  assert.equal(config.server.host, "127.0.0.2");
  assert.equal(config.security.rateLimitAttempts, 2);
  assert.equal(config.cloudflare.endpointMode, "loopback-http");
  assert.equal(config.cloudflare.apiBaseUrl, "http://127.0.0.1:12345/client/v4");
});
