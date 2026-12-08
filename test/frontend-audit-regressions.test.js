import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { createWorkersActions } from "../public/js/actions/workers-actions.js";
import { resetWorkersState, state } from "../public/js/state.js";
import { renderWorkersView } from "../public/js/views/workers-view.js";

const accountId = "1".repeat(32);
const submittedScript = 'export default { fetch() { return new Response("draft <value> & retry"); } };';
const submit = { preventDefault() {} };

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
}

function decodeHtml(value) {
  return value.replaceAll("&quot;", '"').replaceAll("&#039;", "'").replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

function setup(t) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  resetWorkersState();
  Object.assign(state, {
    mainSection: "workers", view: "domains", activeCloudflareAccountId: "credential-a",
    csrfToken: "session-a", workersAccountId: accountId, workersAccounts: [{ id: accountId }],
    workersLoaded: true,
  });

  const forms = new Map();
  const app = { className: "", html: "" };
  Object.defineProperty(app, "innerHTML", {
    get() { return this.html; },
    set(html) {
      this.html = html;
      forms.clear();
      for (const match of html.matchAll(/<form\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)) {
        const fields = new Map();
        for (const input of match[2].matchAll(/<input\b([^>]*)>/g)) {
          const name = input[1].match(/\bname="([^"]+)"/)?.[1];
          if (name) fields.set(name, decodeHtml(input[1].match(/\bvalue="([^"]*)"/)?.[1] || ""));
        }
        for (const area of match[2].matchAll(/<textarea\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/textarea>/g)) {
          const name = area[1].match(/\bname="([^"]+)"/)?.[1];
          if (name) fields.set(name, decodeHtml(area[2]).replaceAll("\r\n", "\n").replaceAll("\r", "\n").replace(/^\n/, ""));
        }
        forms.set(`#${match[1]}`, { fields });
      }
    },
  });
  replaceGlobal(t, "document", { querySelector(selector) { return selector === "#app" ? app : forms.get(selector) || null; } });
  replaceGlobal(t, "FormData", class {
    constructor(form) { this.fields = new Map(form?.fields || []); }
    get(name) { return this.fields.get(name) ?? null; }
  });
  const requests = [];
  replaceGlobal(t, "fetch", (url, options = {}) => new Promise((resolve) => {
    requests.push({ url, options, reply(body, status = 200) { resolve(Response.json(body, { status })); } });
  }));
  const actions = createWorkersActions({ renderApp: renderWorkersView });
  return { actions, requests, fields(formId) { return forms.get(formId)?.fields; } };
}

test("Worker create 409 preserves the rendered name and code for a retry", async (t) => {
  const browser = setup(t);
  browser.actions.openCreateWorkerModal();
  browser.fields("#worker-create-form").set("name", "production-api");
  browser.fields("#worker-create-form").set("script", submittedScript);
  const creating = browser.actions.submitCreateWorker(submit);
  browser.requests[0].reply({ error: "同名 Worker 已存在，请更换名称。" }, 409);
  await creating;

  assert.equal(browser.fields("#worker-create-form").get("name"), "production-api");
  assert.equal(browser.fields("#worker-create-form").get("script"), submittedScript);
  assert.match(state.workersNotice, /同名 Worker 已存在/);
  assert.equal(state.workersSaving, false);

  browser.fields("#worker-create-form").set("name", "retry-api");
  const retrying = browser.actions.submitCreateWorker(submit);
  assert.deepEqual(JSON.parse(browser.requests[1].options.body), { accountId, name: "retry-api", script: submittedScript });
  browser.requests[1].reply({ error: "retry rejected" }, 503);
  await retrying;
});

test("Worker deployment failure preserves the rendered submitted code for a retry", async (t) => {
  const browser = setup(t);
  Object.assign(state, { workersModal: "edit", workersActiveName: "production-api",
    workersScript: 'export default { fetch() { return new Response("old deployment"); } };' });
  renderWorkersView();
  browser.fields("#worker-editor-form").set("script", submittedScript);
  const saving = browser.actions.submitWorkerScript(submit);
  browser.requests[0].reply({ error: "Cloudflare 暂时不可用" }, 503);
  await saving;

  assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
  assert.match(state.workersNotice, /Cloudflare 暂时不可用/);
  assert.equal(state.workersSaving, false);

  const retrying = browser.actions.submitWorkerScript(submit);
  assert.deepEqual(JSON.parse(browser.requests[1].options.body), { accountId, script: submittedScript });
  browser.requests[1].reply({ error: "retry rejected" }, 503);
  await retrying;
});

test("Worker create validation preserves the invalid name and an explicitly empty code draft", async (t) => {
  const browser = setup(t);
  browser.actions.openCreateWorkerModal();
  browser.fields("#worker-create-form").set("name", "invalid name");
  browser.fields("#worker-create-form").set("script", "");
  await browser.actions.submitCreateWorker(submit);

  assert.equal(browser.requests.length, 0);
  assert.equal(browser.fields("#worker-create-form").get("name"), "invalid name");
  assert.equal(browser.fields("#worker-create-form").get("script"), "");
  assert.match(state.workersNotice, /Worker 名称只能包含/);
});

test("loading a Worker template replaces an earlier failed creation draft", async (t) => {
  const browser = setup(t);
  browser.actions.openCreateWorkerModal();
  browser.fields("#worker-create-form").set("name", "production-api");
  browser.fields("#worker-create-form").set("script", submittedScript);
  const creating = browser.actions.submitCreateWorker(submit);
  browser.requests[0].reply({ error: "同名 Worker 已存在" }, 409);
  await creating;

  const resources = createDeveloperResourcesActions({ renderApp: renderWorkersView });
  await resources.useWorkerTemplate("json-api");
  assert.equal(browser.fields("#worker-create-form").get("name"), "");
  assert.equal(browser.fields("#worker-create-form").get("script"), `export default {
  async fetch() {
    return Response.json({ ok: true, message: 'Hello from Worker' });
  },
};`);
});

for (const draft of [`  ${submittedScript}\n// unsaved trailing spaces  `, ""]) {
  test(`Worker tab round trip preserves an unsubmitted ${draft ? "whitespace-sensitive" : "empty"} code draft`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
      workersScript: "const deployed = 1;", workersRoutes: [{ id: "route-1" }] });
    renderWorkersView();
    browser.fields("#worker-editor-form").set("script", draft);

    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "domain" } } });
    assert.equal(browser.fields("#worker-editor-form"), undefined);
    assert.equal(state.workersScriptDraft, draft);
    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "domain" } } });
    assert.equal(state.workersScriptDraft, draft);
    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });
    assert.equal(browser.fields("#worker-editor-form").get("script"), draft);
    assert.equal(browser.requests.length, 0);
  });
}

test("Worker tab changes preserve a stored draft when the editor form is absent", async (t) => {
  const browser = setup(t);
  Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
    workersLoadingDetail: true, workersScriptDraft: submittedScript, workersRoutes: [{ id: "route-1" }] });
  renderWorkersView();
  assert.equal(browser.fields("#worker-editor-form"), undefined);
  await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "domain" } } });
  await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });
  assert.equal(state.workersScriptDraft, submittedScript);
});

test("saving a Worker after a tab round trip clears its draft and renders the deployed code", async (t) => {
  const browser = setup(t);
  Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
    workersScript: "const deployed = 1;", workersRoutes: [{ id: "route-1" }] });
  renderWorkersView();
  browser.fields("#worker-editor-form").set("script", submittedScript);
  await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "domain" } } });
  await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });

  const saving = browser.actions.submitWorkerScript(submit);
  const submitted = JSON.parse(browser.requests[0].options.body);
  browser.requests[0].reply({ worker: { worker: { name: "production-api" } } });
  await new Promise((resolve) => setImmediate(resolve));
  browser.requests[1].reply({ workers: { accountId, accounts: [{ id: accountId }], workers: [{ name: "production-api" }] } });
  await saving;
  assert.deepEqual(submitted, { accountId, script: submittedScript });
  assert.equal(state.workersScriptDraft, null);
  assert.equal(state.workersScript, submittedScript);
  assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
  assert.equal(state.workersSaving, false);
});

for (const status of [200, 503]) {
  test(`Worker route request ${status} preserves edits made after returning to the code tab`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
      workersScript: "const deployed = 1;", zones: [{ id: "b".repeat(32), name: "example.com" }] });
    renderWorkersView();
    browser.fields("#worker-editor-form").set("script", "const firstDraft = 2;");
    const loading = browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "domain" } } });
    assert.equal(browser.requests.length, 1);
    assert.match(browser.requests[0].url, /\/routes\?zoneId=/);
    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });
    const latest = `  ${submittedScript}\n// latest unsaved edit  `;
    browser.fields("#worker-editor-form").set("script", latest);

    browser.requests[0].reply(status === 200 ? { routes: [{ id: "route-1" }] } : { error: "routes unavailable" }, status);
    await loading;
    assert.equal(browser.fields("#worker-editor-form").get("script"), latest);
    assert.equal(state.workersScriptDraft, latest);
    assert.equal(state.workersRoutesLoading, false);
    if (status === 503) assert.match(state.workersNotice, /routes unavailable/);
  });

  test(`Worker route request ${status} also preserves a draft when it completes before returning to code`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
      workersScript: "const deployed = 1;", zones: [{ id: "b".repeat(32), name: "example.com" }] });
    renderWorkersView();
    browser.fields("#worker-editor-form").set("script", submittedScript);
    const loading = browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "domain" } } });
    browser.requests[0].reply(status === 200 ? { routes: [] } : { error: "routes unavailable" }, status);
    await loading;
    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });
    assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
    assert.equal(state.workersScriptDraft, submittedScript);
  });

  test(`Worker subdomain request ${status} preserves code edited while the operation is pending`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "domain",
      workersScript: "const deployed = 1;", workersRoutes: [{ id: "route-1" }] });
    renderWorkersView();
    const updating = browser.actions.toggleWorkerSubdomain({ currentTarget: { checked: true } });
    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });
    browser.fields("#worker-editor-form").set("script", submittedScript);
    browser.requests[0].reply(status === 200 ? { subdomain: { enabled: true, previewsEnabled: true } }
      : { error: "subdomain unavailable" }, status);
    await updating;
    assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
    assert.equal(state.workersScriptDraft, submittedScript);
    assert.equal(state.workersPendingKey, "");
  });

  test(`Worker list request ${status} preserves code edited while the list is loading`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
      workersScript: "const deployed = 1;" });
    renderWorkersView();
    browser.fields("#worker-editor-form").set("script", "const firstDraft = 2;");
    const loading = browser.actions.loadWorkers();
    assert.equal(browser.fields("#worker-editor-form").get("script"), "const firstDraft = 2;");
    browser.fields("#worker-editor-form").set("script", "");
    browser.requests[0].reply(status === 200 ? { workers: { accountId, workers: [{ name: "production-api" }] } }
      : { error: "workers unavailable" }, status);
    await loading;
    assert.equal(browser.fields("#worker-editor-form").get("script"), "");
    assert.equal(state.workersScriptDraft, "");
    assert.equal(state.workersLoading, false);
  });

  test(`Worker domain success and list refresh ${status} preserve successive code edits`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "domain",
      workersScript: "const deployed = 1;", workersRoutes: [{ id: "route-1" }],
      zones: [{ id: "b".repeat(32), name: "example.com" }] });
    renderWorkersView();
    browser.fields("#worker-domain-form").set("hostname", "api.example.com");
    const updating = browser.actions.submitWorkerDomain(submit);
    await browser.actions.changeWorkerTab({ currentTarget: { dataset: { workerTab: "code" } } });
    browser.fields("#worker-editor-form").set("script", "const firstDraft = 2;");
    browser.requests[0].reply({ domain: { id: "domain-1", hostname: "api.example.com" } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(browser.requests.length, 2);
    assert.equal(browser.fields("#worker-editor-form").get("script"), "const firstDraft = 2;");
    browser.fields("#worker-editor-form").set("script", submittedScript);
    browser.requests[1].reply(status === 200 ? { workers: { accountId, workers: [{ name: "production-api" }] } }
      : { error: "workers unavailable" }, status);
    await updating;
    assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
    assert.equal(state.workersScriptDraft, submittedScript);
    assert.equal(state.workersPendingKey, "");
  });
}

test("a failed Worker save preserves edits made after submission", async (t) => {
  const browser = setup(t);
  Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
    workersScript: "const deployed = 1;" });
  renderWorkersView();
  browser.fields("#worker-editor-form").set("script", "const submitted = 2;");
  const saving = browser.actions.submitWorkerScript(submit);
  browser.fields("#worker-editor-form").set("script", submittedScript);
  browser.requests[0].reply({ error: "deployment unavailable" }, 503);
  await saving;
  assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
  assert.equal(state.workersScriptDraft, submittedScript);
  assert.equal(state.workersScript, "const deployed = 1;");
  assert.equal(state.workersSaving, false);
});

for (const status of [200, 503]) {
  test(`a saved Worker's follow-up list ${status} preserves a newer Worker's code draft`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
      workersScript: "const deployed = 1;" });
    renderWorkersView();
    browser.fields("#worker-editor-form").set("script", "const submitted = 2;");
    const saving = browser.actions.submitWorkerScript(submit);
    browser.requests[0].reply({ worker: { worker: { name: "production-api" } } });
    await new Promise((resolve) => setImmediate(resolve));
    const opening = browser.actions.openEditWorker("another-api");
    browser.requests[2].reply({ worker: { worker: { name: "another-api" }, script: "const another = 1;" } });
    await opening;
    browser.fields("#worker-editor-form").set("script", submittedScript);
    browser.requests[1].reply(status === 200 ? { workers: { accountId, workers: [{ name: "another-api" }] } }
      : { error: "workers unavailable" }, status);
    await saving;
    assert.equal(state.workersActiveName, "another-api");
    assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
    assert.equal(state.workersScriptDraft, submittedScript);
  });

  test(`a saved Worker's follow-up list ${status} preserves new edits after the deployment is confirmed`, async (t) => {
    const browser = setup(t);
    Object.assign(state, { workersModal: "edit", workersActiveName: "production-api", workersActiveTab: "code",
      workersScript: "const deployed = 1;" });
    renderWorkersView();
    browser.fields("#worker-editor-form").set("script", "const submitted = 2;");
    const saving = browser.actions.submitWorkerScript(submit);
    browser.requests[0].reply({ worker: { worker: { name: "production-api" } } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.workersScriptDraft, null);
    assert.equal(browser.fields("#worker-editor-form").get("script"), "const submitted = 2;");
    browser.fields("#worker-editor-form").set("script", submittedScript);
    browser.requests[1].reply(status === 200 ? { workers: { accountId, workers: [{ name: "production-api" }] } }
      : { error: "workers unavailable" }, status);
    await saving;
    assert.equal(browser.fields("#worker-editor-form").get("script"), submittedScript);
    assert.equal(state.workersScriptDraft, submittedScript);
    assert.equal(state.workersScript, "const submitted = 2;");
  });
}
