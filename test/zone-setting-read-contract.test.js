import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { SslSettingsService } from "../src/services/cloudflare/ssl-settings-service.js";

const zoneId = "a".repeat(32);
const services = [
  ["cache", CacheSettingsService, "getSettings", "cache_level", "cacheLevel", "aggressive"],
  ["SSL", SslSettingsService, "getSettings", "ssl", "ssl", "strict"],
  ["automation", AutomationService, "readSettings", "minify", "minify", { html: true, css: true, js: true }],
];

function fixture(Service, malformedResult, malformedId = "") {
  const values = {
    cache_level: "aggressive", browser_cache_ttl: 14400, development_mode: "on", always_online: "off",
    ssl: "strict", always_use_https: "on", min_tls_version: "1.2", security_level: "medium",
    challenge_ttl: 1800, minify: { html: "on", css: "on", js: "off" },
  };
  return new Service({ cloudflareClient: new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: "synthetic-setting-read-contract-token",
    authType: "api_token",
    async fetchImpl(url) {
      const id = new URL(url).pathname.split("/").at(-1);
      return Response.json({ success: true, result: !malformedId || id === malformedId
        ? malformedResult : { id, value: values[id] ?? "off", editable: true } });
    },
  }) });
}

for (const [label, Service, method, id, key, fallback] of services) {
  test(`${label} malformed setting reads become read-only fallbacks with a warning`, async () => {
    for (const result of [undefined, null, {}, [], "invalid", { id }, { id, value: null }]) {
      const payload = await fixture(Service, result, id)[method](zoneId);
      assert.equal(payload.settings[key].editable, false, JSON.stringify(result));
      assert.deepEqual(payload.settings[key].value, fallback);
      assert.equal(payload.warnings.length, 1);
      assert.match(payload.warnings[0], /格式异常/);
      const healthyKey = label === "cache" ? "developmentMode" : "alwaysUseHttps";
      assert.equal(payload.settings[healthyKey].editable, true);
      assert.equal(payload.settings[healthyKey].value, true);
    }
  });

  test(`${label} reports an upstream error when every setting response is malformed`, async () => {
    await assert.rejects(fixture(Service, null)[method](zoneId), (error) => error.statusCode === 502);
  });
}
