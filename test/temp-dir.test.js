import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { removeTempDir } from "./helpers/temp-dir.js";

test("removeTempDir removes nested temporary test data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "liangyi-temp-dir-"));
  await writeFile(join(directory, "nested.txt"), "temporary");

  await removeTempDir(directory);

  await assert.rejects(readFile(join(directory, "nested.txt")), { code: "ENOENT" });
});
