import assert from "node:assert/strict";
import test from "node:test";

import { createAutomationActions } from "../public/js/actions/automation-actions.js";
import { createDnsActions } from "../public/js/actions/dns-actions.js";
import { createDomainActions } from "../public/js/actions/domain-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

const submitEvent = { preventDefault() {} };
const zones = [{ id: "zone-a", name: "alpha.test" }, { id: "zone-b", name: "beta.test" }];

function setup(t, section = "dns") {
  const original = { ...state };
  t.after(() => Object.assign(state, original));
  resetCloudflareAccountData();
  Object.assign(state, {
    activeCloudflareAccountId: "credential-a", csrfToken: "session-a", connected: true,
    sessionAuthenticated: true, selectingCloudflareAccount: false,
    zones: [...zones], selectedZone: zones[0], view: "zone", mainSection: "domain",
    zoneSection: section, loadingZones: false, loadingDns: false,
  });
  const fields = new Map([
    ["name", "@"], ["type", "A"], ["content", "192.0.2.1"], ["ttl", "1"],
    ["records", "A @ 192.0.2.1"], ["domain", "new.test"],
  ]);
  const requests = [];
  const globals = {
    document: { querySelector() { return { fields, get value() { return fields.get("domain"); }, scrollIntoView() {} }; } },
    FormData: class { constructor(form) { this.fields = form?.fields || fields; } get(name) { return this.fields.get(name) ?? null; } },
    window: { confirm: () => true },
    location: { hash: "", pathname: "/" },
    history: { replaceState() {} },
    fetch(path, options = {}) {
      let resolve;
      let reject;
      const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
      requests.push({
        path, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null,
        reply(body) { resolve(Response.json(body)); }, fail(message = "old failure") { reject(new Error(message)); },
      });
      return promise;
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  let renders = 0;
  const renderApp = () => { renders += 1; };
  return {
    dns: createDnsActions({ renderApp }), automation: createAutomationActions({ renderApp }),
    domains: createDomainActions({ renderApp, loadZoneSectionData: async () => {}, showNotice() {} }),
    fields, requests, get renders() { return renders; },
  };
}

function records(name) { return { records: [{ id: `record-${name}`, name: `${name}.test`, type: "A", content: "192.0.2.1", ttl: 1, priority: null }] }; }
function automation(name, minify = { html: true, css: true, js: true }) {
  return { automation: { zone: { id: `zone-${name}`, name: `${name}.test` }, settings: { minify: { value: minify } } } };
}
function selectZone(zone) { state.selectedZone = zone; state.zoneViewGeneration = (state.zoneViewGeneration || 0) + 1; }
function selectAutomation() { Object.assign(state, { mainSection: "automation", view: "domains", automationZoneId: "zone-a" }); }
async function flush() { await new Promise((resolve) => setImmediate(resolve)); }
async function primeDns(browser) {
  const load = browser.dns.loadDnsRecords();
  browser.requests[0].reply(records("a"));
  await load;
  browser.requests.splice(0);
}

for (const outcome of ["success", "failure"]) {
  test(`DNS ${outcome} from the previous zone cannot replace or unlock its current request`, async (t) => {
    const { dns, requests } = setup(t);
    const first = dns.loadDnsRecords();
    selectZone(zones[1]);
    const second = dns.loadDnsRecords();
    if (outcome === "success") requests[0].reply(records("a")); else requests[0].fail();
    await first;
    assert.deepEqual(state.dnsRecords, []);
    assert.equal(state.loadingDns, true);
    assert.equal(state.dnsError, "");
    requests[1].reply(records("b"));
    await second;
    assert.equal(state.dnsRecords[0].id, "record-b");
    assert.equal(state.loadingDns, false);
  });

  test(`the latest DNS refresh retains ownership after an older ${outcome}`, async (t) => {
    const { dns, requests } = setup(t);
    const first = dns.loadDnsRecords();
    const second = dns.loadDnsRecords();
    if (outcome === "success") requests[0].reply(records("a")); else requests[0].fail();
    await first;
    assert.equal(state.loadingDns, true);
    assert.equal(state.dnsError, "");
    assert.deepEqual(state.dnsRecords, []);
    requests[1].reply(records("new"));
    await second;
    assert.equal(state.dnsRecords[0].id, "record-new");
  });
}

test("DNS loading removes old rows and rejects queued edits and deletions", async (t) => {
  const { dns, requests } = setup(t);
  state.dnsRecords = records("a").records;
  state.selectedDnsRecordIds = ["record-a"];
  const load = dns.loadDnsRecords();
  assert.deepEqual(state.dnsRecords, []);
  dns.editDnsRecord("record-a");
  await dns.deleteDnsRecord("record-a");
  await dns.deleteSelectedDnsRecords();
  assert.equal(requests.length, 1);
  assert.equal(state.dnsForm.id, "");
  requests[0].reply(records("a"));
  await load;
});

test("DNS requests are invalidated by account reset even when the same selections return", async (t) => {
  const { dns, requests } = setup(t);
  const old = dns.loadDnsRecords();
  resetCloudflareAccountData();
  Object.assign(state, { selectedZone: zones[0], activeCloudflareAccountId: "credential-a", csrfToken: "session-a" });
  requests[0].reply(records("old"));
  await old;
  assert.deepEqual(state.dnsRecords, []);
});

for (const method of ["saveDnsRecord", "submitDnsBulk", "deleteSelectedDnsRecords", "deleteDnsRecord"]) {
  test(`${method} cannot send another DNS write or refresh while its write is pending`, async (t) => {
    const browser = setup(t);
    const { dns, requests } = browser;
    await primeDns(browser);
    state.dnsRecords = records("a").records;
    state.selectedDnsRecordIds = ["record-a"];
    const argument = method === "deleteDnsRecord" ? "record-a" : submitEvent;
    const first = dns[method](argument);
    const duplicate = dns[method](argument);
    const refresh = dns.loadDnsRecords();
    assert.equal(requests.length, 1);
    await Promise.all([duplicate, refresh]);
    requests[0].reply({ record: { id: "created" }, records: [{ id: "created" }] });
    await flush();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].path, "/api/zones/zone-a/dns-records");
    requests[1].reply(records("a"));
    await first;
    assert.equal(state.savingDns, false);
    assert.equal(state.savingDnsBulk, false);
    assert.equal(state.deletingDnsBulk, false);
  });
}

test("an earlier zone's completed DNS write cannot reset or refresh the new form", async (t) => {
  const browser = setup(t);
  const { dns, requests } = browser;
  await primeDns(browser);
  const save = dns.saveDnsRecord(submitEvent);
  selectZone(zones[1]);
  state.savingDns = false;
  dns.openCreateDnsForm();
  state.dnsForm.name = "new beta draft";
  requests[0].reply({ record: { id: "old-created" } });
  await flush();
  assert.equal(requests.length, 1);
  await save;
  assert.equal(state.dnsForm.name, "new beta draft");
  assert.equal(state.dnsFormOpen, true);
  assert.equal(state.notice, "");
});

for (const outcome of ["success", "failure"]) {
  test(`old account zone-list ${outcome} cannot enter the new account or release its loading`, async (t) => {
    const { domains, requests } = setup(t);
    state.view = "domains";
    const first = domains.loadZones();
    resetCloudflareAccountData();
    state.activeCloudflareAccountId = "credential-b";
    const second = domains.loadZones();
    if (outcome === "success") requests[0].reply({ zones: [zones[0]] }); else requests[0].fail();
    await first;
    assert.deepEqual(state.zones, []);
    assert.equal(state.loadingZones, true);
    assert.equal(state.zoneError, "");
    requests[1].reply({ zones: [zones[1]] });
    await second;
    assert.deepEqual(state.zones, [zones[1]]);
    assert.equal(state.loadingZones, false);
  });
}

test("the latest zone-list request wins within the same account", async (t) => {
  const { domains, requests } = setup(t);
  const first = domains.loadZones();
  const second = domains.loadZones();
  requests[1].reply({ zones: [zones[1]] });
  await second;
  requests[0].reply({ zones: [zones[0]] });
  await first;
  assert.deepEqual(state.zones, [zones[1]]);
});

test("adding a domain rejects duplicate submits and cannot refresh after account reset", async (t) => {
  const { domains, requests } = setup(t);
  const first = domains.addDomain(submitEvent);
  const duplicate = domains.addDomain(submitEvent);
  assert.equal(requests.length, 1);
  await duplicate;
  resetCloudflareAccountData();
  state.activeCloudflareAccountId = "credential-b";
  state.domainDraft = "beta draft";
  requests[0].reply({ zone: { id: "zone-new", name: "new.test" } });
  await first;
  assert.equal(requests.length, 1);
  assert.equal(state.domainDraft, "beta draft");
  assert.equal(state.notice, "");
});

test("DNS actions require data loaded for the current zone and reject submits after a failed load", async (t) => {
  const browser = setup(t);
  const { dns, requests } = browser;
  await dns.saveDnsRecord(submitEvent);
  assert.equal(requests.length, 0);
  await primeDns(browser);
  selectZone(zones[1]);
  await dns.saveDnsRecord(submitEvent);
  assert.equal(requests.length, 0);
  const load = dns.loadDnsRecords();
  requests[0].fail("unavailable");
  await load;
  await dns.saveDnsRecord(submitEvent);
  assert.equal(requests.length, 1);
});

test("a domain add that finishes after navigation cannot clear a new draft or refresh another zone", async (t) => {
  const { domains, requests } = setup(t);
  state.view = "domains";
  const add = domains.addDomain(submitEvent);
  domains.openMainSection("automation");
  state.domainDraft = "later draft";
  requests[0].reply({ zone: { id: "zone-created", name: "new.test" } });
  await flush();
  assert.equal(requests.length, 1);
  await add;
  assert.equal(state.domainDraft, "later draft");
  assert.equal(state.notice, "");
  assert.equal(state.addingDomain, false);
});

for (const outcome of ["success", "failure"]) {
  test(`automation ${outcome} for an earlier zone cannot replace the current load`, async (t) => {
    const { automation: actions, requests } = setup(t);
    selectAutomation();
    const first = actions.loadAutomationState();
    const second = actions.changeAutomationZone({ target: { value: "zone-b" } });
    if (outcome === "success") requests[0].reply(automation("a")); else requests[0].fail();
    await first;
    assert.equal(state.automationState, null);
    assert.equal(state.automationLoading, true);
    assert.equal(state.automationNotice, "");
    requests[1].reply(automation("b"));
    await second;
    assert.equal(state.automationState.zone.id, "zone-b");
    assert.equal(state.automationLoading, false);
  });
}

test("late automation data cannot change other minify settings in the current zone's PATCH", async (t) => {
  const { automation: actions, requests } = setup(t);
  selectAutomation();
  const first = actions.loadAutomationState();
  const second = actions.changeAutomationZone({ target: { value: "zone-b" } });
  requests[1].reply(automation("b"));
  await second;
  requests[0].reply(automation("a", { html: false, css: false, js: true }));
  await first;
  const saving = actions.toggleAutomationMinify({ currentTarget: { dataset: { automationMinify: "js" } } });
  assert.equal(requests[2].path, "/api/zones/zone-b/automation");
  assert.deepEqual(requests[2].body, { minify: { html: true, css: true, js: false } });
  requests[2].reply(automation("b", requests[2].body.minify));
  await saving;
});

test("automation controls cannot write while their selected zone is loading", async (t) => {
  const { automation: actions, requests } = setup(t);
  selectAutomation();
  const load = actions.loadAutomationState();
  state.automationPreset = "security";
  const preset = actions.applyAutomationPreset();
  const setting = actions.updateAutomationSetting({ currentTarget: { dataset: { automationSetting: "ssl" }, value: "strict" } });
  assert.equal(requests.length, 1);
  await Promise.all([preset, setting]);
  requests[0].reply(automation("a"));
  await load;
});

test("automation settings and presets share a write lock and reject refresh takeover", async (t) => {
  const { automation: actions, requests } = setup(t);
  selectAutomation();
  const load = actions.loadAutomationState();
  requests[0].reply(automation("a"));
  await load;
  const saving = actions.toggleAutomationMinify({ currentTarget: { dataset: { automationMinify: "js" } } });
  state.automationPreset = "security";
  const preset = actions.applyAutomationPreset();
  const refresh = actions.loadAutomationState();
  assert.equal(requests.length, 2);
  await Promise.all([preset, refresh]);
  assert.equal(state.automationPendingKey, "minify");
  requests[1].reply(automation("a"));
  await saving;
  assert.equal(state.automationPendingKey, "");
});

test("a previous automation write cannot replace or unlock a new zone's write", async (t) => {
  const { automation: actions, requests } = setup(t);
  selectAutomation();
  const load = actions.loadAutomationState();
  requests[0].reply(automation("a"));
  await load;
  const first = actions.toggleAutomationMinify({ currentTarget: { dataset: { automationMinify: "js" } } });
  const change = actions.changeAutomationZone({ target: { value: "zone-b" } });
  requests[2].reply(automation("b"));
  await change;
  const second = actions.updateAutomationSetting({ currentTarget: { dataset: { automationSetting: "ssl" }, value: "strict" } });
  assert.equal(requests.length, 4);
  requests[1].reply(automation("a"));
  await first;
  assert.equal(state.automationState.zone.id, "zone-b");
  assert.equal(state.automationPendingKey, "ssl");
  assert.equal(state.automationNotice, "");
  requests[3].reply(automation("b"));
  await second;
  assert.equal(state.automationPendingKey, "");
});

test("automation account reset invalidates pending requests even after returning to the same zone", async (t) => {
  const { automation: actions, requests } = setup(t);
  selectAutomation();
  const first = actions.loadAutomationState();
  resetCloudflareAccountData();
  Object.assign(state, { activeCloudflareAccountId: "credential-a", csrfToken: "session-a", zones: [...zones] });
  selectAutomation();
  const second = actions.loadAutomationState();
  requests[1].reply(automation("b"));
  await second;
  requests[0].reply(automation("old"));
  await first;
  assert.equal(state.automationState.zone.id, "zone-b");
});

test("leaving automation and returning to the same zone invalidates its previous load", async (t) => {
  const { automation: actions, domains, requests } = setup(t);
  selectAutomation();
  const first = actions.loadAutomationState();
  domains.openMainSection("history");
  domains.openMainSection("automation");
  const second = actions.ensureAutomationLoaded();
  assert.equal(requests.length, 2);
  requests[0].reply(automation("old"));
  await first;
  assert.equal(state.automationState, null);
  assert.equal(state.automationLoading, true);
  requests[1].reply(automation("a"));
  await second;
  assert.equal(state.automationState.zone.id, "zone-a");
});

test("returning to a loaded automation section refreshes its scope and permits normal saves", async (t) => {
  const { automation: actions, domains, requests } = setup(t);
  selectAutomation();
  const first = actions.loadAutomationState();
  requests[0].reply(automation("a"));
  await first;
  domains.openMainSection("history");
  domains.openMainSection("automation");
  const second = actions.ensureAutomationLoaded();
  assert.equal(requests.length, 2);
  requests[1].reply(automation("a"));
  await second;
  const save = actions.toggleAutomationMinify({ currentTarget: { dataset: { automationMinify: "js" } } });
  assert.equal(requests.length, 3);
  requests[2].reply(automation("a"));
  await save;
  assert.equal(state.automationPendingKey, "");
});
