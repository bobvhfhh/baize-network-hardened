import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { SslSettingsService } from "../src/services/cloudflare/ssl-settings-service.js";
import { ZoneSettingsMutationQueue } from "../src/services/cloudflare/zone-settings-mutation-queue.js";

const zoneId = "a".repeat(32);
const otherZoneId = "b".repeat(32);
const tieredId = "tiered_cache_smart_topology_enable";
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ firstFailure = "", blockRead = false } = {}) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const values = new Map();
  const settingValues = new Map();
  const writes = [];
  let firstReadBlocked = false;
  const ok = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-tiered-concurrency-token",
    async fetchImpl(url, options) {
      const [, , zone, ...segments] = url.pathname.split("/");
      const key = zone.toLowerCase();
      const endpoint = segments.join("/");
      if (options.method === "GET") {
        if (!endpoint) return ok({ id: zone, name: "example.com" });
        if (["dns_records", "firewall/rules", "pagerules"].includes(endpoint)) return ok([]);
        if (endpoint === `cache/${tieredId}`) {
          if (blockRead && key === zoneId && !firstReadBlocked) {
            firstReadBlocked = true;
            entered.resolve();
            await release.promise;
          }
          return ok({ id: tieredId, value: values.get(key) || "off" });
        }
        const definition = automationSettingsById.get(segments[1]);
        assert.ok(definition, `Unexpected read: ${endpoint}`);
        return ok({ id: definition.id, value: settingValues.get(`${key}:${definition.id}`) ??
          (definition.toApi ? definition.toApi(definition.fallback) : definition.fallback) });
      }
      assert.equal(options.method, "PATCH");
      const id = segments.at(-1);
      assert.ok(endpoint === `cache/${tieredId}` ||
        (segments[0] === "settings" && automationSettingsById.has(id)), `Unexpected write: ${endpoint}`);
      const body = JSON.parse(options.body);
      writes.push({ zone: key, id, value: body.value });
      const first = writes.length === 1;
      if (first && !blockRead) {
        entered.resolve();
        await release.promise;
      }
      if (first && firstFailure === "rejected") {
        return Response.json({ success: false, errors: [{ message: "tiered write denied" }] }, { status: 403 });
      }
      if (id === tieredId) values.set(key, body.value);
      else settingValues.set(`${key}:${id}`, body.value);
      return ok(first && firstFailure === "missing" ? undefined : { id, value: body.value });
    },
  });
  const dependencies = { cloudflareClient: client, zoneSettingsMutationQueue: new ZoneSettingsMutationQueue() };
  return { service: new AutomationService(dependencies),
    cacheService: new CacheSettingsService(dependencies), sslService: new SslSettingsService(dependencies), values, writes,
    entered: entered.promise, release: release.resolve };
}

for (const [name, serviceKey, settingKey, settingId, value] of [
  ["cache", "cacheService", "cacheLevel", "cache_level", "basic"],
  ["SSL", "sslService", "ssl", "ssl", "full"],
]) {
  test(`tiered caching waits for an earlier ${name} save and reads its confirmed value`, async () => {
    const api = fixture();
    const first = api[serviceKey].updateSettings(zoneId, { [settingKey]: value });
    await api.entered;
    const later = api.service.updateTieredCaching(zoneId.toUpperCase(), { enabled: true });
    await nextTurn();
    const writesBeforeRelease = api.writes.map(({ id, value }) => [id, value]);
    api.release();
    const [saved, state] = await Promise.all([first, later]);

    assert.deepEqual(writesBeforeRelease, [[settingId, value]], "the tiered PATCH waits for the settings save");
    assert.equal(saved.settings[settingKey].value, value);
    assert.equal(state.settings[settingKey].value, value);
    assert.equal(state.tieredCaching.enabled, true);
    assert.deepEqual(api.writes.map(({ id, value }) => [id, value]), [[settingId, value], [tieredId, "on"]]);
  });

  test(`tiered caching holds the shared queue through its state read before a ${name} save`, async () => {
    const api = fixture({ blockRead: true });
    const first = api.service.updateTieredCaching(zoneId, { enabled: true });
    await api.entered;
    const later = api[serviceKey].updateSettings(zoneId.toUpperCase(), { [settingKey]: value });
    await nextTurn();
    const writesBeforeRelease = api.writes.map(({ id, value }) => [id, value]);
    api.release();
    const [state, saved] = await Promise.all([first, later]);

    assert.deepEqual(writesBeforeRelease, [[tieredId, "on"]], "the settings PATCH waits for the tiered state read");
    assert.equal(state.tieredCaching.enabled, true);
    assert.equal(saved.settings[settingKey].value, value);
  });
}

for (const firstFailure of ["rejected", "missing"]) {
  test(`a ${firstFailure} tiered write releases the shared queue for a cache save`, async () => {
    const api = fixture({ firstFailure });
    const first = api.service.updateTieredCaching(zoneId, { enabled: true }).catch((error) => error);
    await api.entered;
    const later = api.cacheService.updateSettings(zoneId.toUpperCase(), { cacheLevel: "basic" });
    await nextTurn();
    const writesBeforeRelease = api.writes.map(({ id, value }) => [id, value]);
    api.release();
    const [failure, saved] = await Promise.all([first, later]);

    assert.deepEqual(writesBeforeRelease, [[tieredId, "on"]], "the cache PATCH waits for the tiered failure");
    assert.equal(failure.statusCode, firstFailure === "rejected" ? 403 : 502);
    assert.equal(saved.settings.cacheLevel.value, "basic");
    assert.deepEqual(api.writes.map(({ id, value }) => [id, value]), [[tieredId, "on"], ["cache_level", "basic"]]);
  });
}

for (const enabled of [true, false]) {
  test(`tiered caching ${enabled ? "disable waits for enable" : "enable waits for disable"} and keeps the later value`, async () => {
    const api = fixture();
    const first = api.service.updateTieredCaching(zoneId, { enabled });
    await api.entered;
    const later = api.service.updateTieredCaching(zoneId.toUpperCase(), { enabled: !enabled });
    await nextTurn();
    const writesBeforeRelease = api.writes.length;
    api.release();
    const [initial, final] = await Promise.all([first, later]);
    assert.equal(initial.tieredCaching.enabled, enabled);
    assert.equal(final.tieredCaching.enabled, !enabled);
    assert.equal(api.values.get(zoneId), enabled ? "off" : "on");
    assert.equal(writesBeforeRelease, 1);
  });
}

for (const firstFailure of ["rejected", "missing"]) {
  test(`tiered caching releases the queue after a ${firstFailure} write confirmation`, async () => {
    const api = fixture({ firstFailure });
    const first = api.service.updateTieredCaching(zoneId, { enabled: true }).catch((error) => error);
    await api.entered;
    const later = api.service.updateTieredCaching(zoneId, { enabled: false });
    await nextTurn();
    const writesBeforeRelease = api.writes.length;
    api.release();
    const [failure, final] = await Promise.all([first, later]);
    assert.equal(failure.statusCode, firstFailure === "rejected" ? 403 : 502);
    assert.equal(final.tieredCaching.enabled, false);
    assert.equal(api.values.get(zoneId), "off");
    assert.equal(writesBeforeRelease, 1);
  });
}

test("tiered caching holds its queue until the resulting state is read", async () => {
  const api = fixture({ blockRead: true });
  const first = api.service.updateTieredCaching(zoneId, { enabled: true });
  await api.entered;
  const later = api.service.updateTieredCaching(zoneId, { enabled: false });
  await nextTurn();
  const writesBeforeRelease = api.writes.length;
  api.release();
  const [initial, final] = await Promise.all([first, later]);
  assert.equal(initial.tieredCaching.enabled, true);
  assert.equal(final.tieredCaching.enabled, false);
  assert.equal(writesBeforeRelease, 1);
});

test("tiered caching writes in another Zone proceed independently", async () => {
  const api = fixture();
  const first = api.service.updateTieredCaching(zoneId, { enabled: true });
  await api.entered;
  const parallel = await api.service.updateTieredCaching(otherZoneId, { enabled: true });
  assert.equal(parallel.tieredCaching.enabled, true);
  assert.equal(api.values.get(otherZoneId), "on");
  api.release();
  await first;
});
