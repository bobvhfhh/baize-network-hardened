import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { SslSettingsService } from "../src/services/cloudflare/ssl-settings-service.js";
import { ZoneSettingsMutationQueue } from "../src/services/cloudflare/zone-settings-mutation-queue.js";

const zoneA = "a".repeat(32);
const zoneB = "b".repeat(32);
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function createFixture() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writes = [];
  const values = new Map([
    ["security_level", "medium"],
    ["ssl", "strict"],
    ["always_use_https", "off"],
    ["automatic_https_rewrites", "off"],
    ["tls_1_3", "off"],
    ["min_tls_version", "1.2"],
    ["opportunistic_encryption", "off"],
    ["cache_level", "aggressive"],
    ["browser_cache_ttl", 14400],
    ["development_mode", "off"],
    ["always_online", "off"],
    ["websockets", "off"],
    ["http3", "off"],
  ]);
  let blockFirstPatch = true;

  const response = (result) => Response.json({
    success: true,
    result,
    result_info: { total_pages: 1 },
  });

  const cloudflareClient = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/",
    endpointMode: "custom-https",
    authType: "api_token",
    apiToken: "synthetic-cross-service-setting-token",
    async fetchImpl(url, options) {
      const segments = new URL(url).pathname.split("/").filter(Boolean);
      const zoneIndex = segments.indexOf("zones");
      const zoneId = segments[zoneIndex + 1];
      const endpoint = segments.slice(zoneIndex + 2).join("/");

      if (options.method === "GET") {
        if (!endpoint) return response({ id: zoneId, name: "example.com" });
        if (["dns_records", "firewall/rules", "pagerules"].includes(endpoint)) return response([]);
        const id = segments.at(-1);
        return response({ id, value: values.get(id) ?? "off", editable: true });
      }

      assert.equal(options.method, "PATCH");
      const id = segments.at(-1);
      const { value } = JSON.parse(options.body);
      writes.push({ zoneId, id, value });

      if (blockFirstPatch) {
        blockFirstPatch = false;
        entered.resolve();
        await release.promise;
      }

      values.set(id, value);
      return response({ id, value });
    },
  });

  const zoneSettingsMutationQueue = new ZoneSettingsMutationQueue();
  const automationService = new AutomationService({ cloudflareClient, zoneSettingsMutationQueue });
  automationService.getState = async (zoneId) => ({
    zone: { id: zoneId, name: "example.com" },
    settings: {
      securityLevel: { value: values.get("security_level") },
      ssl: { value: values.get("ssl") },
      cacheLevel: { value: values.get("cache_level") },
    },
    warnings: [],
  });

  return {
    automationService,
    cacheSettingsService: new CacheSettingsService({ cloudflareClient, zoneSettingsMutationQueue }),
    sslSettingsService: new SslSettingsService({ cloudflareClient, zoneSettingsMutationQueue }),
    entered: entered.promise,
    release: release.resolve,
    writes,
    values,
  };
}

test("automation settings and cache settings share a Zone write queue", async () => {
  const api = createFixture();
  const first = api.automationService.updateSettings(zoneA, { cacheLevel: "basic" });
  await api.entered;

  const later = api.cacheSettingsService.updateSettings(zoneA, { cacheLevel: "simplified" });
  await nextTurn();

  try {
    assert.equal(api.writes.length, 1, "the later cache write waits for the automation write");
  } finally {
    api.release();
  }
  const [firstResult, laterResult] = await Promise.all([first, later]);

  assert.equal(firstResult.settings.cacheLevel.value, "basic");
  assert.equal(laterResult.settings.cacheLevel.value, "simplified");
  assert.equal(api.values.get("cache_level"), "simplified");
  assert.deepEqual(api.writes.map(({ id, value }) => [id, value]), [
    ["cache_level", "basic"],
    ["cache_level", "simplified"],
  ]);
});

test("automation preset and SSL settings share a Zone write queue", async () => {
  const api = createFixture();
  const first = api.automationService.applyPreset(zoneA, { preset: "security" });
  await api.entered;

  const later = api.sslSettingsService.updateSettings(zoneA, { ssl: "full" });
  await nextTurn();

  try {
    assert.equal(api.writes.length, 1, "the later SSL write waits for the preset");
  } finally {
    api.release();
  }
  const [presetResult, laterResult] = await Promise.all([first, later]);

  assert.equal(presetResult.settings.ssl.value, "strict");
  assert.equal(laterResult.settings.ssl.value, "full");
  assert.equal(api.values.get("ssl"), "full");
  assert.deepEqual(api.writes.filter(({ id }) => id === "ssl").map(({ value }) => value), ["strict", "full"]);
});

test("settings writes for different Zones remain concurrent", async () => {
  const api = createFixture();
  const first = api.automationService.updateSettings(zoneA, { cacheLevel: "basic" });
  await api.entered;

  const parallel = api.cacheSettingsService.updateSettings(zoneB, { cacheLevel: "simplified" });
  await nextTurn();

  try {
    assert.equal(api.writes.length, 2, "a different Zone does not wait for the blocked Zone");
  } finally {
    api.release();
  }
  await Promise.all([first, parallel]);
  assert.deepEqual(api.writes.slice(0, 2).map(({ zoneId, id }) => [zoneId, id]), [
    [zoneA, "cache_level"],
    [zoneB, "cache_level"],
  ]);
});
