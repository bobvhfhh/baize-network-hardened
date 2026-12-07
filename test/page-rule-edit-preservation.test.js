import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { createZoneSettingsActions } from "../public/js/actions/zone-settings-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderPageRulesSettingsView } from "../public/js/views/zone/page-rules-view.js";
import { PageRulesController } from "../src/controllers/page-rules-controller.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { PageRulesService } from "../src/services/cloudflare/page-rules-service.js";

const zoneId = "a".repeat(32);
const ruleId = "b".repeat(32);
const rulePath = `zones/${zoneId}/pagerules/${ruleId}`;
const event = { preventDefault() {} };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const original = {
  id: ruleId, status: "active", priority: 17,
  targets: [{ target: "url", constraint: { operator: "contains", value: "alpha.test/private/*" } }],
  actions: [
    { id: "cache_level", value: "cache_everything" },
    { id: "edge_cache_ttl", value: 86400 },
    { id: "bypass_cache_on_cookie", value: "session=.*" },
    { id: "cache_key_fields", value: { cookie: { include: ["theme"] } } },
  ],
};

function fixture({ rule = original, getStatus = 200, getResult, beforeGet, beforePatch } = {}) {
  let stored = structuredClone(rule);
  const requests = [];
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-page-rule-token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice(1);
      const body = options.body === undefined ? undefined : JSON.parse(options.body);
      requests.push({ method: options.method, path, body });
      if (path === `zones/${zoneId}/pagerules` && options.method === "GET") {
        return Response.json({ success: true, result: [stored], result_info: { total_pages: 1 } });
      }
      if (path === `zones/${zoneId}/pagerules` && options.method === "POST") {
        stored = { id: ruleId, ...structuredClone(body) };
        return Response.json({ success: true, result: structuredClone(stored) });
      }
      assert.equal(path, rulePath);
      if (options.method === "GET") {
        if (beforeGet) await beforeGet();
        if (getStatus !== 200) return Response.json({ success: false, errors: [{ message: "rule unavailable" }] }, { status: getStatus });
        return Response.json({ success: true, result: getResult === undefined ? structuredClone(stored) : getResult });
      }
      assert.equal(options.method, "PATCH");
      if (beforePatch) await beforePatch();
      stored = { ...stored, ...structuredClone(body) };
      return Response.json({ success: true, result: structuredClone(stored) });
    },
  });
  const service = new PageRulesService({ cloudflareClient: client });
  return {
    service, controller: new PageRulesController({ pageRulesService: service }), requests,
    stored: () => structuredClone(stored),
    changeCurrent(update) { stored = { ...stored, ...structuredClone(update) }; },
    writes: () => requests.filter(({ method }) => method === "PATCH" || method === "POST"),
  };
}

function setGlobal(t, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
}

async function browser(t, api = fixture()) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  resetCloudflareAccountData();
  Object.assign(state, { csrfToken: "synthetic-session", activeCloudflareAccountId: "credential-a",
    selectedZone: { id: zoneId, name: "alpha.test" }, zones: [{ id: zoneId, name: "alpha.test" }],
    view: "zone", zoneSection: "rules", selectingCloudflareAccount: false });
  const app = { innerHTML: "" };
  const fields = new Map();
  const panelWrites = [];
  setGlobal(t, "document", { querySelector(selector) { return selector === "#app" ? app : { fields, scrollIntoView() {} }; } });
  setGlobal(t, "FormData", class {
    constructor(form) { this.fields = new Map(form.fields); }
    get(key) { return this.fields.get(key) ?? null; }
  });
  setGlobal(t, "fetch", async (_url, options = {}) => {
    if (!options.method || options.method === "GET") return Response.json((await api.controller.list({ params: { zoneId } })).body);
    const input = JSON.parse(options.body);
    panelWrites.push(input);
    try {
      const result = await api.controller.update({ params: { zoneId, ruleId }, request: Readable.from([Buffer.from(options.body)]) });
      return Response.json(result.body, { status: result.statusCode });
    } catch (error) {
      return Response.json({ error: error.message }, { status: error.statusCode || 500 });
    }
  });
  const actions = createZoneSettingsActions({ renderApp() { app.innerHTML = renderPageRulesSettingsView(); } });
  await actions.loadPageRules();
  return { ...api, actions, fields, app, panelWrites,
    fillForm() { fields.clear(); for (const [key, value] of Object.entries(state.pageRuleForm)) fields.set(key, value); } };
}

test("ordinary page-rule status toggles preserve every advanced action, target and priority", async (t) => {
  const ui = await browser(t);
  await ui.actions.togglePageRule(ruleId);
  assert.deepEqual(ui.panelWrites, [{ status: "disabled" }]);
  assert.deepEqual(ui.writes()[0].body, { status: "disabled" });
  assert.deepEqual(ui.stored(), { ...original, status: "disabled" });
  assert.equal(ui.requests.some(({ method, path }) => method === "GET" && path === rulePath), false);
});

test("page-rule status-only updates work for rules containing only unsupported actions", async () => {
  const api = fixture({ rule: { ...original, actions: original.actions.slice(1) } });
  await api.service.updateRule(zoneId, ruleId, { status: "disabled" });
  assert.deepEqual(api.writes()[0].body, { status: "disabled" });
  assert.deepEqual(api.stored().actions, original.actions.slice(1));
});

test("unchanged page-rule edit forms produce no mutation", async (t) => {
  const ui = await browser(t);
  ui.actions.editPageRule(ruleId);
  ui.fillForm();
  await ui.actions.savePageRule(event);
  assert.deepEqual(ui.panelWrites, []);
  assert.deepEqual(ui.writes(), []);
  assert.deepEqual(ui.stored(), original);
});

test("page-rule editor submits only changed fields and merges the latest advanced actions", async (t) => {
  const ui = await browser(t);
  ui.actions.editPageRule(ruleId);
  ui.fillForm();
  ui.fields.set("cacheLevel", "aggressive");
  const newAction = { id: "future_setting", value: { retain: true } };
  ui.changeCurrent({ actions: [...original.actions, newAction] });
  await ui.actions.savePageRule(event);
  assert.deepEqual(ui.panelWrites, [{ cacheLevel: "aggressive" }]);
  assert.deepEqual(ui.stored().actions, [{ id: "cache_level", value: "aggressive" }, ...original.actions.slice(1), newAction]);
  assert.deepEqual(ui.stored().targets, original.targets);
  assert.equal(ui.stored().priority, 17);
});

test("page-rule URL edits retain the current target operator and all other target fields", async () => {
  const targets = [...original.targets, { target: "url", constraint: { operator: "not_contain", value: "admin.alpha.test" } }];
  const api = fixture({ rule: { ...original, targets } });
  await api.service.updateRule(zoneId, ruleId, { urlPattern: "alpha.test/public/*" });
  assert.deepEqual(api.writes()[0].body, { targets: [{ ...targets[0], constraint: { ...targets[0].constraint, value: "alpha.test/public/*" } }, targets[1]] });
  assert.deepEqual(api.stored().actions, original.actions);
});

test("page-rule known action clearing removes only that action", async () => {
  const api = fixture();
  await api.service.updateRule(zoneId, ruleId, { cacheLevel: "" });
  assert.deepEqual(api.writes()[0].body, { actions: original.actions.slice(1) });
  assert.deepEqual(api.stored().targets, original.targets);
});

test("page-rule action updates preserve unknown fields on the edited action", async () => {
  const api = fixture({ rule: { ...original, actions: [{ id: "cache_level", value: "cache_everything", future_attribute: { keep: true } }] } });
  await api.service.updateRule(zoneId, ruleId, { cacheLevel: "aggressive" });
  assert.deepEqual(api.stored().actions, [{ id: "cache_level", value: "aggressive", future_attribute: { keep: true } }]);
});

test("page-rule forwarding URL edits preserve the confirmed type and future options", async () => {
  const actions = [{ id: "forwarding_url", value: { status_code: 302, url: "https://alpha.test/old", future_option: true } }];
  const api = fixture({ rule: { ...original, actions } });
  await api.service.updateRule(zoneId, ruleId, { forwardingUrl: "https://alpha.test/new" });
  assert.deepEqual(api.stored().actions, [{ id: "forwarding_url", value: { ...actions[0].value, url: "https://alpha.test/new" } }]);
});

test("page-rule exclusive action changes cannot silently delete advanced actions", async () => {
  for (const input of [{ cacheLevel: "", alwaysUseHttps: "on" }, { cacheLevel: "", forwardingType: "301", forwardingUrl: "https://alpha.test/new" }]) {
    const api = fixture();
    await assert.rejects(api.service.updateRule(zoneId, ruleId, input), (error) => error.statusCode === 400);
    assert.deepEqual(api.writes(), []);
    assert.deepEqual(api.stored(), original);
  }
});

test("page-rule current reads reject missing, malformed or mismatched rule data before PATCH", async () => {
  const malformed = [null, [], {}, { ...original, id: "c".repeat(32) }, { ...original, actions: null }, { ...original, actions: {} }, { ...original, actions: [null] }, { ...original, actions: [{}] }, { ...original, actions: [...original.actions, original.actions[0]] }, { ...original, targets: null }, { ...original, targets: [null] }, { ...original, targets: [{}] }, { ...original, targets: [{ target: "url", constraint: { value: "alpha.test" } }] }];
  for (const getResult of malformed) {
    const api = fixture({ getResult });
    await assert.rejects(api.service.updateRule(zoneId, ruleId, { cacheLevel: "aggressive" }), (error) => error.statusCode === 502, JSON.stringify(getResult));
    assert.deepEqual(api.writes(), []);
  }
  for (const getStatus of [403, 404, 429, 503]) {
    const api = fixture({ getStatus });
    await assert.rejects(api.service.updateRule(zoneId, ruleId, { cacheLevel: "aggressive" }), (error) => error.statusCode === getStatus);
    assert.deepEqual(api.writes(), []);
  }
});

test("page-rule updates reject unknown fields and invalid explicit values before writes", async () => {
  for (const input of [{}, { status: "unexpected" }, { status: false }, { status: "disabled", actions: [] }, { cacheLevel: "unsupported" }, { browserCacheTtl: 7200 }, { cacheLevel: null }, { alwaysUseHttps: "off" }]) {
    const api = fixture();
    await assert.rejects(api.service.updateRule(zoneId, ruleId, input), (error) => error.statusCode === 400, JSON.stringify(input));
    assert.deepEqual(api.writes(), []);
  }
});

test("page-rule creation rejects invalid explicit HTTPS settings before any write", async () => {
  for (const alwaysUseHttps of ["off", "unexpected", false, true, 0, null, {}, [], { toString: null }]) {
    const api = fixture();
    await assert.rejects(api.service.createRule(zoneId, { urlPattern: "alpha.test/*",
      cacheLevel: "bypass", alwaysUseHttps }), { statusCode: 400 }, JSON.stringify(alwaysUseHttps));
    assert.deepEqual(api.writes(), []);
  }
});

test("page-rule creation retains omitted, empty and enabled HTTPS behavior", async () => {
  for (const [extra, actions] of [
    [{ cacheLevel: "bypass" }, [{ id: "cache_level", value: "bypass" }]],
    [{ cacheLevel: "bypass", alwaysUseHttps: "" }, [{ id: "cache_level", value: "bypass" }]],
    [{ alwaysUseHttps: "on" }, [{ id: "always_use_https" }]],
  ]) {
    const api = fixture();
    const created = await api.service.createRule(zoneId, { urlPattern: "alpha.test/*", ...extra });
    assert.deepEqual(created.actions, actions);
    assert.deepEqual(api.writes()[0].body.actions, actions);
  }
});

test("page-rule current values outside editor choices remain selected and escaped", async (t) => {
  const rule = { ...original, actions: [{ id: "browser_cache_ttl", value: 7200 }, { id: "security_level", value: 'future"><setting' }] };
  const ui = await browser(t, fixture({ rule }));
  ui.actions.editPageRule(ruleId);
  assert.match(ui.app.innerHTML, /<option value="7200" selected>/);
  assert.match(ui.app.innerHTML, /future&quot;&gt;&lt;setting/);
  assert.doesNotMatch(ui.app.innerHTML, /value="future"><setting/);
  ui.fillForm();
  ui.fields.set("urlPattern", "alpha.test/new/*");
  await ui.actions.savePageRule(event);
  assert.deepEqual(ui.panelWrites, [{ urlPattern: "alpha.test/new/*" }]);
  assert.deepEqual(ui.stored().actions, rule.actions);
});

test("concurrent page-rule edits merge against fresh settings after the preceding write", async () => {
  const entered = deferred();
  const release = deferred();
  let reads = 0;
  const api = fixture({ async beforeGet() { if (++reads === 1) { entered.resolve(); await release.promise; } } });
  const first = api.service.updateRule(zoneId, ruleId, { cacheLevel: "aggressive" });
  const firstFinished = Promise.race([entered.promise.then(() => true), first.then(() => false, () => false)]);
  if (!await firstFinished) assert.fail("the edit must fetch the current rule before writing");
  const second = api.service.updateRule(zoneId, ruleId, { browserCacheTtl: 86400 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  release.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(api.stored().actions, [{ id: "cache_level", value: "aggressive" }, ...original.actions.slice(1), { id: "browser_cache_ttl", value: 86400 }]);
});
