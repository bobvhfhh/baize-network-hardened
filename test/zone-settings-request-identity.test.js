import assert from "node:assert/strict";
import test from "node:test";

import { createZoneSettingsActions } from "../public/js/actions/zone-settings-actions.js";
import { captureZoneContext, isZoneContextCurrent } from "../public/js/request-context.js";
import { backToDomains, routeToZone, routeToZoneSection, updateRoute } from "../public/js/router.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

const zoneA = { id: "a".repeat(32), name: "alpha.test" };
const zoneB = { id: "b".repeat(32), name: "beta.test" };
const event = { preventDefault() {} };
const groups = {
  cache: { load: "loadCacheSettings", field: "cacheSettings", flag: "loadingCacheSettings", error: "cacheError", path: "cache-settings", payload: (value) => ({ settings: { value }, warnings: [] }), expected: (value) => ({ value }) },
  ssl: { load: "loadSslSettings", field: "sslSettings", flag: "loadingSslSettings", error: "sslError", path: "ssl-settings", payload: (value) => ({ ssl: { settings: { value }, warnings: [] } }), expected: (value) => ({ value }) },
  firewall: { load: "loadFirewallRules", field: "firewallRules", flag: "loadingFirewallRules", error: "firewallError", path: "firewall-rules", payload: (value) => ({ rules: [{ id: value, expression: "ip.src eq 192.0.2.1" }], warnings: [] }), expected: (value) => [{ id: value, expression: "ip.src eq 192.0.2.1" }] },
  rules: { load: "loadPageRules", field: "pageRules", flag: "loadingPageRules", error: "pageRulesError", path: "page-rules", payload: (value) => ({ rules: [{ id: value, urlPattern: "*.test/*" }] }), expected: (value) => [{ id: value, urlPattern: "*.test/*" }] },
  certificates: { load: "loadCertificates", field: "customCertificates", flag: "loadingCertificates", error: "certificateError", path: "certificates", payload: (value) => ({ certificates: [{ id: value }], originCertificates: [{ id: value }], warnings: [] }), expected: (value) => [{ id: value }] },
};

function setGlobal(t, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
}

function setup(t, group = "cache") {
  const original = { ...state };
  t.after(() => Object.assign(state, original));
  resetCloudflareAccountData();
  Object.assign(state, { csrfToken: "session-a", activeCloudflareAccountId: "credential-a", selectedZone: zoneA, zones: [zoneA, zoneB], view: "zone", zoneSection: group, zoneViewIdentity: `${zoneA.id}/${group}` });
  const fields = new Map([["urlPattern", "alpha.test/*"], ["cacheLevel", "cache_everything"], ["type", "ip"], ["action", "block"], ["target", "192.0.2.1"], ["hostnames", "origin.alpha.test"], ["certificate", "cert-a"], ["privateKey", "key-a"], ["csr", "csr-a"]]);
  setGlobal(t, "document", { querySelector: () => ({ fields, scrollIntoView() {} }) });
  setGlobal(t, "FormData", class { constructor(form) { this.fields = form?.fields || fields; } get(key) { return this.fields.get(key) ?? null; } });
  setGlobal(t, "window", { confirm: () => true });
  setGlobal(t, "location", { hash: `#/zones/${zoneA.id}/${group}`, pathname: "/" });
  const requests = [];
  setGlobal(t, "fetch", (url, options = {}) => new Promise((resolve, reject) => {
    const request = { url: new URL(url, "https://panel.test"), options, settled: false,
      reply(body, status = 200) { request.settled = true; resolve(Response.json(body, { status })); },
      fail() { request.settled = true; reject(new Error("old response error")); } };
    requests.push(request);
  }));
  let renders = 0;
  let renderHook = () => {};
  const actions = createZoneSettingsActions({ renderApp() { renders += 1; renderHook(); } });
  return { actions, requests, fields, onRender(hook) { renderHook = hook; }, get renders() { return renders; } };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function prime(browser, group, value = "initial") {
  const loading = browser.actions[groups[group].load]();
  browser.requests.at(-1).reply(groups[group].payload(value));
  await loading;
}
async function finish(browser, operation, payload, group) {
  browser.requests.find((request) => !request.settled).reply(payload);
  for (let index = 0; index < 4; index += 1) {
    await flush();
    for (const request of browser.requests.filter((entry) => !entry.settled)) request.reply(groups[group].payload("refreshed"));
  }
  await operation;
}

for (const [group, config] of Object.entries(groups)) {
  for (const outcome of ["success", "failure"]) {
    test(`${group}: stale ${outcome} cannot overwrite another zone or release its load`, async (t) => {
      const browser = setup(t, group);
      const old = browser.actions[config.load]();
      routeToZone(zoneB, group);
      const current = browser.actions[config.load]();
      if (outcome === "success") browser.requests[0].reply(config.payload("old"));
      else browser.requests[0].fail();
      await old;
      assert.equal(state[config.flag], true);
      assert.equal(state[config.error], "");
      assert.ok(state[config.field] === null || state[config.field].length === 0);
      browser.requests[1].reply(config.payload("new"));
      await current;
      assert.deepEqual(state[config.field], config.expected("new"));
      assert.equal(state[config.flag], false);
    });
  }
  test(`${group}: only the newest refresh may update the same zone`, async (t) => {
    const browser = setup(t, group);
    const old = browser.actions[config.load]();
    const current = browser.actions[config.load]();
    browser.requests[1].reply(config.payload("new"));
    await current;
    browser.requests[0].reply(config.payload("old"));
    await old;
    assert.deepEqual(state[config.field], config.expected("new"));
  });
}

test("route changes invalidate pending work, clear drafts and retain the requested unknown zone", (t) => {
  setup(t, "certificates");
  state.originCertificateCreated = { privateKey: "old-private-key" };
  state.firewallRules = [{ id: "old" }];
  state.dnsForm = { name: "old.alpha.test" };
  state.savingCertificate = true;
  const first = captureZoneContext();
  routeToZoneSection("ssl");
  assert.equal(isZoneContextCurrent(first), false);
  assert.equal(state.originCertificateCreated, null);
  assert.deepEqual(state.firewallRules, []);
  assert.equal(state.savingCertificate, false);
  assert.notEqual(state.dnsForm.name, "old.alpha.test");
  const second = captureZoneContext();
  location.hash = `#/zones/${"c".repeat(32)}/ssl`;
  updateRoute();
  assert.equal(state.selectedZone.id, "c".repeat(32));
  assert.equal(isZoneContextCurrent(second), false);
  const third = captureZoneContext();
  backToDomains();
  assert.equal(isZoneContextCurrent(third), false);
  assert.equal(state.selectedZone, null);
});

test("a prior account's Origin certificate response cannot repopulate certificate material or trigger a new-account read", async (t) => {
  const browser = setup(t, "certificates");
  await prime(browser, "certificates");
  const creating = browser.actions.submitOriginCertificate(event);
  resetCloudflareAccountData();
  Object.assign(state, { activeCloudflareAccountId: "credential-b", selectedZone: zoneB, view: "zone", zoneSection: "certificates" });
  state.notice = "new account";
  await finish(browser, creating, { certificate: { certificate: "old-account-certificate", privateKey: "old-account-private-key" } }, "certificates");
  assert.equal(state.originCertificateCreated, null);
  assert.equal(state.notice, "new account");
  assert.equal(browser.requests.length, 2);
});

test("refresh cannot overtake a pending page-rule save or release the new zone's save lock", async (t) => {
  const browser = setup(t, "rules");
  await prime(browser, "rules");
  const oldSave = browser.actions.savePageRule(event);
  await browser.actions.loadPageRules();
  assert.equal(browser.requests.length, 2);
  routeToZone(zoneB, "rules");
  await prime(browser, "rules");
  browser.fields.set("urlPattern", "beta.test/*");
  const currentSave = browser.actions.savePageRule(event);
  browser.requests[1].reply({ rule: { id: "old" } });
  await oldSave;
  assert.equal(state.savingPageRule, true);
  assert.equal(browser.requests.length, 4);
  assert.equal(browser.requests[3].url.pathname, `/api/zones/${zoneB.id}/page-rules`);
  assert.equal(JSON.parse(browser.requests[3].options.body).urlPattern, "beta.test/*");
  await finish(browser, currentSave, { rule: { id: "new" } }, "rules");
  assert.equal(state.savingPageRule, false);
});

test("old firewall rows and duplicate submissions cannot write while a new list is loading", async (t) => {
  const browser = setup(t, "firewall");
  await prime(browser, "firewall", "old-rule");
  const refresh = browser.actions.loadFirewallRules();
  browser.actions.editFirewallRule("old-rule");
  await browser.actions.toggleFirewallRule("old-rule");
  await browser.actions.deleteRulesetRule("old-rule", "old-ruleset");
  assert.equal(browser.requests.length, 2);
  assert.equal(state.editingFirewallRuleId, "");
  browser.requests[1].reply(groups.firewall.payload("new-rule"));
  await refresh;
  const save = browser.actions.saveFirewallRule(event);
  await browser.actions.saveFirewallRule(event);
  await browser.actions.saveRulesetRule(event);
  assert.equal(browser.requests.length, 3);
  await finish(browser, save, { rule: { id: "created" } }, "firewall");
});

test("certificate upload reads the submitted form before render replaces it", async (t) => {
  const browser = setup(t, "certificates");
  await prime(browser, "certificates");
  browser.onRender(() => browser.fields.clear());
  const creating = browser.actions.submitCustomCertificate(event);
  assert.equal(JSON.parse(browser.requests.at(-1).options.body).privateKey, "key-a");
  await finish(browser, creating, { certificate: { id: "cert" } }, "certificates");
});
