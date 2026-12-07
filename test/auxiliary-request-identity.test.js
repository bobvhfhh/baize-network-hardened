import assert from "node:assert/strict";
import test from "node:test";

import { createAnalyticsActions } from "../public/js/actions/analytics-actions.js";
import { createDomainActions } from "../public/js/actions/domain-actions.js";
import { createHistoryActions } from "../public/js/actions/history-actions.js";
import { createSpeedActions } from "../public/js/actions/speed-actions.js";
import { routeToZone } from "../public/js/router.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderSpeedView } from "../public/js/views/speed-view.js";

const zoneA = { id: "a".repeat(32), name: "alpha.test" };
const zoneB = { id: "b".repeat(32), name: "beta.test" };
const formA = {
  accessDomain: "www.alpha.test", targetDomain: "origin.alpha.test",
  fallbackOrigin: "fallback.alpha.test", optimizedDomain: "trusted.test", cacheTtl: "0",
};
const formB = { ...formA, accessDomain: "cdn.alpha.test" };
const event = { preventDefault() {} };
const flush = () => new Promise((resolve) => setImmediate(resolve));
const domains = (name = "www.alpha.test") => ({ speed: { domains: [{ id: name, accessDomain: name }] } });
const history = (id) => ({ history: { entries: [{ id }], filters: { modules: [id], statuses: ["success"] } } });

function setGlobal(t, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
}

function setup(t) {
  const original = { ...state };
  t.after(() => Object.assign(state, original));
  resetCloudflareAccountData();
  Object.assign(state, {
    csrfToken: "session-alpha", activeCloudflareAccountId: "credential-alpha",
    connected: true, sessionAuthenticated: true, selectingCloudflareAccount: false,
    zones: [zoneA], selectedZone: zoneA, view: "zone", zoneSection: "analytics",
    zoneViewIdentity: `${zoneA.id}/analytics`, speedDomainsOpen: true,
    speedForm: { ...formA }, speedStep: "deploy",
  });
  const requests = [];
  const timers = [];
  const fields = new Map(Object.entries(formA));
  fields.set("startDate", "2026-11-01");
  fields.set("endDate", "2026-11-10");
  setGlobal(t, "document", { querySelector: () => ({ fields }) });
  setGlobal(t, "FormData", class { constructor(form) { this.fields = form?.fields || fields; } get(key) { return this.fields.get(key) ?? null; } });
  setGlobal(t, "location", { hash: `#/zones/${zoneA.id}/analytics`, pathname: "/" });
  setGlobal(t, "history", { replaceState() { location.hash = ""; } });
  setGlobal(t, "window", {
    setTimeout(callback, delay) { const timer = { callback, delay, cleared: false }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
  });
  setGlobal(t, "fetch", (url, options = {}) => new Promise((resolve, reject) => {
    const request = {
      url: new URL(url, "https://panel.test"), options, settled: false,
      reply(body, status = 200) { request.settled = true; resolve(Response.json(body, { status })); },
      fail() { request.settled = true; reject(new Error("old response failure")); },
    };
    requests.push(request);
  }));
  const browser = { requests, timers, fields, renders: 0, onRender: null };
  const renderApp = () => { browser.renders += 1; browser.onRender?.(); };
  browser.speed = createSpeedActions({ renderApp });
  browser.analytics = createAnalyticsActions({ renderApp });
  browser.history = createHistoryActions({ renderApp });
  browser.navigation = createDomainActions({ renderApp, loadZoneSectionData() {}, showNotice() {} });
  browser.switchAccount = ({ session = false } = {}) => {
    resetCloudflareAccountData();
    Object.assign(state, {
      activeCloudflareAccountId: "credential-beta", zones: [zoneB], selectedZone: zoneB,
      csrfToken: session ? "session-beta" : "session-alpha", view: "zone", zoneSection: "analytics",
      zoneViewIdentity: `${zoneB.id}/analytics`, speedDomainsOpen: true,
      speedForm: { ...formA }, speedStep: "deploy",
    });
  };
  return browser;
}

for (const outcome of ["success", "failure"]) {
  test(`analytics: old-zone ${outcome} cannot replace new data or release a new load`, async (t) => {
    const browser = setup(t);
    const old = browser.analytics.loadZoneAnalytics("24h");
    routeToZone(zoneB, "analytics");
    const current = browser.analytics.loadZoneAnalytics("30d");
    outcome === "success" ? browser.requests[0].reply({ analytics: { id: "old" } }) : browser.requests[0].fail();
    await old;
    assert.equal(state.loadingAnalytics, true);
    assert.equal(state.analyticsError, "");
    assert.equal(state.analytics, null);
    browser.requests[1].reply({ analytics: { id: "new" } });
    await current;
    assert.deepEqual(state.analytics, { id: "new" });
    assert.equal(state.loadingAnalytics, false);
  });

  test(`speed: old-account deployment ${outcome} cannot alter the next account`, async (t) => {
    const browser = setup(t);
    const old = browser.speed.startSpeedDeploy();
    const stages = browser.timers.filter((timer) => timer.delay < 1000);
    browser.switchAccount();
    state.speedNotice = "new account notice";
    state.speedProgress = 9;
    for (const timer of stages) timer.callback();
    outcome === "success" ? browser.requests[0].reply({ deployment: {} }) : browser.requests[0].fail();
    await old;
    assert.equal(state.speedProgress, 9);
    assert.equal(state.speedDeploying, false);
    assert.equal(state.speedStep, "deploy");
    assert.equal(state.speedNotice, "new account notice");
    assert.deepEqual(state.speedAcceleratedDomains, []);
  });

  test(`history: old-session ${outcome} cannot repopulate the new session or release its load`, async (t) => {
    const browser = setup(t);
    const old = browser.history.loadOperationHistory();
    browser.switchAccount({ session: true });
    const current = browser.history.loadOperationHistory();
    outcome === "success" ? browser.requests[0].reply(history("old")) : browser.requests[0].fail();
    await old;
    assert.equal(state.operationHistoryLoading, true);
    assert.equal(state.operationHistoryNotice, "");
    assert.deepEqual(state.operationHistory, []);
    browser.requests[1].reply(history("new"));
    await current;
    assert.deepEqual(state.operationHistory, [{ id: "new" }]);
    assert.equal(state.operationHistoryLoading, false);
  });
}

test("analytics: reversed range responses keep the newest requested range", async (t) => {
  const browser = setup(t);
  const old = browser.analytics.loadZoneAnalytics("24h");
  const current = browser.analytics.loadZoneAnalytics("30d");
  assert.equal(browser.requests[0].url.searchParams.get("days"), "1");
  assert.equal(browser.requests[1].url.searchParams.get("days"), "30");
  browser.requests[1].reply({ analytics: { id: "30d" } });
  await current;
  browser.requests[0].reply({ analytics: { id: "24h" } });
  await old;
  assert.deepEqual(state.analytics, { id: "30d" });
  assert.equal(state.analyticsRange, "30d");
});

test("analytics: custom dates survive submission and are sent together", async (t) => {
  const browser = setup(t);
  const pending = browser.analytics.submitAnalyticsRange(event);
  assert.equal(browser.requests[0].url.searchParams.get("startDate"), "2026-11-01");
  assert.equal(browser.requests[0].url.searchParams.get("endDate"), "2026-11-10");
  browser.requests[0].reply({ analytics: { id: "custom" } });
  await pending;
  assert.equal(state.analyticsRange, "custom");
});

test("speed: the request and completed summary use the submitted form snapshot", async (t) => {
  const browser = setup(t);
  browser.onRender = () => { state.speedForm = { ...formB }; };
  const pending = browser.speed.startSpeedDeploy();
  assert.deepEqual(JSON.parse(browser.requests[0].options.body), { ...formA, zoneName: zoneA.name });
  browser.onRender = null;
  state.speedForm = { ...formB };
  browser.requests[0].reply({ deployment: { fallbackOrigin: { origin: formA.fallbackOrigin } } });
  await pending;
  assert.equal(state.speedAcceleratedDomains[0].accessDomain, formA.accessDomain);
  assert.equal(state.speedForm.accessDomain, formA.accessDomain);
  assert.equal(state.speedStep, "complete");
});

for (const [label, customHostname, expected] of [
  ["missing hostname", undefined, "待确认"], ["missing status", {}, "待确认"],
  ["empty status", { status: "" }, "待确认"],
  ["pending", { status: "pending" }, "pending"], ["active", { status: "active" }, "active"],
]) {
  test(`speed: completed SaaS state reflects ${label}`, async (t) => {
    const browser = setup(t);
    const pending = browser.speed.startSpeedDeploy();
    browser.requests[0].reply({ deployment: { customHostname } });
    await pending;
    assert.equal(state.speedAcceleratedDomains[0].status, expected);
    const app = { innerHTML: "" };
    setGlobal(t, "document", { querySelector: () => app });
    renderSpeedView();
    assert.match(app.innerHTML, new RegExp(`SaaS 主机状态：[\\s\\S]*?<strong>${expected}</strong>`));
  });
}

test("speed: duplicate deploys and returning to the form do not release an outstanding target write", async (t) => {
  const browser = setup(t);
  const first = browser.speed.startSpeedDeploy();
  const duplicate = browser.speed.startSpeedDeploy();
  browser.speed.backToSpeedConfig();
  const afterBack = browser.speed.startSpeedDeploy();
  await flush();
  assert.equal(browser.requests.length, 1);
  browser.requests[0].reply({ deployment: {} });
  await Promise.all([first, duplicate, afterBack]);
  assert.equal(state.speedStep, "domains");
  const retry = browser.speed.startSpeedDeploy();
  browser.requests[1].reply({ deployment: {} });
  await retry;
  assert.equal(state.speedStep, "complete");
});

test("speed: switching away and back cannot duplicate an outstanding deployment", async (t) => {
  const browser = setup(t);
  const first = browser.speed.startSpeedDeploy();
  browser.switchAccount();
  resetCloudflareAccountData();
  Object.assign(state, { activeCloudflareAccountId: "credential-alpha", zones: [zoneA], speedForm: { ...formA }, speedStep: "deploy" });
  const duplicate = browser.speed.startSpeedDeploy();
  await flush();
  assert.equal(browser.requests.length, 1);
  browser.requests[0].reply({ deployment: {} });
  await Promise.all([first, duplicate]);
  assert.deepEqual(state.speedAcceleratedDomains, []);
});

test("speed: same-account old deployment cannot release the current different-target deployment", async (t) => {
  const browser = setup(t);
  const old = browser.speed.startSpeedDeploy();
  browser.speed.backToSpeedConfig();
  state.speedForm = { ...formB };
  state.speedStep = "deploy";
  const current = browser.speed.startSpeedDeploy();
  browser.requests[0].reply({ deployment: {} });
  await old;
  assert.equal(state.speedDeploying, true);
  assert.equal(state.speedProgress, 0);
  browser.requests[1].reply({ deployment: {} });
  await current;
  assert.equal(state.speedAcceleratedDomains[0].accessDomain, formB.accessDomain);
});

test("speed: close and reopen isolate same-account domain inventory responses", async (t) => {
  const browser = setup(t);
  const old = browser.speed.refreshSpeedDomainsDialog();
  browser.speed.closeSpeedDomainsDialog();
  browser.speed.openSpeedDomainsDialog();
  await flush();
  browser.requests[0].reply(domains("old.alpha.test"));
  await old;
  assert.equal(state.speedDomainsLoading, true);
  assert.deepEqual(state.speedAcceleratedDomains, []);
  browser.requests[1].reply(domains("current.alpha.test"));
  await flush();
  assert.equal(state.speedAcceleratedDomains[0].accessDomain, "current.alpha.test");
  assert.equal(state.speedDomainsLoading, false);
});

test("speed: reversed inventory refreshes keep the newest list", async (t) => {
  const browser = setup(t);
  const old = browser.speed.refreshSpeedDomainsDialog();
  const current = browser.speed.refreshSpeedDomainsDialog();
  browser.requests[1].reply(domains("new.alpha.test"));
  await current;
  browser.requests[0].reply(domains("old.alpha.test"));
  await old;
  assert.equal(state.speedAcceleratedDomains[0].accessDomain, "new.alpha.test");
});

test("speed: loading inventory removes old delete targets and refuses their queued actions", async (t) => {
  const browser = setup(t);
  state.speedAcceleratedDomains = [{ id: "old", accessDomain: formA.accessDomain, zoneId: zoneA.id }];
  const pending = browser.speed.refreshSpeedDomainsDialog();
  browser.speed.requestDeleteSpeedDomain("old");
  const removing = browser.speed.confirmDeleteSpeedDomain();
  await flush();
  assert.equal(state.speedDomainDeleteId, "");
  assert.equal(browser.requests.length, 1);
  assert.deepEqual(state.speedAcceleratedDomains, []);
  browser.requests[0].reply(domains());
  await Promise.all([pending, removing]);
});

test("speed: refresh and duplicate delete cannot overtake a write or its confirmation read", async (t) => {
  const browser = setup(t);
  state.speedAcceleratedDomains = [{ id: "domain", accessDomain: formA.accessDomain, zoneId: zoneA.id }];
  browser.speed.requestDeleteSpeedDomain("domain");
  const pending = browser.speed.confirmDeleteSpeedDomain();
  const refreshing = browser.speed.refreshSpeedDomainsDialog();
  const duplicate = browser.speed.confirmDeleteSpeedDomain();
  await flush();
  assert.equal(browser.requests.length, 1);
  assert.equal(browser.requests[0].options.method, "DELETE");
  browser.requests[0].reply({ success: true });
  await flush();
  assert.equal(browser.requests.length, 2);
  assert.equal(state.speedDomainsLoading, true);
  await browser.speed.refreshSpeedDomainsDialog();
  assert.equal(browser.requests.length, 2);
  browser.requests[1].reply({ speed: { domains: [] } });
  await Promise.all([pending, refreshing, duplicate]);
  assert.equal(state.speedDomainsLoading, false);
  assert.deepEqual(state.speedAcceleratedDomains, []);
  assert.match(state.speedNotice, /已删除/);
});

test("speed: an old delete cannot refresh or modify a reopened dialog", async (t) => {
  const browser = setup(t);
  state.speedAcceleratedDomains = [{ id: "domain", accessDomain: formA.accessDomain, zoneId: zoneA.id }];
  browser.speed.requestDeleteSpeedDomain("domain");
  const old = browser.speed.confirmDeleteSpeedDomain();
  browser.speed.closeSpeedDomainsDialog();
  browser.speed.openSpeedDomainsDialog();
  await flush();
  browser.requests[0].reply({ success: true });
  await flush();
  assert.equal(browser.requests.length, 2);
  await old;
  assert.equal(state.speedDomainsLoading, true);
  browser.requests[1].reply(domains("current.alpha.test"));
  await flush();
  assert.equal(state.speedAcceleratedDomains[0].accessDomain, "current.alpha.test");
  assert.equal(state.speedNotice, "");
});

test("speed: notice timers cannot clear a newer identical message or a different account", async (t) => {
  const browser = setup(t);
  browser.fields.set("optimizedDomain", "");
  browser.speed.submitSpeedConfig(event);
  const first = browser.timers.at(-1);
  browser.speed.submitSpeedConfig(event);
  first.callback();
  assert.match(state.speedNotice, /自己信任/);
  const second = browser.timers.at(-1);
  browser.switchAccount();
  state.speedNotice = "请输入自己信任的优选域名";
  second.callback();
  assert.match(state.speedNotice, /自己信任/);
});

test("history: reversed filter reads preserve the newest entries and filters", async (t) => {
  const browser = setup(t);
  const first = browser.history.changeOperationHistoryFilter({ target: { dataset: { historyFilter: "module" }, value: "dns" } });
  const second = browser.history.changeOperationHistoryFilter({ target: { dataset: { historyFilter: "module" }, value: "workers" } });
  browser.requests[1].reply(history("workers"));
  await second;
  browser.requests[0].reply(history("dns"));
  await first;
  assert.deepEqual(state.operationHistory, [{ id: "workers" }]);
  assert.deepEqual(state.operationHistoryFilters.modules, ["workers"]);
  assert.equal(browser.requests[1].url.searchParams.get("module"), "workers");
});

test("history: clear remains exclusive through its reload and refuses filter mutation", async (t) => {
  const browser = setup(t);
  state.operationHistory = [{ id: "before" }];
  const clearing = browser.history.clearOperationHistory();
  const reading = browser.history.loadOperationHistory();
  const duplicate = browser.history.clearOperationHistory();
  const filtering = browser.history.changeOperationHistoryFilter({ target: { dataset: { historyFilter: "module" }, value: "workers" } });
  await flush();
  assert.equal(browser.requests.length, 1);
  assert.equal(state.operationHistoryModule, "");
  browser.requests[0].reply({ history: { deleted: 1 } });
  await flush();
  assert.equal(browser.requests.length, 2);
  assert.equal(state.operationHistoryLoading, true);
  assert.deepEqual(state.operationHistory, []);
  await browser.history.loadOperationHistory();
  assert.equal(browser.requests.length, 2);
  browser.requests[1].reply(history("after"));
  await Promise.all([clearing, reading, duplicate, filtering]);
  assert.equal(state.operationHistoryLoading, false);
  assert.deepEqual(state.operationHistory, [{ id: "after" }]);
  assert.match(state.operationHistoryNotice, /已清空 1/);
});

test("history: an old-account clear cannot fetch or clear the new account's history", async (t) => {
  const browser = setup(t);
  const clearing = browser.history.clearOperationHistory();
  browser.switchAccount({ session: true });
  state.operationHistory = [{ id: "new session" }];
  state.operationHistoryNotice = "new notice";
  browser.requests[0].reply({ history: { deleted: 3 } });
  await flush();
  assert.equal(browser.requests.length, 1);
  await clearing;
  assert.deepEqual(state.operationHistory, [{ id: "new session" }]);
  assert.equal(state.operationHistoryNotice, "new notice");
});

test("history: clear is refused while a history read is pending", async (t) => {
  const browser = setup(t);
  const loading = browser.history.loadOperationHistory();
  const clearing = browser.history.clearOperationHistory();
  await flush();
  assert.equal(browser.requests.length, 1);
  browser.requests[0].reply(history("read"));
  await Promise.all([loading, clearing]);
});

test("speed: leaving and reentering the section invalidates old progress and completion", async (t) => {
  const browser = setup(t);
  browser.navigation.openMainSection("speed");
  state.speedForm = { ...formA };
  state.speedStep = "deploy";
  const old = browser.speed.startSpeedDeploy();
  const timers = browser.timers.filter((timer) => timer.delay < 1000);
  browser.navigation.openMainSection("history");
  browser.navigation.openMainSection("speed");
  for (const timer of timers) timer.callback();
  browser.requests[0].reply({ deployment: {} });
  await old;
  assert.equal(state.speedStep, "domains");
  assert.equal(state.speedProgress, 0);
  assert.equal(state.speedDeploying, false);
  assert.deepEqual(state.speedAcceleratedDomains, []);
});

test("speed: an old-account inventory cannot release the new account's loading state", async (t) => {
  const browser = setup(t);
  const old = browser.speed.refreshSpeedDomainsDialog();
  browser.switchAccount();
  const current = browser.speed.refreshSpeedDomainsDialog();
  browser.requests[0].reply(domains("old.alpha.test"));
  await old;
  assert.equal(state.speedDomainsLoading, true);
  assert.deepEqual(state.speedAcceleratedDomains, []);
  browser.requests[1].reply(domains("new.beta.test"));
  await current;
  assert.equal(state.speedAcceleratedDomains[0].accessDomain, "new.beta.test");
  assert.equal(state.speedAcceleratedDomains[0].zoneId, zoneB.id);
});

test("speed: deployment and deletion of the same domain retain one write owner", async (t) => {
  const browser = setup(t);
  const deploy = browser.speed.startSpeedDeploy();
  state.speedAcceleratedDomains = [{ id: "domain", accessDomain: formA.accessDomain, zoneId: zoneA.id }];
  browser.speed.requestDeleteSpeedDomain("domain");
  await browser.speed.confirmDeleteSpeedDomain();
  assert.equal(browser.requests.length, 1);
  browser.requests[0].reply({ deployment: {} });
  await deploy;
  const domainId = state.speedAcceleratedDomains[0].id;
  browser.speed.requestDeleteSpeedDomain(domainId);
  const removing = browser.speed.confirmDeleteSpeedDomain();
  await browser.speed.startSpeedDeploy();
  assert.equal(browser.requests.length, 2);
  assert.equal(browser.requests[1].options.method, "DELETE");
  browser.requests[1].reply({ success: true });
  await flush();
  browser.requests[2].reply({ speed: { domains: [] } });
  await removing;
});

test("history: leaving and returning to the section invalidates its former read", async (t) => {
  const browser = setup(t);
  browser.navigation.openMainSection("history");
  const old = browser.history.loadOperationHistory();
  browser.navigation.openMainSection("speed");
  browser.navigation.openMainSection("history");
  const current = browser.history.loadOperationHistory();
  browser.requests[0].reply(history("old view"));
  await old;
  assert.equal(state.operationHistoryLoading, true);
  assert.deepEqual(state.operationHistory, []);
  browser.requests[1].reply(history("current view"));
  await current;
  assert.deepEqual(state.operationHistory, [{ id: "current view" }]);
});

test("history: an old-section clear cannot reload the reentered section", async (t) => {
  const browser = setup(t);
  browser.navigation.openMainSection("history");
  const old = browser.history.clearOperationHistory();
  browser.navigation.openMainSection("speed");
  browser.navigation.openMainSection("history");
  browser.requests[0].reply({ history: { deleted: 1 } });
  await flush();
  assert.equal(browser.requests.length, 1);
  await old;
  assert.equal(state.operationHistoryLoading, false);
  assert.equal(state.operationHistoryNotice, "");
});
