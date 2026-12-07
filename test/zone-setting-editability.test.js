import assert from "node:assert/strict";
import test from "node:test";

import { createAutomationActions } from "../public/js/actions/automation-actions.js";
import { createZoneSettingsActions } from "../public/js/actions/zone-settings-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderAutomationView } from "../public/js/views/automation-view.js";
import { renderCacheSettingsView } from "../public/js/views/zone/cache-view.js";
import { renderSslSettingsView } from "../public/js/views/zone/ssl-view.js";

const zone = { id: "a".repeat(32), name: "alpha.test" };
const cases = [
  {
    group: "cache", load: "loadCacheSettings",
    settings: {
      cacheLevel: { value: "aggressive", editable: false },
      browserCacheTtl: { value: 14400, editable: true },
      developmentMode: { value: false, editable: false },
      alwaysOnline: { value: false, editable: false },
    },
    controls: ['data-cache-level="basic"', 'data-cache-toggle="developmentMode"', 'data-cache-toggle="alwaysOnline"'],
    writableControl: 'id="browser-cache-ttl"',
    async blocked(actions) {
      await actions.saveCacheLevel({ dataset: { cacheLevel: "basic" } });
      await actions.toggleCacheSetting({ dataset: { cacheToggle: "developmentMode" }, checked: true });
    },
    allowed: (actions) => actions.saveBrowserCacheTtl({ target: { value: "7200" } }),
    render: renderCacheSettingsView,
  },
  {
    group: "ssl", load: "loadSslSettings",
    settings: {
      ssl: { value: "strict", editable: false },
      minTlsVersion: { value: "1.2", editable: false },
      tls13: { value: true, editable: false },
      alwaysUseHttps: { value: false, editable: true },
    },
    controls: ['data-ssl-setting="ssl"', 'data-ssl-setting="minTlsVersion"', 'data-ssl-setting="tls13"'],
    writableControl: 'data-ssl-setting="alwaysUseHttps"',
    async blocked(actions) {
      await actions.updateSslSetting("ssl", "full");
      await actions.updateSslSetting("minTlsVersion", "1.3");
      await actions.updateSslSetting("tls13", false);
    },
    allowed: (actions) => actions.updateSslSetting("alwaysUseHttps", true),
    render: renderSslSettingsView,
  },
  {
    group: "automation", load: "loadAutomationState",
    settings: {
      securityLevel: { value: "medium", editable: false },
      minify: { value: { html: true, css: true, js: true }, editable: false },
      brotli: { value: false, editable: false },
      cacheLevel: { value: "aggressive", editable: true },
    },
    controls: ['data-automation-setting="securityLevel"', 'data-automation-minify="html"', 'data-automation-setting="brotli"', 'id="automation-under-attack"'],
    writableControl: 'data-automation-setting="cacheLevel"',
    async blocked(actions) {
      await actions.toggleUnderAttackMode({ currentTarget: { checked: true } });
      await actions.toggleAutomationMinify({ currentTarget: { dataset: { automationMinify: "html" } } });
      await actions.updateAutomationSetting({ currentTarget: { type: "checkbox", checked: true, dataset: { automationSetting: "brotli" } } });
    },
    allowed: (actions) => actions.updateAutomationSetting({ currentTarget: { value: "basic", dataset: { automationSetting: "cacheLevel" } } }),
    render(app) { renderAutomationView(); return app.innerHTML; },
  },
];

async function fixture(t, config) {
  const original = { ...state };
  t.after(() => Object.assign(state, original));
  resetCloudflareAccountData();
  Object.assign(state, {
    csrfToken: "session-a", activeCloudflareAccountId: "credential-a",
    selectedZone: zone, zones: [zone], view: config.group === "automation" ? "domains" : "zone",
    mainSection: config.group === "automation" ? "automation" : "domain", zoneSection: config.group,
    automationZoneId: zone.id,
  });
  const app = { className: "", innerHTML: "" };
  const requests = [];
  const settingsPayload = { settings: structuredClone(config.settings), warnings: ["部分设置只读或读取失败"] };
  const payload = config.group === "ssl" ? { ssl: settingsPayload }
    : config.group === "automation" ? { automation: { ...settingsPayload, zone } } : settingsPayload;
  for (const [key, value] of Object.entries({
    document: { querySelector: () => app },
    fetch: async (url, options = {}) => { requests.push({ url, options }); return Response.json(payload); },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  const actions = config.group === "automation"
    ? createAutomationActions({ renderApp() {} }) : createZoneSettingsActions({ renderApp() {} });
  await actions[config.load]();
  return { actions, app, requests };
}

function controlTag(html, attribute) {
  const tag = html.match(new RegExp(`<[^>]*${attribute}[^>]*>`))?.[0];
  assert.ok(tag, `missing control: ${attribute}`);
  return tag;
}

for (const config of cases) {
  test(`${config.group} disables read-only and fallback controls while retaining writable controls`, async (t) => {
    const browser = await fixture(t, config);
    const html = config.render(browser.app);
    for (const attribute of config.controls) {
      assert.match(controlTag(html, attribute), /\bdisabled\b/);
    }
    assert.doesNotMatch(controlTag(html, config.writableControl), /\bdisabled\b/);
  });

  test(`${config.group} rejects queued changes to read-only and fallback settings`, async (t) => {
    const browser = await fixture(t, config);
    await config.blocked(browser.actions);
    assert.equal(browser.requests.length, 1, "read-only controls must not submit Cloudflare mutations");
    await config.allowed(browser.actions);
    assert.equal(browser.requests.length, 2);
    assert.equal(browser.requests[1].options.method, "PATCH");
  });
}

for (const part of ["constructor", "toString", "__proto__", "unknown"]) {
  test(`minify rejects an unknown component without writing: ${part}`, async (t) => {
    const config = structuredClone({ ...cases[2], blocked: undefined, allowed: undefined, render: undefined });
    config.settings.minify.editable = true;
    const browser = await fixture(t, config);
    await browser.actions.toggleAutomationMinify({ currentTarget: { dataset: { automationMinify: part } } });
    assert.equal(browser.requests.length, 1);
  });
}
