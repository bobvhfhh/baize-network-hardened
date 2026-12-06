import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

function normalize(value) {
  return String(value || "").trim();
}

export const encryptionKeyRecoveryMessage =
  "加密密钥缺失、无效或与现有数据不匹配，请恢复与该数据库对应的原密钥后重启。";

export class PersistentSecretService {
  constructor({ externalSecret = "", externalSecretPath = "", secretPath }) {
    this.externalSecretProvided = Boolean(externalSecret);
    this.externalSecretPathProvided = Boolean(externalSecretPath);
    this.externalSecret = normalize(externalSecret);
    this.externalSecretPath = normalize(externalSecretPath);
    this.secretPath = secretPath;
  }

  readOrCreate({ allowCreate = true } = {}) {
    if (this.externalSecretProvided) {
      if (this.externalSecret.length < 32) {
        throw new Error(encryptionKeyRecoveryMessage);
      }

      return this.externalSecret;
    }

    if (this.externalSecretPathProvided) {
      const existing = this.readSecretFile(this.externalSecretPath);

      if (existing.length >= 32) {
        return existing;
      }

      throw new Error(encryptionKeyRecoveryMessage);
    }

    const existing = this.readSecretFile(this.secretPath);

    if (existing.length >= 32) {
      return existing;
    }

    if (!allowCreate || existsSync(this.secretPath)) {
      throw new Error(encryptionKeyRecoveryMessage);
    }

    return this.createLocalSecret();
  }

  createLocalSecret() {
    mkdirSync(dirname(this.secretPath), { recursive: true });
    const secret = randomBytes(32).toString("base64url");
    try {
      writeFileSync(this.secretPath, `${secret}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw error;
      }

      const existing = this.readSecretFile(this.secretPath);

      if (existing.length < 32) {
        throw new Error(encryptionKeyRecoveryMessage);
      }

      return existing;
    }

    return secret;
  }

  readSecretFile(path) {
    if (!path || !existsSync(path)) {
      return "";
    }

    try {
      return normalize(readFileSync(path, "utf8"));
    } catch {
      throw new Error(encryptionKeyRecoveryMessage);
    }
  }
}
