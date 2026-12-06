import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { CloudflareAccountService } from "../src/services/cloudflare-account-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { PanelAuthService, generateTotpSecret } from "../src/services/panel-auth-service.js";
import { SecretBox } from "../src/services/secret-box.js";
import { SqliteStore } from "../src/services/sqlite-store.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { createSessionActions } from "../public/js/actions/session-actions.js";
import { createCloudflareAccountDraft, state } from "../public/js/state.js";
import { renderCloudflareCredentialFields } from "../public/js/views/cloudflare-credential-fields.js";

const testKeyMaterial = "test-encryption-material-for-api-tokens";
const firstToken = "first-zone-scoped-test-api-token";
const secondToken = "second-zone-scoped-test-api-token";

async function withStore(callback) {
  const dir = await mkdtemp(join(tmpdir(), "cf-token-"));
  const store = new SqliteStore({ databasePath: join(dir, "panel.sqlite"), secretKey: testKeyMaterial });

  try {
    await callback(store);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  return `http://127.0.0.1:${server.address().port}`;
}

async function closeServer(server) {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("SQLite migrates legacy encrypted accounts without changing their ciphertext and stores multiple Token accounts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-token-migration-"));
  const databasePath = join(dir, "panel.sqlite");
  const legacyCiphertext = new SecretBox({ keyMaterial: testKeyMaterial }).encrypt("legacy-global-api-key");
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE cloudflare_accounts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      global_api_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  database.prepare("INSERT INTO cloudflare_accounts VALUES (?, ?, ?, ?, ?, ?)").run(
    "cf_legacy", "旧账号", "legacy@example.com", legacyCiphertext, "2026-01-01", "2026-01-02"
  );
  database.close();
  let store;

  try {
    store = new SqliteStore({ databasePath, secretKey: testKeyMaterial });
    const legacy = store.getCloudflareAccount("cf_legacy");
    assert.equal(legacy.authType, "global_api_key");
    assert.equal(legacy.globalApiKey, "legacy-global-api-key");
    assert.equal(legacy.apiToken, "");
    const migrated = store.database.prepare("SELECT * FROM cloudflare_accounts WHERE id = ?").get("cf_legacy");
    assert.equal(migrated.global_api_key, legacyCiphertext);
    assert.equal(migrated.api_token, null);
    assert.equal(migrated.created_at, "2026-01-01");
    assert.equal(migrated.updated_at, "2026-01-02");

    const tokenAccount = store.createCloudflareAccount({ apiToken: firstToken, authType: "api_token", name: "DNS Token" });
    store.createCloudflareAccount({ apiToken: secondToken, authType: "api_token", name: "另一 Token" });
    const storedToken = store.database.prepare("SELECT * FROM cloudflare_accounts WHERE id = ?").get(tokenAccount.id);
    assert.equal(storedToken.email, null);
    assert.equal(storedToken.global_api_key, "");
    assert.match(storedToken.api_token, /^enc:v1:/);
    assert.notEqual(storedToken.api_token, firstToken);
    assert.equal(store.listCloudflareAccounts().length, 3);
    assert.throws(() => new SecretBox({ keyMaterial: "wrong-encryption-material" }).decrypt(storedToken.api_token));

    store.close();
    store = new SqliteStore({ databasePath, secretKey: testKeyMaterial });
    assert.equal(store.getCloudflareAccount(tokenAccount.id).apiToken, firstToken);
    assert.equal(store.getCloudflareAccount("cf_legacy").globalApiKey, "legacy-global-api-key");
    assert.equal(store.listCloudflareAccounts().length, 3);

    const accounts = new CloudflareAccountService({ store });
    const safeAccounts = JSON.stringify(accounts.listSafe(tokenAccount.id));
    assert.doesNotMatch(safeAccounts, /first-zone|second-zone|legacy-global-api-key|globalApiKey|apiToken/);
    assert.equal(accounts.getSafeAccount(tokenAccount.id).authType, "api_token");
    assert.equal(accounts.getCredentials(tokenAccount.id).apiToken, firstToken);
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("account validation accepts Token-only credentials and rejects mixed or unknown authentication types", async () => {
  await withStore((store) => {
    const service = new PanelAuthService({ store });
    const secret = generateTotpSecret();
    assert.equal(service.createSetup({
      apiToken: firstToken,
      authType: "api_token",
      password: "strong-test-password",
      username: "operator",
      totpSecret: secret,
      totpCode: makeTotp(secret),
    }).statusCode, 201);
    assert.equal(store.getCloudflareAccount().authType, "api_token");

    for (const input of [
      { apiToken: secondToken, authType: "api_token", cfApiKey: "mixed-global-api-key" },
      { apiToken: secondToken, authType: "global_api_key", cfEmail: "legacy@example.com", cfApiKey: "mixed-global-api-key" },
      { apiToken: secondToken, authType: "unknown" },
      { apiToken: "token with whitespace", authType: "api_token" },
    ]) {
      assert.equal(service.createCloudflareAccount(input).statusCode, 400);
    }

    assert.equal(store.listCloudflareAccounts().length, 1);
    assert.equal(service.createCloudflareAccount({ apiToken: secondToken, cloudflareName: "Token without email" }).statusCode, 201);
    assert.equal(service.createCloudflareAccount({ cfEmail: "legacy@example.com", cfApiKey: "legacy-global-api-key" }).statusCode, 201);
  });
});

test("CloudflareClient isolates Token and legacy credentials, blocks alternate origins and redacts upstream credential echoes", async () => {
  const requests = [];
  const client = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: firstToken,
    authType: "api_token",
    requestTimeoutMs: 1000,
    async fetchImpl(url, options) {
      await Promise.resolve();
      requests.push({ url: String(url), ...options });
      return Response.json({ result: [], success: true });
    },
  });

  await client.getRaw("/zones", {}, { "X-Auth-Key": "unexpected-key", "X-Auth-Email": "unexpected@example.com", Authorization: "unexpected-auth" });
  assert.equal(requests[0].headers.get("Authorization"), `Bearer ${firstToken}`);
  assert.equal(requests[0].headers.has("X-Auth-Key"), false);
  assert.equal(requests[0].headers.has("X-Auth-Email"), false);
  assert.equal(requests[0].redirect, "error");

  await Promise.all([
    client.withCredentials({ apiToken: secondToken, authType: "api_token" }, () => client.get("/zones")),
    client.withCredentials({ email: "legacy@example.com", globalApiKey: "legacy-global-api-key" }, () => client.get("/zones")),
  ]);
  assert.equal(requests[1].headers.get("Authorization"), `Bearer ${secondToken}`);
  assert.equal(requests[2].headers.has("Authorization"), false);
  assert.equal(requests[2].headers.get("X-Auth-Email"), "legacy@example.com");
  assert.equal(requests[2].headers.get("X-Auth-Key"), "legacy-global-api-key");
  await assert.rejects(client.get("https://untrusted.invalid/zones"), (error) => error.statusCode === 400);
  await assert.rejects(client.withCredentials({ apiToken: secondToken, globalApiKey: "mixed-key" }, () => client.get("/zones")), (error) => error.statusCode === 412);
  assert.equal(requests.length, 3);

  client.fetchImpl = async () => Response.json({ errors: [{ message: `invalid token: ${firstToken}` }], success: false }, { status: 403 });
  await assert.rejects(client.get("/zones"), (error) => {
    assert.equal(error.statusCode, 403);
    assert.equal(error.message, "invalid token: [redacted]");
    return true;
  });
});

test("native fetch does not follow a redirect carrying either credential type", async () => {
  let targetRequests = 0;
  const target = createServer((_request, response) => {
    targetRequests += 1;
    response.end(JSON.stringify({ success: true, result: [] }));
  });
  const targetOrigin = await listen(target);
  const source = createServer((_request, response) => {
    response.writeHead(302, { Location: `${targetOrigin}/capture` });
    response.end();
  });
  const sourceOrigin = await listen(source);

  try {
    for (const credentials of [
      { apiToken: firstToken, authType: "api_token" },
      { email: "legacy@example.com", globalApiKey: "legacy-global-api-key" },
    ]) {
      const client = new CloudflareClient({ apiBaseUrl: sourceOrigin, endpointMode: "loopback-http", requestTimeoutMs: 1000, ...credentials });
      await assert.rejects(client.get("/zones"), (error) => error.statusCode === 502);
    }

    assert.equal(targetRequests, 0);
  } finally {
    await closeServer(source);
    await closeServer(target);
  }
});

test("Cloudflare request timeout remains active until the response body completes", async () => {
  for (const consumeResponse of [
    async (client) => client.get("/zones"),
    async (client) => {
      const response = await client.getRaw("/zones");
      return response.text();
    },
  ]) {
    let requestSignal;
    const client = new CloudflareClient({
      apiBaseUrl: "https://api.cloudflare.com/client/v4",
      apiToken: firstToken,
      authType: "api_token",
      requestTimeoutMs: 30,
      async fetchImpl(_url, options) {
        requestSignal = options.signal;
        return new Response(new ReadableStream({ start() {} }));
      },
    });

    await assert.rejects(consumeResponse(client), (error) => error.statusCode === 504);
    assert.equal(requestSignal.aborted, true);
  }
});

test("raw Cloudflare deadlines error unread response bodies and discard prefetched chunks", { timeout: 1000 }, async () => {
  let requestSignal;
  let cancelCount = 0;
  const client = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: firstToken,
    authType: "api_token",
    requestTimeoutMs: 30,
    async fetchImpl(_url, options) {
      requestSignal = options.signal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("prefetched response"));
        },
        cancel() {
          cancelCount += 1;
        },
      }));
    },
  });

  const response = await client.getRaw("/zones");
  const reader = response.body.getReader();

  await assert.rejects(reader.closed, (error) => error.statusCode === 504);
  await assert.rejects(reader.read(), (error) => error.statusCode === 504);
  assert.equal(requestSignal.aborted, true);
  assert.equal(cancelCount, 1);
});

test("Cloudflare response stream failures surface as upstream gateway errors", async () => {
  const client = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: firstToken,
    authType: "api_token",
    requestTimeoutMs: 1000,
    async fetchImpl() {
      return new Response(new ReadableStream({
        start(controller) {
          controller.error(new Error("synthetic socket reset"));
        },
      }));
    },
  });

  await assert.rejects(client.get("/zones"), (error) => error.statusCode === 502);
});

test("raw Cloudflare response stream failures do not expose transport details", async () => {
  const client = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: firstToken,
    authType: "api_token",
    requestTimeoutMs: 1000,
    async fetchImpl() {
      return new Response(new ReadableStream({
        start(controller) {
          controller.error(new Error("synthetic socket reset"));
        },
      }));
    },
  });

  await assert.rejects(async () => {
    const response = await client.getRaw("/accounts/account-id/storage/kv/namespaces/namespace-id/values/key");
    await response.text();
  }, (error) => error.statusCode === 502 && !error.message.includes("synthetic socket reset"));
});

test("setup, account selection and Cloudflare routes keep Token secrets server-side", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-token-http-"));
  const config = createConfig({
    CF_PANEL_SKIP_DOTENV: "true",
    DATA_DIR: dir,
    PANEL_SECRET_KEY: testKeyMaterial,
    SETUP_TOKEN: "token-test-setup-token",
  });
  const container = createContainer(config);
  const sentCredentials = [];
  container.cloudflareClient.fetchImpl = async (_url, options) => {
    sentCredentials.push(new Headers(options.headers));
    return Response.json({ result: [], success: true });
  };
  const server = createServer(container.app);
  const origin = await listen(server);
  const secret = generateTotpSecret();

  async function jsonRequest(path, { body, cookie = "", csrfToken = "", method = body ? "POST" : "GET" } = {}) {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrfToken },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json();
    assert.doesNotMatch(JSON.stringify(payload), /first-zone-scoped-test-api-token|second-zone-scoped-test-api-token|legacy-global-api-key/);
    return { response, payload };
  }

  try {
    const admin = await jsonRequest("/api/setup/admin", { body: {
      password: "strong-test-password",
      setupToken: "token-test-setup-token",
      totpSecret: secret,
      totpCode: makeTotp(secret),
      username: "operator",
    } });
    assert.equal(admin.response.status, 201);
    const cookie = admin.response.headers.get("Set-Cookie").split(";")[0];
    const csrfToken = admin.payload.csrfToken;
    const auth = { cookie, csrfToken };
    const accounts = await jsonRequest("/api/setup/cloudflare-accounts", { ...auth, body: { accounts: [
      { apiToken: firstToken, authType: "api_token", cloudflareName: "DNS first" },
      { apiToken: secondToken, authType: "api_token", cloudflareName: "DNS second" },
    ] } });
    assert.equal(accounts.response.status, 201);
    assert.equal(accounts.payload.accounts.length, 2);
    assert.equal(accounts.payload.activeCloudflareAccount.authType, "api_token");
    assert.equal(Object.hasOwn(accounts.payload.activeCloudflareAccount, "apiToken"), false);
    assert.equal((await jsonRequest("/api/zones", auth)).response.status, 200);
    assert.equal(sentCredentials.at(-1).get("Authorization"), `Bearer ${firstToken}`);

    const secondId = accounts.payload.accounts[1].id;
    assert.equal((await jsonRequest(`/api/session/cloudflare-accounts/${secondId}/select`, { ...auth, body: {} })).response.status, 200);
    assert.equal((await jsonRequest("/api/zones", auth)).response.status, 200);
    assert.equal(sentCredentials.at(-1).get("Authorization"), `Bearer ${secondToken}`);

    const legacy = await jsonRequest("/api/session/cloudflare-accounts", { ...auth, body: {
      cfApiKey: "legacy-global-api-key", cfEmail: "legacy@example.com", cloudflareName: "Legacy account"
    } });
    assert.equal(legacy.response.status, 201);
    assert.equal(legacy.payload.activeCloudflareAccount.authType, "global_api_key");
    assert.equal((await jsonRequest("/api/zones", auth)).response.status, 200);
    assert.equal(sentCredentials.at(-1).get("X-Auth-Key"), "legacy-global-api-key");
    assert.equal(sentCredentials.at(-1).has("Authorization"), false);
    const status = await jsonRequest("/api/session/status", auth);
    assert.equal(status.payload.accounts.length, 3);
    assert.equal((await jsonRequest("/api/operation-history", auth)).response.status, 200);
  } finally {
    await closeServer(server);
    container.sqliteStore.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("missing selected Token accounts never fall back to a default Global API Key account", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-token-no-fallback-"));
  const container = createContainer(createConfig({
    CF_PANEL_SKIP_DOTENV: "true",
    DATA_DIR: dir,
    PANEL_SECRET_KEY: testKeyMaterial,
    SETUP_TOKEN: "token-no-fallback-setup-token",
  }));
  const secret = generateTotpSecret();
  const setup = container.panelAuthService.createSetup({
    cfApiKey: "default-global-api-key",
    cfEmail: "default@example.com",
    password: "strong-test-password",
    username: "operator",
    totpSecret: secret,
    totpCode: makeTotp(secret),
  });
  assert.equal(setup.statusCode, 201);
  const token = container.panelAuthService.createCloudflareAccount({ apiToken: firstToken, authType: "api_token" }).account;
  let upstreamRequests = 0;
  container.cloudflareClient.fetchImpl = async () => {
    upstreamRequests += 1;
    return Response.json({ success: true, result: [] });
  };
  const server = createServer(container.app);
  const origin = await listen(server);

  async function requestWithSelectedAccount(accountId) {
    const session = container.credentialSessionService.create({ activeCloudflareAccountId: accountId, authenticated: true });
    return fetch(`${origin}/api/zones`, { headers: { Cookie: `cf_panel_session=${session.id}` } });
  }

  try {
    container.sqliteStore.database.prepare("DELETE FROM cloudflare_accounts WHERE id = ?").run(token.id);
    for (const accountId of [token.id, "cf_nonexistent_token"]) {
      const response = await requestWithSelectedAccount(accountId);
      assert.equal(response.status, 404);
      assert.match((await response.json()).error, /所选 Cloudflare 账号不存在/);
    }

    assert.equal(upstreamRequests, 0);
    assert.equal((await requestWithSelectedAccount("")).status, 200);
    assert.equal(upstreamRequests, 1);
  } finally {
    await closeServer(server);
    container.sqliteStore.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Token is the default form type and switching types clears inactive secrets", () => {
  const draft = createCloudflareAccountDraft();
  assert.equal(draft.authType, "api_token");
  const markup = renderCloudflareCredentialFields(draft);
  assert.match(markup, /value="api_token" selected/);
  assert.match(markup, /Zone \/ Zone \/ Read/);
  assert.match(markup, /Zone \/ DNS \/ Edit/);
  assert.match(markup, /Zone Resources 限定到指定域名/);
  assert.match(markup, /面板不会自动扩展 Token 权限/);

  const tokenInput = { disabled: false, value: firstToken };
  const emailInput = { disabled: true, value: "" };
  const keyInput = { disabled: true, value: "" };
  const groups = [
    { dataset: { cfMode: "api_token" }, querySelectorAll: () => [tokenInput] },
    { dataset: { cfMode: "global_api_key" }, querySelectorAll: () => [emailInput, keyInput] },
  ];
  const select = { value: "global_api_key" };
  const scope = { querySelector: () => select, querySelectorAll: () => groups };
  const actions = createSessionActions({ loadZones() {}, renderApp() {} });
  state.setupSubmitting = false;
  state.cloudflareAccountSaving = false;
  actions.changeCloudflareCredentialType({ target: { closest: () => scope } });
  assert.equal(tokenInput.value, "");
  assert.equal(tokenInput.disabled, true);
  assert.equal(groups[0].hidden, true);
  assert.equal(emailInput.disabled, false);
  assert.equal(keyInput.disabled, false);

  emailInput.value = "legacy@example.com";
  keyInput.value = "legacy-global-api-key";
  select.value = "api_token";
  actions.changeCloudflareCredentialType({ target: { closest: () => scope } });
  assert.equal(emailInput.value, "");
  assert.equal(keyInput.value, "");
  assert.equal(keyInput.disabled, true);
  assert.equal(tokenInput.disabled, false);
});

test("frontend account dialog submits a Token without requiring email or Global API Key", async () => {
  const previousDocument = global.document;
  const previousFormData = global.FormData;
  const previousFetch = global.fetch;
  const fields = {
    apiToken: { value: firstToken },
    authType: { value: "api_token" },
    cloudflareName: { value: "DNS Token" },
  };
  const form = {
    querySelector(selector) {
      const name = String(selector).match(/^\[name="([^"]+)"\]$/)?.[1];
      return fields[name] || null;
    },
    querySelectorAll: () => [],
  };
  global.document = { querySelector: () => form };
  global.FormData = class {
    get(name) { return fields[name]?.value || ""; }
  };
  const payloads = [];
  global.fetch = async (url, options) => {
    assert.equal(url, "/api/session/cloudflare-accounts");
    payloads.push(JSON.parse(options.body));
    return Response.json({
      accounts: [{ id: "cf_token", name: "DNS Token", authType: "api_token" }],
      activeCloudflareAccount: { id: "cf_token", name: "DNS Token", authType: "api_token" },
      authenticated: true,
      csrfToken: "test-csrf-token",
      hasCredentials: true,
      loginRequired: true,
      setupRequired: false,
    }, { status: 201 });
  };

  try {
    state.cloudflareAccountDialogOpen = true;
    state.cloudflareAccountError = "";
    state.cloudflareAccountSaving = false;
    state.setupSubmitting = false;
    const actions = createSessionActions({ async loadZones() {}, renderApp() {} });
    await actions.submitCloudflareAccount({ preventDefault() {} });
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0], {
      apiToken: firstToken,
      authType: "api_token",
      cfApiKey: "",
      cfEmail: "",
      cloudflareName: "DNS Token",
    });
    assert.equal(state.cloudflareAccountDialogOpen, false);
    assert.equal(state.activeCloudflareAccountId, "cf_token");
    assert.equal(state.cloudflareAccountError, "");
  } finally {
    global.document = previousDocument;
    global.FormData = previousFormData;
    global.fetch = previousFetch;
  }
});

test("frontend setup submits Token-only accounts and clears their drafts after success", async () => {
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const values = { apiToken: firstToken, authType: "api_token", cloudflareName: "DNS setup", cfApiKey: "", cfEmail: "" };
  const row = {
    querySelector(selector) {
      const name = String(selector).match(/^\[name="([^"]+)"\]$/)?.[1];
      return { value: values[name] || "" };
    },
  };
  global.document = { querySelectorAll: () => [row] };
  const payloads = [];
  global.fetch = async (url, options) => {
    assert.equal(url, "/api/setup/cloudflare-accounts");
    payloads.push(JSON.parse(options.body));
    return Response.json({
      accounts: [{ id: "cf_setup_token", name: "DNS setup", authType: "api_token" }],
      activeCloudflareAccount: { id: "cf_setup_token", name: "DNS setup", authType: "api_token" },
      authenticated: true,
      csrfToken: "test-setup-csrf-token",
      hasCredentials: true,
      loginRequired: true,
      setupRequired: false,
    }, { status: 201 });
  };

  try {
    state.sessionAuthenticated = true;
    state.setupSubmitting = false;
    state.setupRequired = true;
    state.setupStep = "cloudflare";
    state.sessionError = "";
    const actions = createSessionActions({ async loadZones() {}, renderApp() {} });
    await actions.completeCloudflareSetup({ preventDefault() {} });
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0], { accounts: [values] });
    assert.equal(state.setupRequired, false);
    assert.equal(state.connected, true);
    assert.equal(state.setupCloudflareAccounts.some((account) => account.apiToken), false);
  } finally {
    global.document = previousDocument;
    global.fetch = previousFetch;
  }
});
