import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { generateTotpSecret, PanelAuthService } from "../src/services/panel-auth-service.js";
import { SqliteStore } from "../src/services/sqlite-store.js";
import { allocateFetchSafePort, listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/temp-dir.js";

const password = "synthetic-audit-password";
const keyMaterial = "synthetic-auth-audit-encryption-key-material";
const setupToken = "synthetic-auth-audit-setup-token";

function createStore(t) {
  const store = new SqliteStore({ databasePath: ":memory:", secretKey: keyMaterial });
  t.after(() => store.close());
  return store;
}

function adminInput() {
  const totpSecret = generateTotpSecret();
  return {
    apiToken: "synthetic-auth-audit-cloudflare-token",
    authType: "api_token",
    password,
    totpCode: makeTotp(totpSecret),
    totpSecret,
    username: "operator",
  };
}

async function startPanel(t) {
  const config = createConfig({
    PANEL_SECRET_KEY: keyMaterial, PORT: "0", SETUP_TOKEN: setupToken, SQLITE_PATH: ":memory:",
    RATE_LIMIT_ATTEMPTS: "100", RATE_LIMIT_ADDRESS_ATTEMPTS: "100",
  });
  const container = createContainer(config);
  const server = createServer(container.app);
  await listenOnFetchSafePort(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  config.server.publicOrigin = origin;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    container.sqliteStore.close();
  });

  return {
    container,
    async post(path, body, headers = {}) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, ...headers },
        body: JSON.stringify(body),
      });
      return { status: response.status, headers: response.headers, body: await response.json() };
    },
  };
}

for (const method of ["createPanelUserSetup", "createSetup"]) {
  test(`${method} rejects structured administrator fields before creating credentials`, async (t) => {
    for (const field of ["username", "password", "totpSecret", "totpCode"]) {
      for (const kind of ["array", "object", "shadowed conversion"]) {
        await t.test(`${field}: ${kind}`, (t) => {
          const store = createStore(t);
          const service = new PanelAuthService({ store });
          const input = adminInput();
          input[field] = kind === "array"
            ? [input[field]]
            : kind === "object" ? {} : { toString: null };

          const result = service[method](input);

          assert.equal(result.statusCode, 400);
          assert.equal(store.hasPanelUser(), false);
          assert.equal(store.hasCloudflareAccounts(), false);
        });
      }
    }
  });
}

test("Cloudflare account setup rejects structured credentials before inserting any account", async (t) => {
  for (const method of ["createCloudflareAccountsSetup", "createCloudflareAccount"]) {
    for (const [field, value] of [
      ["apiToken", ["synthetic-auth-audit-cloudflare-token"]],
      ["authType", ["api_token"]],
      ["cfEmail", ["operator@example.invalid"]],
      ["cfApiKey", {}],
      ["cloudflareName", { toString: null }],
    ]) {
      await t.test(`${method}: ${field}`, (t) => {
        const store = createStore(t);
        const service = new PanelAuthService({ store });
        assert.equal(service.createPanelUserSetup(adminInput()).statusCode, 201);
        const account = field === "cfEmail" || field === "cfApiKey"
          ? { cfEmail: "operator@example.invalid", cfApiKey: "synthetic-auth-audit-global-key" }
          : { apiToken: "synthetic-auth-audit-cloudflare-token", authType: "api_token" };
        account[field] = value;
        const result = method === "createCloudflareAccountsSetup"
          ? service[method]({ accounts: [
            { apiToken: "synthetic-first-audit-token", authType: "api_token" }, account,
          ] })
          : service[method](account);

        assert.equal(result.statusCode, 400);
        assert.deepEqual(store.listCloudflareAccounts(), []);
        assert.equal(store.hasPanelUser(), true);
      });
    }
  }
});

test("setup and account storage failures return fixed messages and keep details in server logs", (t) => {
  for (const method of ["createPanelUserSetup", "createSetup", "createCloudflareAccountsSetup", "createCloudflareAccount"]) {
    const store = createStore(t);
    const logs = [];
    const service = new PanelAuthService({ store, logger: { error(...args) { logs.push(args); } } });
    const input = adminInput();
    if (method.startsWith("createCloudflare")) assert.equal(service.createPanelUserSetup(input).statusCode, 201);
    const error = new Error("SQLITE_ERROR: synthetic-private/panel.sqlite");
    store.runSetupTransaction = () => { throw error; };
    const result = service[method](method === "createCloudflareAccountsSetup" ? { accounts: [input] } : input);
    assert.equal(result.statusCode, 500);
    assert.equal(result.error, method.startsWith("createCloudflare")
      ? "Cloudflare 账号保存失败，请稍后重试。" : "初始化失败，请稍后重试。");
    assert.equal(logs.length, 1);
    assert.equal(logs[0].at(-1), error);
  }
});

test("HTTP setup rejects object passwords before persisting an administrator", async (t) => {
  for (const route of ["/api/setup/admin", "/api/setup/complete"]) {
    await t.test(route, async (t) => {
      const panel = await startPanel(t);
      const result = await panel.post(route, { ...adminInput(), password: {}, setupToken });
      assert.equal(result.status, 400);
      assert.equal(panel.container.sqliteStore.hasPanelUser(), false);
      assert.equal(panel.container.sqliteStore.hasCloudflareAccounts(), false);
      assert.equal(panel.container.credentialSessionService.sessions.size, 0);
    });
  }
});

test("HTTP login rejects structured field aliases without consuming TOTP or issuing sessions", async (t) => {
  const panel = await startPanel(t);
  const input = adminInput();
  const setup = panel.container.panelAuthService.createSetup(input);
  assert.equal(setup.statusCode, 201);
  const store = panel.container.sqliteStore;
  const lastCounter = store.getPanelUser().lastTotpCounter;
  const loginNow = (lastCounter + 1) * 30_000;
  panel.container.panelAuthService.now = () => loginNow;
  const login = {
    user: "operator", password, auth: makeTotp(input.totpSecret, loginNow),
    cloudflareAccountId: setup.cloudflareAccount.id,
  };

  for (const [field, source] of [
    ["user", "user"], ["username", "user"], ["password", "password"],
    ["auth", "auth"], ["authCode", "auth"], ["totp", "auth"],
    ["cloudflareAccountId", "cloudflareAccountId"],
  ]) {
    for (const kind of ["array", "shadowed conversion"]) {
      await t.test(`${field}: ${kind}`, async () => {
        const body = { ...login };
        delete body[source];
        body[field] = kind === "array" ? [login[source]] : { toString: null };
        const result = await panel.post("/api/session/connect", body);
        assert.equal(result.status, 400);
        assert.equal(store.getPanelUser().lastTotpCounter, lastCounter);
        assert.equal(panel.container.credentialSessionService.sessions.size, 0);
      });
    }
  }

  const valid = await panel.post("/api/session/connect", login);
  assert.equal(valid.status, 200);
  assert.equal(valid.body.authenticated, true);
  assert.equal(panel.container.credentialSessionService.sessions.size, 1);
});

async function loginSelectionFixture(t) {
  const panel = await startPanel(t);
  const input = adminInput();
  const setup = panel.container.panelAuthService.createSetup(input);
  assert.equal(setup.statusCode, 201);
  const store = panel.container.sqliteStore;
  const deletedAccount = store.createCloudflareAccount({
    apiToken: "synthetic-auth-audit-deleted-token", authType: "api_token",
  });
  store.database.prepare("DELETE FROM cloudflare_accounts WHERE id = ?").run(deletedAccount.id);
  const lastCounter = store.getPanelUser().lastTotpCounter;
  const loginNow = (lastCounter + 1) * 30_000;
  panel.container.panelAuthService.now = () => loginNow;
  return {
    ...panel,
    store,
    lastCounter,
    deletedAccountId: deletedAccount.id,
    login: {
      user: "operator", password, auth: makeTotp(input.totpSecret, loginNow),
      cloudflareAccountId: setup.cloudflareAccount.id,
    },
  };
}

test("a deleted login selection preserves TOTP and the existing session for a corrected retry", async (t) => {
  const panel = await loginSelectionFixture(t);
  const sessions = panel.container.credentialSessionService;
  const existing = sessions.create({
    activeCloudflareAccountId: panel.login.cloudflareAccountId, authenticated: true,
  });
  const before = structuredClone(existing);
  const headers = { Cookie: `cf_panel_session=${existing.id}` };
  const invalid = await panel.post("/api/session/connect", {
    ...panel.login, cloudflareAccountId: panel.deletedAccountId,
  }, headers);

  assert.equal(invalid.status, 404);
  assert.equal(invalid.headers.has("set-cookie"), false);
  assert.equal(panel.store.getPanelUser().lastTotpCounter, panel.lastCounter);
  assert.deepEqual([...sessions.sessions.values()], [before]);

  const corrected = await panel.post("/api/session/connect", panel.login, headers);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.activeCloudflareAccount.id, panel.login.cloudflareAccountId);
  assert.ok(corrected.headers.has("set-cookie"));
  assert.ok(panel.store.getPanelUser().lastTotpCounter > panel.lastCounter);

  const consumedCounter = panel.store.getPanelUser().lastTotpCounter;
  const replay = await panel.post("/api/session/connect", panel.login);
  assert.equal(replay.status, 401);
  assert.equal(panel.store.getPanelUser().lastTotpCounter, consumedCounter);
  assert.equal(sessions.sessions.size, 2);
});

test("invalid credentials and replayed TOTP do not reveal whether a selected account exists", async (t) => {
  const panel = await loginSelectionFixture(t);
  const sessions = panel.container.credentialSessionService;
  const storedSecret = panel.store.getPanelUser().totpSecret;
  const loginNow = panel.container.panelAuthService.now();
  const validCodes = [-30_000, 0, 30_000].map((offset) => makeTotp(storedSecret, loginNow + offset));
  const wrongCode = ["000000", "000001", "000002", "000003"].find((code) => !validCodes.includes(code));

  for (const overrides of [{ password: "incorrect-password" }, { auth: wrongCode }]) {
    const results = [];
    for (const cloudflareAccountId of [panel.login.cloudflareAccountId, panel.deletedAccountId]) {
      const result = await panel.post("/api/session/connect", { ...panel.login, ...overrides, cloudflareAccountId });
      assert.equal(result.status, 401);
      assert.equal(result.headers.has("set-cookie"), false);
      results.push(result.body);
    }
    assert.deepEqual(results[0], results[1]);
    assert.equal(panel.store.getPanelUser().lastTotpCounter, panel.lastCounter);
    assert.equal(sessions.sessions.size, 0);
  }

  assert.equal((await panel.post("/api/session/connect", panel.login)).status, 200);
  const consumedCounter = panel.store.getPanelUser().lastTotpCounter;
  for (const cloudflareAccountId of [panel.login.cloudflareAccountId, panel.deletedAccountId]) {
    const replay = await panel.post("/api/session/connect", { ...panel.login, cloudflareAccountId });
    assert.equal(replay.status, 401);
    assert.equal(replay.headers.has("set-cookie"), false);
    assert.equal(panel.store.getPanelUser().lastTotpCounter, consumedCounter);
    assert.equal(sessions.sessions.size, 1);
  }
});

test("server CLI starts from an absolute checkout path containing spaces, # and %", async (t) => {
  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  const fixtureRoot = await mkdtemp(join(tmpdir(), "auth-audit-cli-"));
  const checkout = join(fixtureRoot, "checkout space # percent%");
  await cp(join(projectRoot, "src"), join(checkout, "src"), { recursive: true });
  await writeFile(join(checkout, "package.json"), JSON.stringify({ type: "module" }));
  const child = spawn(process.execPath, [join(checkout, "src", "server.js")], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PANEL_SECRET_KEY: keyMaterial,
      PANEL_SECRET_KEY_FILE: "",
      PORT: String(await allocateFetchSafePort()),
      PUBLIC_ORIGIN: "",
      SETUP_TOKEN: setupToken,
      SQLITE_PATH: ":memory:",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { errors += chunk; });

  t.after(async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
    await closed;
    await removeTempDir(fixtureRoot);
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`CLI did not start: ${output}${errors}`)), 5000);
    const finish = (error) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    child.once("error", finish);
    child.once("exit", (code) => finish(new Error(`CLI exited before listening (${code}): ${output}${errors}`)));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (/listening on http:\/\/127\.0\.0\.1:\d+/.test(output)) finish();
    });
  });

  const origin = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  const response = await fetch(`${origin}/api/setup/status`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).setupRequired, true);
});
