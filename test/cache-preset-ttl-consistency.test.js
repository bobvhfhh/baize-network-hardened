import assert from "node:assert/strict";
import test from "node:test";

import { state } from "../public/js/state.js";
import { renderCacheSettingsView } from "../public/js/views/zone/cache-view.js";
import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";

const zone = { id: "a".repeat(32), name: "alpha.test" };

function fixture() {
  const values = new Map();
  const client = {
    async get(path) {
      if (path === `zones/${zone.id}`) return { result: zone };
      if (/\/(dns_records|firewall\/rules|pagerules)$/.test(path)) return { result: [] };
      const id = path.split("/").at(-1);
      return { result: { id, value: values.get(id) ?? "off", editable: true } };
    },
    async patch(path, body) {
      const id = path.split("/").at(-1);
      values.set(id, body.value);
      return { result: { id, value: body.value } };
    },
  };
  return {
    automation: new AutomationService({ cloudflareClient: client }),
    cache: new CacheSettingsService({ cloudflareClient: client }),
  };
}

test("the cache page shows the one-year TTL applied by the speed preset", async (t) => {
  const original = { ...state };
  t.after(() => Object.assign(state, original));
  const panel = fixture();
  await panel.automation.applyPreset(zone.id, { preset: "speed" });
  const result = await panel.cache.getSettings(zone.id);
  assert.equal(result.settings.browserCacheTtl.value, 31536000);
  Object.assign(state, { selectedZone: zone, cacheSettings: result.settings, cacheError: "", loadingCacheSettings: false });
  const html = renderCacheSettingsView();
  const select = html.match(/<select id="browser-cache-ttl"[^>]*>([\s\S]*?)<\/select>/)?.[1] || "";
  const options = [...select.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
  const selected = options.find(([, , attributes]) => /\bselected\b/.test(attributes)) || options[0];
  assert.equal(selected[1], "31536000");
});

test("cache updates accept the same one-year TTL supported by automation", async () => {
  const panel = fixture();
  const result = await panel.cache.updateSettings(zone.id, { browserCacheTtl: 31536000 });
  assert.equal(result.settings.browserCacheTtl.value, 31536000);
});
