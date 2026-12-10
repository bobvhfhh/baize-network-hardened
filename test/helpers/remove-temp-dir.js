import { rm } from "node:fs/promises";

export function removeTempDir(path) {
  return rm(path, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 50,
  });
}
