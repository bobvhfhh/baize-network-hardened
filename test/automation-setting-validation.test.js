import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { AutomationController } from "../src/controllers/automation-controller.js";
import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";

const zoneId = "a".repeat(32);
const toggles = [
  ["alwaysUseHttps", "always_use_https"],
  ["automaticHttpsRewrites", "automatic_https_rewrites"],
  ["tls13", "tls_1_3"],
  ["opportunisticEncryption", "opportunistic_encryption"],
  ["browserCheck", "browser_check"],
  ["hotlinkProtection", "hotlink_protection"],
  ["emailObfuscation", "email_obfuscation"],
  ["ipv6", "ipv6"],
  ["brotli", "brotli"],
  ["earlyHints", "early_hints"],
  ["http3", "http3"],
  ["zeroRtt", "0rtt"],
];

function fixture() {
  const requests = [];
  const values = new Map(Object.entries({
    security_level: "medium", ssl: "strict", min_tls_version: "1.2",
    challenge_ttl: 1800, cache_level: "aggressive", browser_cache_ttl: 7200,
    minify: { html: "on", css: "on", js: "on" }, polish: "off", rocket_loader: "off",
  }));
  const client = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: "synthetic-automation-validation-token",
    authType: "api_token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice("/client/v4/".length);
      const id = path.split("/").at(-1);
      const body = options.body ? JSON.parse(options.body) : undefined;
      requests.push({ method: options.method, path, body });
      if (options.method === "PATCH") values.set(id, body.value);
      const result = path === `zones/${zoneId}`
        ? { id: zoneId, name: "alpha.test" }
        : /\/(dns_records|firewall\/rules|pagerules)$/.test(path)
          ? []
          : { id, value: values.get(id) ?? "off", editable: true };
      return Response.json({ success: true, result });
    },
  });
  const controller = new AutomationController({ automationService: new AutomationService({ cloudflareClient: client }) });
  return {
    requests,
    update(body) {
      return controller.updateSettings({
        params: { zoneId },
        request: Readable.from([Buffer.from(JSON.stringify(body))]),
      });
    },
  };
}

for (const [key] of toggles) {
  test(`automation rejects nonboolean ${key} before writing any setting`, async () => {
    const panel = fixture();
    for (const value of ["false", "off", "on", "", 0, 1, null, [], {}]) {
      await assert.rejects(
        panel.update({ securityLevel: "high", [key]: value }),
        (error) => error.statusCode === 400,
        `${key}: ${JSON.stringify(value)}`
      );
    }
    assert.deepEqual(panel.requests, []);
  });
}

test("automation boolean toggles retain explicit off and on writes", async () => {
  const panel = fixture();
  for (const enabled of [false, true]) {
    const result = await panel.update(Object.fromEntries(toggles.map(([key]) => [key, enabled])));
    for (const [key] of toggles) {
      assert.equal(result.body.automation.settings[key].value, enabled);
    }
  }
  assert.deepEqual(panel.requests.filter(({ method }) => method === "PATCH").map(({ path, body }) => [path.split("/").at(-1), body.value]), [
    ...toggles.map(([, id]) => [id, "off"]),
    ...toggles.map(([, id]) => [id, "on"]),
  ]);
});
