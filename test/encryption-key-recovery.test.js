import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { startServer } from "../src/server.js";
import { PersistentSecretService, encryptionKeyRecoveryMessage } from "../src/services/persistent-secret-service.js";
import { SecretBox } from "../src/services/secret-box.js";
import { SqliteStore } from "../src/services/sqlite-store.js";
import { startFetchSafeServer } from "./helpers/fetch-safe-server.js";

const originalKey = "original-database-encryption-key-material";
const incorrectKey = "different-database-encryption-key-material";
const token = "synthetic-account-token";
const globalKey = "synthetic-account-global-key";
const totpSecret = "synthetic-stored-totp-secret";

async function fixture(t, { accounts = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-key-recovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secretPath = join(dir, "secret.key");
  const databasePath = join(dir, "panel.sqlite");
  await writeFile(secretPath, `${originalKey}\n`, { mode: 0o600 });
  const store = new SqliteStore({ databasePath, secretKey: originalKey });
  store.createPanelUser({
    username: "operator", passwordHash: "synthetic-hash", passwordSalt: "synthetic-salt", totpSecret,
  });

  if (accounts) {
    store.createCloudflareAccount({ name: "Token account", authType: "api_token", apiToken: token });
    store.createCloudflareAccount({ name: "Global account", email: "operator@example.com", globalApiKey: globalKey });
  }

  store.close();
  const config = createConfig({ DATA_DIR: dir, HOST: "127.0.0.1", PORT: "0" });
  return { config, databasePath, secretPath };
}

function rejectStartup(config) {
  assert.throws(() => startServer({ config, logger: { log() {} } }), (error) => {
    assert.equal(error.message, encryptionKeyRecoveryMessage);
    assert.doesNotMatch(error.message, /Unsupported state|authenticate data|synthetic-|original-database|different-database/);
    return true;
  });
}

function assertDatabaseReleased(databasePath) {
  const database = new DatabaseSync(databasePath);

  try {
    database.exec("PRAGMA busy_timeout = 50");
    database.exec("PRAGMA journal_mode = DELETE");
    database.exec("BEGIN EXCLUSIVE; ROLLBACK");
  } finally {
    database.close();
  }
}

async function assertRestoredStartup(config, { accounts = true } = {}) {
  const container = createContainer(config);

  try {
    assert.equal(container.sqliteStore.getPanelUser().totpSecret, totpSecret);

    if (accounts) {
      const stored = container.sqliteStore.listCloudflareAccounts();
      assert.equal(stored[0].apiToken, token);
      assert.equal(stored[1].globalApiKey, globalKey);
    }
  } finally {
    container.sqliteStore.close();
  }

  const server = await startFetchSafeServer({ config, logger: { log() {} } });

  try {
    assert.equal((await fetch(`${config.server.publicOrigin}/api/session/status`)).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("new empty databases create a private key and initialize normally", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-new-key-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = createConfig({ DATA_DIR: dir });
  const container = createContainer(config);

  try {
    assert.equal(container.panelAuthService.getSetupState().panelUserRequired, true);
    assert.ok((await readFile(config.database.secretPath, "utf8")).trim().length >= 32);
    if (process.platform !== "win32") {
      assert.equal((await stat(config.database.secretPath)).mode & 0o777, 0o600);
    }
  } finally {
    container.sqliteStore.close();
  }
});

test("missing and short local keys leave existing encrypted data and key files unchanged", async (t) => {
  for (const accounts of [false, true]) {
    for (const missing of [false, true]) {
      const { config, databasePath, secretPath } = await fixture(t, { accounts });
      const before = await readFile(databasePath);

      if (missing) {
        await rm(secretPath);
      } else {
        await writeFile(secretPath, "short-key\n");
      }

      rejectStartup(config);
      assert.deepEqual(await readFile(databasePath), before);

      if (missing) {
        await assert.rejects(readFile(secretPath), { code: "ENOENT" });
      } else {
        assert.equal(await readFile(secretPath, "utf8"), "short-key\n");
      }

      assertDatabaseReleased(databasePath);
      await writeFile(secretPath, `${originalKey}\n`);
      await assertRestoredStartup(config, { accounts });
    }
  }
});

test("wrong local, environment and mounted keys fail before listening and allow recovery", async (t) => {
  for (const source of [
    "local", "environment", "short-environment", "blank-environment",
    "file", "missing-file", "short-file", "blank-file-path",
  ]) {
    const { config, databasePath, secretPath } = await fixture(t);
    const before = await readFile(databasePath);

    if (source === "local") {
      await writeFile(secretPath, `${incorrectKey}\n`);
    } else if (source.includes("environment")) {
      config.database.secretKey = source === "blank-environment"
        ? "   "
        : source === "short-environment" ? "short-key" : incorrectKey;
    } else if (source === "blank-file-path") {
      config.database.secretKeyFile = "   ";
    } else {
      config.database.secretKeyFile = `${secretPath}.external`;

      if (source !== "missing-file") {
        await writeFile(config.database.secretKeyFile, source === "short-file" ? "short-key" : incorrectKey);
      }
    }

    rejectStartup(config);
    assert.deepEqual(await readFile(databasePath), before);
    assertDatabaseReleased(databasePath);
    config.database.secretKey = "";
    config.database.secretKeyFile = "";
    await writeFile(secretPath, `${originalKey}\n`);
    await assertRestoredStartup(config);
  }
});

test("startup validates every encrypted administrator and account field", async (t) => {
  for (const [table, column] of [
    ["panel_user", "totp_secret"],
    ["cloudflare_accounts", "api_token"],
    ["cloudflare_accounts", "global_api_key"],
  ]) {
    const { config, databasePath } = await fixture(t);
    const database = new DatabaseSync(databasePath);
    database.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} IS NOT NULL AND ${column} != ''`)
      .run(new SecretBox({ keyMaterial: incorrectKey }).encrypt("synthetic-mismatched-value"));
    database.close();
    const before = await readFile(databasePath);
    rejectStartup(config);
    assert.deepEqual(await readFile(databasePath), before);
    assertDatabaseReleased(databasePath);
  }
});

test("legacy ciphertext is checked before schema migration and migrates with the original key", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-legacy-key-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const databasePath = join(dir, "panel.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec(`CREATE TABLE cloudflare_accounts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    global_api_key TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  database.prepare("INSERT INTO cloudflare_accounts VALUES (?, ?, ?, ?, ?, ?)").run(
    "legacy-account", "Legacy account", "operator@example.com",
    new SecretBox({ keyMaterial: originalKey }).encrypt(globalKey), "2026-12-06", "2026-12-06"
  );
  database.close();
  const before = await readFile(databasePath);
  assert.throws(() => new SqliteStore({ databasePath, secretKey: incorrectKey }), {
    message: encryptionKeyRecoveryMessage,
  });
  assert.deepEqual(await readFile(databasePath), before);
  assertDatabaseReleased(databasePath);
  const restored = new SqliteStore({ databasePath, secretKey: originalKey });

  try {
    assert.equal(restored.getCloudflareAccount("legacy-account").globalApiKey, globalKey);
    assert.equal(restored.getCloudflareAccount("legacy-account").authType, "global_api_key");
  } finally {
    restored.close();
  }
});

test("exclusive key creation preserves another creator's valid key", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cf-panel-exclusive-key-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secretPath = join(dir, "secret.key");
  await writeFile(secretPath, `${originalKey}\n`, { mode: 0o600 });
  const service = new PersistentSecretService({ secretPath });
  assert.equal(service.createLocalSecret(), originalKey);
  assert.equal(await readFile(secretPath, "utf8"), `${originalKey}\n`);
});
