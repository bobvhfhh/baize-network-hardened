import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { createWorkersActions } from "../public/js/actions/workers-actions.js";
import { state } from "../public/js/state.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";
import { renderWorkersView } from "../public/js/views/workers-view.js";

const accountId = "1".repeat(32);
const resourceId = "2".repeat(32);
const submit = { preventDefault() {} };

function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
}

function setup(t, section, detail) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  const fields = new Map();
  const app = { innerHTML: "" };
  const requests = [];
  let onRender = () => {};
  replaceGlobal(t, "document", { querySelector(selector) { return selector === "#app" ? app : { fields }; } });
  replaceGlobal(t, "FormData", class {
    constructor(form) { this.fields = new Map(form?.fields || []); }
    get(name) { return this.fields.get(name) ?? null; }
  });
  replaceGlobal(t, "fetch", async (path, options = {}) => {
    requests.push({ path, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (String(path).includes("/detail?")) return Response.json({ resource: detail });
    return Response.json({ result: {}, schedules: [], secret: { name: "TEST_SECRET", type: "secret_text" } });
  });
  Object.assign(state, {
    mainSection: section, view: "domains", activeCloudflareAccountId: "panel-a", csrfToken: "session-a",
    developerResourceType: section, developerResourceLoadedType: section,
    developerResourceAccountId: accountId, developerResourceAccounts: [{ id: accountId }],
    developerResourceActiveId: resourceId, developerResourceDetail: detail, developerResourceItems: [],
    developerResourceLoading: false, developerResourceDetailLoading: false, developerResourceDetailNotice: "",
    developerResourceTunnelToken: null, developerResourceNotice: "", workerTemplateNotice: "",
    workersModal: "edit", workersActiveName: "existing-worker", workersActiveTab: "domain",
    workersAccountId: accountId, workersAccounts: [{ id: accountId }], workersLoaded: true, workersLoading: false,
    workersLoadingDetail: false, workersPendingKey: "", workersNotice: "", workersSaving: false,
    workersActiveDetail: detail, workersDomains: [], workersList: [], workersRoutes: [], workersRoutesLoading: false,
  });
  const renderApp = () => {
    if (section === "workers") renderWorkersView();
    else renderDeveloperResourcesView();
    onRender();
  };
  const actions = section === "workers"
    ? createWorkersActions({ renderApp })
    : createDeveloperResourcesActions({ renderApp });
  renderApp();
  return { actions, fields, app, requests, onRender(callback) { onRender = callback; } };
}

function tunnel(config = { ingress: [] }, configSrc = "cloudflare", source = "cloudflare") {
  return { type: "tunnels", id: resourceId, item: { configSrc },
    extras: { configuration: config === null ? null : { config, source } }, warnings: [] };
}

function worker(schedules = []) {
  return { worker: { name: "existing-worker" }, schedules, subdomain: { enabled: false, previewsEnabled: false }, settings: { bindings: [] },
    secrets: [], domains: [], queues: [], deployments: [] };
}

for (const [label, subdomain] of [
  ["missing status", null],
  ["missing enabled", {}],
  ["string status", { enabled: "false" }],
]) {
  test(`Worker subdomain ${label} is shown as unknown and cannot be toggled`, (t) => {
    const detail = worker();
    detail.subdomain = subdomain;
    const { app } = setup(t, "workers", detail);
    const toggle = app.innerHTML.match(/<input id="worker-subdomain-toggle"[^>]*>/)?.[0];
    assert.ok(toggle);
    assert.match(toggle, /disabled/);
    assert.doesNotMatch(toggle, /\schecked(?:\s|\/?\s*>)/);
    assert.match(app.innerHTML, /状态未知/);
    assert.match(app.innerHTML, /重新加载/);
  });
}

for (const [enabled, status] of [[false, "已禁用"], [true, "已启用"]]) {
  test(`Worker subdomain ${status} remains rendered from confirmed boolean status`, (t) => {
    const detail = worker();
    detail.subdomain = { enabled };
    const { app } = setup(t, "workers", detail);
    const toggle = app.innerHTML.match(/<input id="worker-subdomain-toggle"[^>]*>/)?.[0];
    assert.ok(toggle);
    assert.equal(/\schecked(?:\s|\/?\s*>)/.test(toggle), enabled);
    assert.equal(/\sdisabled(?:\s|\/?\s*>)/.test(toggle), false);
    assert.match(app.innerHTML, new RegExp(status));

    state.workersPendingKey = "subdomain";
    renderWorkersView();
    const pendingToggle = app.innerHTML.match(/<input id="worker-subdomain-toggle"[^>]*>/)?.[0];
    assert.ok(pendingToggle);
    assert.match(pendingToggle, /disabled/);
    assert.equal(/\schecked(?:\s|\/?\s*>)/.test(pendingToggle), enabled);
  });
}

for (const [name, detail] of [
  ["failed remote read", tunnel(null)],
  ["local connector configuration", tunnel({ ingress: [] }, "local")],
  ["local response source", tunnel({ ingress: [] }, "cloudflare", "local")],
  ["unknown configuration source", tunnel({ ingress: [] }, "unknown")],
  ["missing ingress", tunnel({ warp_routing: { enabled: true } })],
  ["malformed config", tunnel([])],
  ["missing detail", null],
]) {
  test(`Tunnel ${name} cannot turn an unavailable read into a replacement write`, async (t) => {
    const { actions, fields, app, requests } = setup(t, "tunnels", detail);
    if (detail) {
      assert.match(app.innerHTML, /<textarea name="config" disabled>/);
      assert.match(app.innerHTML, /type="submit" disabled>保存配置/);
      if (!detail.extras?.configuration?.config) assert.doesNotMatch(app.innerHTML, /&quot;ingress&quot;:\s*\[\]/);
    }
    // An action call still refuses a manually supplied draft after the failed read.
    fields.set("config", '{"ingress":[]}');
    await actions.submitTunnelConfiguration(submit);
    assert.equal(requests.length, 0);
    assert.match(state.developerResourceDetailNotice, /cloudflared|尚未成功读取/);
  });
}

for (const config of [
  { ingress: [], warp_routing: { enabled: true } },
  { ingress: [{ hostname: "private.example.test", service: "http://private-origin:8080" },
    { service: "http_status:404" }], warp_routing: { enabled: true }, future_option: { keep: true } },
]) {
  test(`Tunnel loaded ${config.ingress.length ? "nonempty" : "empty"} configuration saves exact loaded fields`, async (t) => {
    const { actions, fields, app, requests, onRender } = setup(t, "tunnels", tunnel(config));
    assert.match(app.innerHTML, /<textarea name="config" >/);
    assert.doesNotMatch(app.innerHTML, /type="submit" disabled>保存配置/);
    fields.set("config", JSON.stringify(config));
    onRender(() => fields.clear());
    await actions.submitTunnelConfiguration(submit);
    assert.deepEqual(requests.find(({ method }) => method === "PUT")?.body, { accountId, config });
  });
}

test("an unavailable Tunnel configuration keeps its independent token read available", async (t) => {
  const { actions, requests } = setup(t, "tunnels", tunnel(null));
  await actions.loadTunnelToken();
  assert.equal(requests.length, 1);
  assert.match(requests[0].path, /\/token\?accountId=/);
});

for (const schedules of [null, undefined, {}, "unavailable"]) {
  test(`Worker unavailable Cron ${String(schedules)} cannot become an empty replacement`, async (t) => {
    const detail = worker();
    detail.schedules = schedules;
    const { actions, fields, app, requests } = setup(t, "workers", detail);
    assert.match(app.innerHTML, /name="schedules"[^>]*disabled/);
    assert.match(app.innerHTML, /type="submit" disabled>保存 Cron/);
    fields.set("schedules", "");
    await actions.submitWorkerSchedules(submit);
    assert.equal(requests.length, 0);
    assert.match(state.workersNotice, /尚未成功读取/);
  });
}

for (const schedules of [[], [{ cron: "*/5 * * * *" }]]) {
  test(`Worker successfully loaded ${schedules.length ? "nonempty" : "empty"} Cron remains editable`, async (t) => {
    const { actions, fields, app, requests, onRender } = setup(t, "workers", worker(schedules));
    assert.doesNotMatch(app.innerHTML, /name="schedules"[^>]*disabled/);
    fields.set("schedules", schedules.map(({ cron }) => cron).join("\n"));
    onRender(() => fields.clear());
    await actions.submitWorkerSchedules(submit);
    assert.deepEqual(requests[0].body, { accountId, schedules: schedules.map(({ cron }) => cron) });
  });
}

for (const [name, value, encoding] of [
  ["ordinary masked text", "  ordinary secret with spaces  ", ""],
  ["multiline JSON string", "first\nsecond\r\nthird\r", "json"],
  ["JSON escape characters", ' quote:" backslash:\\ tab:\t NUL:\0 ', "json"],
]) {
  test(`Worker Secret ${name} is captured before render and never copied into state or HTML`, async (t) => {
    const { actions, fields, app, requests, onRender } = setup(t, "workers", worker());
    assert.match(app.innerHTML, /id="worker-secret-value"[^>]*type="password"/);
    assert.match(app.innerHTML, /name="valueEncoding"/);
    const encoded = encoding === "json" ? JSON.stringify(value) : value;
    fields.set("name", "TEST_SECRET");
    fields.set("value", encoded);
    fields.set("valueEncoding", encoding);
    onRender(() => fields.clear());
    await actions.submitWorkerSecret(submit);
    assert.deepEqual(requests[0].body, { accountId, name: "TEST_SECRET", value });
    assert.doesNotMatch(app.innerHTML, /first|ordinary secret|backslash/);
    assert.equal(JSON.stringify(state).includes(encoded), false);
  });
}

for (const [encoding, value] of [
  ["json", '"unfinished'], ["json", "null"], ["json", "123"], ["json", '["secret"]'],
  ["json", '{"value":"secret"}'], ["json", '"\\ud800"'], ["unsupported", "secret"],
]) {
  test(`Worker malformed Secret encoding ${encoding}:${value} produces no write or secret echo`, async (t) => {
    const { actions, fields, app, requests } = setup(t, "workers", worker());
    fields.set("name", "TEST_SECRET");
    fields.set("value", value);
    fields.set("valueEncoding", encoding);
    await actions.submitWorkerSecret(submit);
    assert.equal(requests.length, 0);
    assert.match(state.workersNotice, /Secret/);
    assert.doesNotMatch(app.innerHTML, /id="worker-secret-value"[^>]*\svalue=/);
    assert.equal(state.workersNotice.includes(value), false);
    assert.equal(state.workersPendingKey, "");
  });
}
