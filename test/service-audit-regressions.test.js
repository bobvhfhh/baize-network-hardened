import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { CacheSettingsController } from "../src/controllers/cache-settings-controller.js";
import { SslSettingsController } from "../src/controllers/ssl-settings-controller.js";
import { AnalyticsService } from "../src/services/cloudflare/analytics-service.js";
import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { SslSettingsService } from "../src/services/cloudflare/ssl-settings-service.js";

const zoneId = "a".repeat(32);

function createClient(fetchImpl) {
  return new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: "synthetic-service-audit-token",
    authType: "api_token",
    fetchImpl,
  });
}

test("custom analytics ranges retain daily metrics through the supported 90th day", async () => {
  const dailyGroups = Array.from({ length: 90 }, (_, index) => ({
    dimensions: { date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10) },
    sum: { requests: 1, bytes: 10 },
  }));
  const client = createClient(async (url, options) => {
    assert.equal(new URL(url).pathname, "/client/v4/graphql");
    const { query, variables } = JSON.parse(options.body);

    if (query.includes("httpRequests1dGroups")) {
      assert.deepEqual(variables, { zoneTag: zoneId, dateStart: "2026-01-01", dateEnd: "2026-03-31" });
      const limit = Number(query.match(/httpRequests1dGroups\(\s*limit:\s*(\d+)/)?.[1]);
      return Response.json({ data: { viewer: { zones: [{ httpRequests1dGroups: dailyGroups.slice(0, limit) }] } } });
    }

    return Response.json({ data: { viewer: { zones: [{ firewallEventsAdaptiveGroups: [] }] } } });
  });
  const service = new AnalyticsService({ cloudflareClient: client });

  const analytics = await service.getZoneAnalytics(zoneId, { startDate: "2026-01-01", endDate: "2026-03-31" });

  assert.equal(analytics.totals.requests, 90);
  assert.equal(analytics.totals.bytes, 900);
  assert.equal(analytics.trend.length, 90);
  assert.equal(analytics.trend.at(-1).date, "2026-03-31");
  assert.equal(analytics.trend.at(-1).requests, 1);
});

function createSettingsController(type) {
  const values = new Map(Object.entries({
    cache_level: "aggressive", browser_cache_ttl: 14400, development_mode: "off", always_online: "off",
    ssl: "strict", always_use_https: "off", automatic_https_rewrites: "off", min_tls_version: "1.2",
    tls_1_3: "on", opportunistic_encryption: "off", websockets: "on", http3: "on",
  }));
  const writes = [];
  const client = createClient(async (url, options) => {
    const path = new URL(url).pathname;
    const settingId = path.split("/").at(-1);
    assert.ok(values.has(settingId), path);
    if (options.method === "PATCH") {
      const { value } = JSON.parse(options.body);
      writes.push({ id: settingId, value });
      values.set(settingId, value);
    }
    return Response.json({ success: true, result: { id: settingId, value: values.get(settingId), editable: true } });
  });
  const controller = type === "cache"
    ? new CacheSettingsController({ cacheSettingsService: new CacheSettingsService({ cloudflareClient: client }) })
    : new SslSettingsController({ sslSettingsService: new SslSettingsService({ cloudflareClient: client }) });

  return {
    writes,
    update(body) {
      return controller.update({ params: { zoneId }, request: Readable.from([Buffer.from(JSON.stringify(body))]) });
    },
  };
}

for (const [type, keys, validField] of [
  ["cache", ["developmentMode", "alwaysOnline"], { cacheLevel: "basic" }],
  ["ssl", ["alwaysUseHttps", "automaticHttpsRewrites", "tls13", "opportunisticEncryption", "websockets", "http3"], { ssl: "full" }],
]) {
  test(`${type} settings reject nonboolean toggle values before any Cloudflare write`, async () => {
    const controller = createSettingsController(type);
    for (const key of keys) {
      for (const value of ["false", "off", 0, 1, null, [], {}]) {
        await assert.rejects(
          controller.update({ ...validField, [key]: value }),
          (error) => error.statusCode === 400,
          `${key}: ${JSON.stringify(value)}`
        );
      }
    }
    assert.deepEqual(controller.writes, []);
  });
}

test("valid cache and SSL toggle values preserve off, on, and TLS 1.3 zero RTT writes", async () => {
  const cache = createSettingsController("cache");
  const cacheResult = await cache.update({ developmentMode: false, alwaysOnline: true });
  assert.equal(cacheResult.body.settings.developmentMode.value, false);
  assert.equal(cacheResult.body.settings.alwaysOnline.value, true);
  assert.deepEqual(cache.writes, [{ id: "development_mode", value: "off" }, { id: "always_online", value: "on" }]);

  const ssl = createSettingsController("ssl");
  const sslResult = await ssl.update({ alwaysUseHttps: false, http3: true, tls13: "zrt" });
  assert.equal(sslResult.body.ssl.settings.alwaysUseHttps.value, false);
  assert.equal(sslResult.body.ssl.settings.http3.value, true);
  assert.equal(sslResult.body.ssl.settings.tls13.apiValue, "zrt");
  assert.deepEqual(ssl.writes, [
    { id: "always_use_https", value: "off" }, { id: "http3", value: "on" }, { id: "tls_1_3", value: "zrt" },
  ]);
});
