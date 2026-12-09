import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";

import { createConfig } from "../src/config/env.js";
import { CredentialSessionService } from "../src/services/credential-session-service.js";
import { PanelAuthService, generateTotpSecret } from "../src/services/panel-auth-service.js";
import { PersistentSecretService } from "../src/services/persistent-secret-service.js";
import { SetupGuardService } from "../src/services/setup-guard-service.js";
import { SqliteStore } from "../src/services/sqlite-store.js";
import { makeTotp } from "./helpers/panel-test-environment.js";

async function withStore(callback) {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-auth-"));
  const store = new SqliteStore({ databasePath: join(dir, "panel.sqlite") });

  try {
    return await callback(store);
  } finally {
    store.close();
    await rm(dir, { force: true, recursive: true });
  }
}

test("createConfig keeps sensitive account material out of environment parsing", () => {
  const config = createConfig({
    AUTH: "JBSWY3DPEHPK3PXP",
    CF_API1: "first-key",
    DATA_DIR: "/var/lib/network",
    EMAIL1: "first@example.com",
    PASSWORD: "panel-password",
    PORT: "3100",
    USER: "panel-user",
  });

  assert.equal(config.server.port, 3100);
  assert.equal(config.database.path, join("/var/lib/network", "panel.sqlite"));
  assert.equal(config.database.secretPath, join("/var/lib/network", "secret.key"));
  assert.equal(config.security.setupTokenPath, join("/var/lib/network", "setup-token.txt"));
  assert.equal(Object.hasOwn(config, "auth"), false);
  assert.equal(Object.hasOwn(config.cloudflare, "accounts"), false);
  assert.equal(Object.hasOwn(config.cloudflare, "email"), false);
  assert.equal(Object.hasOwn(config.cloudflare, "globalApiKey"), false);
});

test("createConfig exposes explicit production hardening switches", () => {
  const config = createConfig({
    DATA_DIR: "/var/lib/network",
    ENABLE_D1_SQL_CONSOLE: "true",
    ENABLE_D1_SQL_MUTATIONS: "true",
    PANEL_SECRET_KEY: "x".repeat(32),
    PANEL_SECRET_KEY_FILE: "/run/secrets/cf-panel-key",
    PUBLIC_ORIGIN: "https://panel.example.com",
    SECURE_COOKIES: "true",
    TRUST_PROXY_HEADERS: "true",
  });

  assert.equal(config.database.secretKey, "x".repeat(32));
  assert.equal(config.database.secretKeyFile, "/run/secrets/cf-panel-key");
  assert.equal(config.features.d1SqlConsoleAllowMutations, true);
  assert.equal(config.features.d1SqlConsoleEnabled, true);
  assert.equal(config.server.publicOrigin, "https://panel.example.com");
  assert.equal(config.server.secureCookies, true);
  assert.equal(config.server.trustProxyHeaders, true);
});

test("createConfig does not force Secure cookies for Docker HTTP access", () => {
  assert.equal(
    createConfig({
      NODE_ENV: "production",
      SECURE_COOKIES: "false",
    }).server.secureCookies,
    false
  );
  assert.equal(
    createConfig({
      NODE_ENV: "production",
      SECURE_COOKIES: "true",
    }).server.secureCookies,
    true
  );
});

test("CredentialSessionService only marks cookies Secure for HTTPS-capable access", () => {
  const request = { headers: { host: "127.0.0.1:3000" }, socket: {} };
  const httpService = new CredentialSessionService();
  const httpSession = httpService.create({ authenticated: true });

  assert.doesNotMatch(httpService.createCookie(request, httpSession), /;\s*Secure\b/i);

  const publicOriginService = new CredentialSessionService({
    publicOrigin: "https://panel.example.com",
  });
  const publicOriginSession = publicOriginService.create({ authenticated: true });

  assert.match(publicOriginService.createCookie(request, publicOriginSession), /;\s*Secure\b/i);

  const forwardedService = new CredentialSessionService({ trustProxyHeaders: true });
  const forwardedSession = forwardedService.create({ authenticated: true });

  assert.match(
    forwardedService.createCookie(
      { headers: { "x-forwarded-proto": "https" }, socket: {} },
      forwardedSession
    ),
    /;\s*Secure\b/i
  );

  const forcedService = new CredentialSessionService({ secureCookies: true });
  const forcedSession = forcedService.create({ authenticated: true });

  assert.match(forcedService.createCookie(request, forcedSession), /;\s*Secure\b/i);
});

test("PersistentSecretService can read encryption material outside DATA_DIR", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-secret-"));
  const externalSecretPath = join(dir, "panel-secret.key");
  const fallbackSecretPath = join(dir, "data", "secret.key");
  const externalSecret = "s".repeat(40);

  try {
    await writeFile(externalSecretPath, `${externalSecret}\n`, { mode: 0o600 });
    const service = new PersistentSecretService({
      externalSecretPath,
      secretPath: fallbackSecretPath,
    });

    assert.equal(service.readOrCreate(), externalSecret);
    await assert.rejects(readFile(fallbackSecretPath, "utf8"), /ENOENT/);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("SetupGuardService persists generated setup token and removes it after setup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-setup-guard-"));
  const tokenPath = join(dir, "setup-token.txt");
  const service = new SetupGuardService({ tokenPath });

  try {
    assert.equal(service.persistForInitialSetup(), true);
    assert.equal((await readFile(tokenPath, "utf8")).trim(), service.token);
    if (process.platform !== "win32") {
      assert.equal((await stat(tokenPath)).mode & 0o777, 0o600);
    }
    assert.equal(service.cleanupInitialSetupToken(), true);
    await assert.rejects(readFile(tokenPath, "utf8"), /ENOENT/);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("SetupGuardService restricts existing token files before replacing their contents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-setup-permissions-"));
  const tokenPath = join(dir, "setup-token.txt");
  const service = new SetupGuardService({ tokenPath });

  try {
    await writeFile(tokenPath, "previous-setup-token\n");
    await chmod(tokenPath, 0o644);
    if (process.platform !== "win32") {
      assert.equal((await stat(tokenPath)).mode & 0o777, 0o644);
    }

    assert.equal(service.persistForInitialSetup(), true);
    if (process.platform !== "win32") {
      assert.equal((await stat(tokenPath)).mode & 0o777, 0o600);
    }
    assert.equal((await readFile(tokenPath, "utf8")).trim(), service.token);

    const configured = new SetupGuardService({ token: "configured-setup-token", tokenPath });
    assert.equal(configured.persistForInitialSetup(), false);
    assert.equal((await readFile(tokenPath, "utf8")).trim(), service.token);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("PanelAuthService consumes each TOTP counter only once and stores it in SQLite", async () => {
  await withStore((store) => {
    const loginNow = Date.now();
    const secret = generateTotpSecret();
    const service = new PanelAuthService({ now: () => loginNow, store });
    const result = service.createSetup({
      cfApiKey: "global-key-for-sqlite-storage",
      cfEmail: "first@example.com",
      cloudflareName: "主账号",
      password: "panel-password",
      totpCode: makeTotp(secret, loginNow),
      totpSecret: secret,
      username: "operator",
    });

    assert.equal(result.statusCode, 201);
    const rawPanelUser = store.database.prepare("SELECT totp_secret FROM panel_user WHERE id = 1").get();
    const rawAccount = store.database.prepare("SELECT global_api_key FROM cloudflare_accounts LIMIT 1").get();

    assert.match(rawPanelUser.totp_secret, /^enc:v1:/);
    assert.match(rawAccount.global_api_key, /^enc:v1:/);
    assert.notEqual(rawPanelUser.totp_secret, secret.replace(/\s+/g, ""));
    assert.notEqual(rawAccount.global_api_key, "global-key-for-sqlite-storage");
    assert.equal(service.isConfigured(), true);
    assert.equal(store.hasCloudflareAccounts(), true);
    assert.equal(store.getCloudflareAccount().email, "first@example.com");
    assert.equal(store.getCloudflareAccount().globalApiKey, "global-key-for-sqlite-storage");
    assert.equal(
      service.verify({
        auth: makeTotp(secret),
        password: "panel-password",
        user: "operator",
      }),
      false
    );
    const nextTotpNow = loginNow + 30_000;
    const nextTotpCode = makeTotp(secret, nextTotpNow);
    assert.equal(service.verify({ auth: nextTotpCode, password: "wrong-password", user: "operator" }), false);
    assert.equal(
      service.verify({
        auth: nextTotpCode,
        password: "panel-password",
        user: "operator",
      }),
      true
    );
    assert.equal(
      store.database.prepare("SELECT last_totp_counter FROM panel_user WHERE id = 1").get().last_totp_counter,
      Math.floor(nextTotpNow / 30_000)
    );
    assert.equal(service.verify({ auth: nextTotpCode, password: "panel-password", user: "operator" }), false);
  });
});

test("SQLite adds a nullable TOTP replay counter when opening an existing administrator database", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-totp-migration-"));
  const databasePath = join(dir, "panel.sqlite");
  let store;
  const secret = generateTotpSecret();
  const setupNow = Date.now();

  try {
    store = new SqliteStore({ databasePath });
    const setupService = new PanelAuthService({ store });
    const setup = setupService.createSetup({
      cfApiKey: "legacy-global-key",
      cfEmail: "legacy@example.com",
      cloudflareName: "Legacy account",
      password: "legacy-password",
      totpCode: makeTotp(secret, setupNow),
      totpSecret: secret,
      username: "operator",
    });

    assert.equal(setup.statusCode, 201);
    store.close();

    const legacy = new DatabaseSync(databasePath);
    legacy.exec(`
      ALTER TABLE panel_user DROP COLUMN last_totp_counter;
      ALTER TABLE cloudflare_accounts DROP COLUMN auth_type;
    `);
    legacy.close();

    store = new SqliteStore({ databasePath });
    const row = store.database.prepare("SELECT * FROM panel_user WHERE id = 1").get();

    assert.equal(row.username, "operator");
    assert.equal(row.password_hash, setup.user.passwordHash);
    assert.equal(Number.isSafeInteger(row.last_totp_counter), true);
    assert.deepEqual(store.listCloudflareAccounts().map(({ authType, email, globalApiKey }) => ({
      authType,
      email,
      globalApiKey,
    })), [{
      authType: "global_api_key",
      email: "legacy@example.com",
      globalApiKey: "legacy-global-key",
    }]);
    const consumedAtUpgrade = row.last_totp_counter - 1;
    const upgradedService = new PanelAuthService({
      now: () => consumedAtUpgrade * 30_000,
      store,
    });
    assert.equal(upgradedService.verify({
      auth: makeTotp(secret, consumedAtUpgrade * 30_000),
      password: "legacy-password",
      user: "operator",
    }), false);

    const firstAllowedCounter = row.last_totp_counter + 1;
    assert.equal(
      new PanelAuthService({ now: () => firstAllowedCounter * 30_000, store }).verify({
        auth: makeTotp(secret, firstAllowedCounter * 30_000),
        password: "legacy-password",
        user: "operator",
      }),
      true
    );
  } finally {
    store?.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("PanelAuthService ignores empty preset Cloudflare account rows during setup", async () => {
  await withStore((store) => {
    const secret = generateTotpSecret();
    const service = new PanelAuthService({ store });
    const userResult = service.createPanelUserSetup({
      password: "panel-password",
      totpCode: makeTotp(secret),
      totpSecret: secret,
      username: "operator",
    });
    const accountResult = service.createCloudflareAccountsSetup({
      accounts: [
        {
          cfApiKey: "global-key-for-sqlite-storage",
          cfEmail: "first@example.com",
          cloudflareName: "主账号",
        },
        {
          cfApiKey: "",
          cfEmail: "",
          cloudflareName: "备用账号",
        },
      ],
    });

    assert.equal(userResult.statusCode, 201);
    assert.equal(accountResult.statusCode, 201);
    assert.equal(accountResult.accounts.length, 1);
    assert.equal(store.listCloudflareAccounts().length, 1);
    assert.equal(store.getCloudflareAccount().email, "first@example.com");
  });
});

test("PanelAuthService rejects malformed account entries before inserting any setup accounts", async () => {
  await withStore((store) => {
    const secret = generateTotpSecret();
    const service = new PanelAuthService({ store });
    const userResult = service.createPanelUserSetup({
      password: "panel-password",
      totpCode: makeTotp(secret),
      totpSecret: secret,
      username: "operator",
    });
    const account = { apiToken: "synthetic-setup-api-token", authType: "api_token" };
    assert.equal(userResult.statusCode, 201);

    for (const malformedEntry of [null, [], "invalid", 1, true]) {
      const result = service.createCloudflareAccountsSetup({ accounts: [account, malformedEntry] });
      assert.equal(result.statusCode, 400);
      assert.equal(store.hasCloudflareAccounts(), false);
      assert.deepEqual(store.listCloudflareAccounts(), []);
      assert.equal(store.hasPanelUser(), true);
    }

    const result = service.createCloudflareAccountsSetup({
      accounts: [account, {}, { apiToken: " ", cfApiKey: " ", cfEmail: " " }],
    });
    assert.equal(result.statusCode, 201);
    assert.equal(result.accounts.length, 1);
    assert.equal(store.listCloudflareAccounts().length, 1);
    assert.equal(store.getCloudflareAccount().apiToken, account.apiToken);
    assert.equal(service.getSetupState().setupRequired, false);
  });
});

test("PanelAuthService rejects setup without mandatory 2FA confirmation", async () => {
  await withStore((store) => {
    const service = new PanelAuthService({ store });
    const result = service.createSetup({
      cfApiKey: "global-key-for-sqlite-storage",
      cfEmail: "first@example.com",
      password: "panel-password",
      totpCode: "123456",
      totpSecret: "JBSWY3DPEHPK3PXP",
      username: "operator",
    });

    assert.equal(result.statusCode, 400);
    assert.match(result.error, /2FA/);
    assert.equal(store.hasPanelUser(), false);
    assert.equal(store.hasCloudflareAccounts(), false);
  });
});
