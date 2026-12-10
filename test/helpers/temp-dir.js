import { rm } from "node:fs/promises";
import { rmSync } from "node:fs";

const tempDirRemovalOptions = {
  force: true,
  maxRetries: 10,
  recursive: true,
  retryDelay: 100,
};

export function removeTempDir(path) {
  return rm(path, tempDirRemovalOptions);
}

export function removeTempDirSync(path) {
  rmSync(path, tempDirRemovalOptions);
}
