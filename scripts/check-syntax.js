import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

async function checkDirectory(directory) {
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      await checkDirectory(path);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      const result = spawnSync(process.execPath, ["--check", path], { stdio: "inherit" });

      if (result.error) {
        throw result.error;
      }

      if (result.status !== 0) {
        process.exit(result.status || 1);
      }
    }
  }
}

for (const directory of ["src", "public", "test", "scripts"]) {
  await checkDirectory(join(projectRoot, directory));
}
