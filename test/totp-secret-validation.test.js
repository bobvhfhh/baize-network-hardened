import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PanelAuthService, generateTotpSecret } from "../src/services/panel-auth-service.js";
import { SqliteStore } from "../src/services/sqlite-store.js";
import { makeTotp } from "./helpers/panel-test-environment.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

const password = "synthetic-valid-password";
const sixteenByteSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY";
const twentyByteSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const setupPaths = ["createPanelUserSetup", "createSetup"];

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "panel-totp-validation-"));
  const store = new SqliteStore({
    databasePath: join(dir, "panel.sqlite"),
    secretKey: "synthetic-totp-validation-encryption-key",
  });

  t.after(async () => {
    store.close();
    await removeTempDir(dir);
  });

  return { store, service: new PanelAuthService({ store }) };
}

function setup(service, method, secret, code = makeTotp(secret)) {
  return service[method]({
    username: "operator",
    password,
    totpSecret: secret,
    totpCode: code,
    authType: "api_token",
    apiToken: "synthetic-valid-cloudflare-token",
  });
}

for (const method of setupPaths) {
  test(`${method} rejects weak or malformed TOTP keys before persisting an administrator or account`, async (t) => {
    for (const [label, secret, code] of [
      ["zero decoded bytes", "A"],
      ["one decoded byte", "AA"],
      ["five decoded bytes", "AAAAAAAA"],
      ["fifteen decoded bytes", "GEZDGNBVGY3TQOJQGEZDGNBV"],
      ["incomplete Base32 byte", `${sixteenByteSecret}A`],
      ["nonzero trailing bits", "GEZDGNBVGY3TQOJQGEZDGNBVGZ"],
      ["padding inside the key", `${sixteenByteSecret.slice(0, 8)}=${sixteenByteSecret.slice(8)}`],
      ["incorrect padding length", `${sixteenByteSecret}=`],
      ["padding on an integral block", `${twentyByteSecret}========`],
      ["invalid alphabet", "0189!NOT-A-BASE32-SECRET", "123456"],
      ["missing confirmation", sixteenByteSecret, "invalid"],
    ]) {
      await t.test(label, async (t) => {
        const { store, service } = await fixture(t);
        const result = setup(service, method, secret, code);

        assert.equal(result.statusCode, 400);
        assert.match(result.error, /2FA/);
        assert.equal(store.hasPanelUser(), false);
        assert.equal(store.hasCloudflareAccounts(), false);
        assert.deepEqual(store.listCloudflareAccounts(), []);
      });
    }
  });

  test(`${method} accepts supported Base32 formats at or above 128 bits`, async (t) => {
    for (const [label, secret, expected] of [
      ["minimum 16-byte key", sixteenByteSecret, sixteenByteSecret],
      ["correctly padded key", `${sixteenByteSecret}======`, sixteenByteSecret],
      ["formatted lowercase key", "gezd gnbv-gy3t qojq-gezd gnbv-gy", sixteenByteSecret],
      ["20-byte key", twentyByteSecret, twentyByteSecret],
      ["generated key", generateTotpSecret()],
    ]) {
      await t.test(label, async (t) => {
        const { store, service } = await fixture(t);
        const result = setup(service, method, secret);

        assert.equal(result.statusCode, 201);
        assert.equal(store.hasPanelUser(), true);
        assert.equal(store.hasCloudflareAccounts(), method === "createSetup");
        assert.equal(
          store.getPanelUser().totpSecret,
          expected || secret.replace(/\s/g, "")
        );
        assert.match(
          store.database.prepare("SELECT totp_secret FROM panel_user WHERE id = 1").get().totp_secret,
          /^enc:v1:/
        );
      });
    }
  });
}

test("existing administrators retain login compatibility with their stored TOTP keys", async (t) => {
  const { store } = await fixture(t);
  const loginNow = Date.now();
  const salt = "synthetic-legacy-password-salt";
  const secret = "A";
  store.createPanelUser({
    username: "operator",
    passwordHash: scryptSync(password, salt, 64).toString("base64url"),
    passwordSalt: salt,
    totpSecret: secret,
    lastTotpCounter: Math.floor(loginNow / 30_000) - 1,
  });
  const service = new PanelAuthService({ now: () => loginNow, store });
  const login = { user: "operator", password, auth: makeTotp(secret, loginNow) };

  assert.equal(service.verify(login), true);
  assert.equal(service.verify(login), false);
});
