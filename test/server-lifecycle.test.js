import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createConfig } from "../src/config/env.js";
import { startServer } from "../src/server.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "panel-server-lifecycle-"));
  t.after(() => removeTempDir(directory));
  return createConfig({ DATA_DIR: directory, PORT: "0", SETUP_TOKEN: "lifecycle-test-token" });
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

test("closing the HTTP server releases SQLite before the close callback", async (t) => {
  const config = await fixture(t);
  const server = startServer({ config, logger: { log() {} } });
  await once(server, "listening");
  await new Promise((resolve, reject) => server.close((error) => {
    if (error) return reject(error);
    try {
      assertDatabaseReleased(config.database.path);
      resolve();
    } catch (releaseError) {
      reject(releaseError);
    }
  }));
});

test("an asynchronous listen failure releases SQLite and preserves the server error", async (t) => {
  const occupied = createServer();
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  t.after(() => new Promise((resolve) => occupied.close(resolve)));
  const config = await fixture(t);
  config.server.port = occupied.address().port;
  const server = startServer({ config, logger: { log() {} } });
  const [error] = await once(server, "error");
  assert.equal(error.code, "EADDRINUSE");
  assertDatabaseReleased(config.database.path);
  await new Promise((resolve) => server.close(resolve));
});

test("a synchronous listen failure releases SQLite and preserves the thrown error", async (t) => {
  const config = await fixture(t);
  config.server.port = 65536;
  assert.throws(() => startServer({ config, logger: { log() {} } }), { code: "ERR_SOCKET_BAD_PORT" });
  assertDatabaseReleased(config.database.path);
});
