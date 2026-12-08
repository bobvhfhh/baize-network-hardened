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

function fixture(Service, malformedResult, malformedId = "", rawResult = "") {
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
      if (rawResult && id === malformedId) {
        return new Response(`{"success":true,"result":${rawResult}}`, { headers: { "Content-Type": "application/json" } });
      }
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

const valueContracts = [
  { label: "cache switch", Service: CacheSettingsService, method: "getSettings", id: "development_mode", key: "developmentMode",
    fallback: false, invalid: [{}, [], true, 1, "unexpected"], valid: [["on", true], ["off", false]] },
  { label: "SSL switch", Service: SslSettingsService, method: "getSettings", id: "always_use_https", key: "alwaysUseHttps",
    fallback: false, invalid: [{}, [], true, 1, "unexpected"], valid: [["on", true], ["off", false]] },
  { label: "automation switch", Service: AutomationService, method: "readSettings", id: "always_use_https", key: "alwaysUseHttps",
    fallback: false, invalid: [{}, [], true, 1, "unexpected"], valid: [["on", true], ["off", false]] },
  { label: "SSL TLS 1.3", Service: SslSettingsService, method: "getSettings", id: "tls_1_3", key: "tls13",
    fallback: true, invalid: [{}, "unexpected"], valid: [["on", true], ["off", false], ["zrt", true]] },
  { label: "automation TLS 1.3", Service: AutomationService, method: "readSettings", id: "tls_1_3", key: "tls13",
    fallback: false, invalid: [{}, "unexpected"], valid: [["on", true], ["off", false], ["zrt", true]] },
  { label: "cache number", Service: CacheSettingsService, method: "getSettings", id: "browser_cache_ttl", key: "browserCacheTtl",
    fallback: 14400, invalid: [{}, [], true, "14400"], valid: [[0, 0], [14400, 14400], [1234, 1234]], numeric: true },
  { label: "automation number", Service: AutomationService, method: "readSettings", id: "challenge_ttl", key: "challengeTtl",
    fallback: 1800, invalid: [{}, [], true, "1800"], valid: [[1800, 1800], [1234, 1234]], numeric: true },
  { label: "automation cache number", Service: AutomationService, method: "readSettings", id: "browser_cache_ttl", key: "browserCacheTtl",
    fallback: 7200, invalid: [{}, [], true, "7200"], valid: [[7200, 7200], [1234, 1234]], numeric: true },
  { label: "cache string", Service: CacheSettingsService, method: "getSettings", id: "cache_level", key: "cacheLevel",
    fallback: "aggressive", invalid: [{}, [], true, 1], valid: [["basic", "basic"], ["future-mode", "future-mode"]] },
  { label: "SSL string", Service: SslSettingsService, method: "getSettings", id: "min_tls_version", key: "minTlsVersion",
    fallback: "1.2", invalid: [{}, [], true, 1.2], valid: [["1.3", "1.3"], ["future-version", "future-version"]] },
  { label: "automation string", Service: AutomationService, method: "readSettings", id: "security_level", key: "securityLevel",
    fallback: "medium", invalid: [{}, [], true, 1], valid: [["high", "high"], ["future-level", "future-level"]] },
  { label: "automation minify", Service: AutomationService, method: "readSettings", id: "minify", key: "minify",
    fallback: { html: true, css: true, js: true },
    invalid: [{}, [], true, "on", 1, { html: "on", css: "off" }, { html: true, css: "off", js: "on" },
      { html: "on", css: "invalid", js: "off" }],
    valid: [[{ html: "on", css: "off", js: "on" }, { html: true, css: false, js: true }],
      [{ html: "off", css: "on", js: "off" }, { html: false, css: true, js: false }]] },
];

function assertReadOnlyFallback(payload, contract) {
  assert.equal(payload.settings[contract.key].editable, false);
  assert.deepEqual(payload.settings[contract.key].value, contract.fallback);
  assert.equal(payload.warnings.length, 1);
  assert.match(payload.warnings[0], /格式异常/);
  for (const [key, setting] of Object.entries(payload.settings)) {
    if (key !== contract.key) assert.equal(setting.editable, true, `healthy ${key} remains editable`);
  }
}

for (const contract of valueContracts) {
  const { label, Service, method, id, key } = contract;
  for (const value of contract.invalid) {
    test(`${label} rejects malformed API value ${JSON.stringify(value)} without disabling healthy settings`, async () => {
      const payload = await fixture(Service, { id, value }, id)[method](zoneId);
      assertReadOnlyFallback(payload, contract);
    });
  }

  if (contract.numeric) {
    for (const value of ["1e400", "-1e400"]) {
      test(`${label} rejects non-finite JSON number ${value}`, async () => {
        const payload = await fixture(Service, null, id, `{"id":"${id}","value":${value}}`)[method](zoneId);
        assertReadOnlyFallback(payload, contract);
      });
    }
  }

  test(`${label} preserves valid values and upstream editability`, async () => {
    for (const [value, expected] of contract.valid) {
      for (const editable of [true, false]) {
        const payload = await fixture(Service, { id, value, editable }, id)[method](zoneId);
        assert.deepEqual(payload.settings[key].value, expected);
        assert.equal(payload.settings[key].editable, editable);
        assert.deepEqual(payload.warnings, []);
        if (Service === SslSettingsService) assert.deepEqual(payload.settings[key].apiValue, value);
      }
    }
  });
}
