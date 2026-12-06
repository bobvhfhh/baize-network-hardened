import assert from "node:assert/strict";
import test from "node:test";

import { createWorkersActions } from "../public/js/actions/workers-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

const accountA = "1".repeat(32);
const accountB = "2".repeat(32);
const submitEvent = { preventDefault() {} };

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

function setupBrowser(t) {
  const originalState = { ...state };
  t.after(() => Object.assign(state, originalState));
  resetCloudflareAccountData();
  Object.assign(state, {
    activeCloudflareAccountId: "credential-a",
    csrfToken: "session-a",
    mainSection: "workers",
    workersAccountId: accountA,
    workersAccounts: [{ id: accountA }, { id: accountB }],
    workersLoaded: true,
    zones: [{ id: "zone-a", name: "alpha.test" }, { id: "zone-b", name: "beta.test" }],
    workersRouteZoneId: "zone-a",
    workersDomainZoneId: "zone-a",
    workersPreferredZoneId: "zone-a",
  });
  const fields = new Map([
    ["name", "config"], ["script", "new script"], ["value", "new value"],
    ["type", "plain_text"], ["schedules", "*/5 * * * *"],
    ["zoneId", "zone-a"], ["pattern", "alpha.test/*"],
    ["preferredHostname", "preferred.test"], ["hostname", "app.alpha.test"],
  ]);
  replaceGlobal(t, "document", { querySelector: () => ({ fields }) });
  replaceGlobal(t, "FormData", class {
    constructor(form) { this.fields = form.fields; }
    get(name) { return this.fields.get(name) ?? null; }
  });
  replaceGlobal(t, "window", { confirm: () => true });
  const requests = [];
  replaceGlobal(t, "fetch", (path, options = {}) => {
    let resolve;
    let reject;
    const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
    requests.push({
      url: new URL(path, "https://panel.test"), options,
      reply(payload, status = 200) { resolve(Response.json(payload, { status })); },
      fail(message = "late failure") { reject(new Error(message)); },
    });
    return promise;
  });
  let renders = 0;
  const actions = createWorkersActions({ renderApp() { renders += 1; } });
  return { actions, requests, fields, get renders() { return renders; } };
}

function detail(name, script = `${name} script`) {
  return {
    worker: { name }, script, settings: { bindings: [] }, secrets: [],
    subdomain: { enabled: false }, schedules: [], domains: [],
  };
}

function selectLoadedWorker(name) {
  state.workersModal = "edit";
  state.workersActiveName = name;
  state.workersActiveDetail = detail(name);
  state.workersScript = `${name} script`;
}

function listPayload(accountId, name) {
  return { workers: { accountId, accounts: [{ id: accountId }], workers: [{ name }] } };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("Worker A detail cannot replace B code or the identity used for B's save", async (t) => {
  const { actions, requests, fields } = setupBrowser(t);
  const loadingA = actions.openEditWorker("alpha");
  actions.closeWorkersModal();
  const loadingB = actions.openEditWorker("beta");
  requests[1].reply({ worker: detail("beta") });
  await loadingB;
  requests[0].reply({ worker: detail("alpha") });
  await loadingA;

  assert.equal(state.workersActiveName, "beta");
  assert.equal(state.workersActiveDetail.worker.name, "beta");
  assert.equal(state.workersScript, "beta script");
  fields.set("script", state.workersScript);
  const saving = actions.submitWorkerScript(submitEvent);
  assert.equal(requests[2].url.pathname, "/api/workers/beta");
  assert.equal(JSON.parse(requests[2].options.body).script, "beta script");
  requests[2].reply({ worker: { worker: { name: "beta" } } });
  await flush();
  requests[3].reply(listPayload(accountA, "beta"));
  await saving;
});

for (const outcome of ["success", "failure"]) {
  test(`closing and reopening the same Worker rejects an earlier ${outcome}`, async (t) => {
    const browser = setupBrowser(t);
    const old = browser.actions.openEditWorker("alpha");
    browser.actions.closeWorkersModal();
    const current = browser.actions.openEditWorker("alpha");
    state.workersNotice = "current modal";
    const renders = browser.renders;
    if (outcome === "success") browser.requests[0].reply({ worker: detail("alpha", "old code") });
    else browser.requests[0].fail();
    await old;
    assert.equal(state.workersLoadingDetail, true);
    assert.equal(state.workersActiveDetail, null);
    assert.equal(state.workersNotice, "current modal");
    assert.equal(browser.renders, renders);
    browser.requests[1].reply({ worker: detail("alpha", "current code") });
    await current;
    assert.equal(state.workersScript, "current code");
    assert.equal(state.workersLoadingDetail, false);
  });
}

test("Workers list accepts only the latest load for the selected Cloudflare subaccount", async (t) => {
  const { actions, requests } = setupBrowser(t);
  state.workersList = [{ name: "alpha" }];
  state.workersDomains = [{ hostname: "alpha.test" }];
  const old = actions.loadWorkers();
  const current = actions.changeWorkersAccount({ target: { value: accountB } });
  assert.deepEqual(state.workersList, []);
  assert.deepEqual(state.workersDomains, []);
  requests[0].reply(listPayload(accountA, "alpha"));
  await old;
  assert.equal(state.workersAccountId, accountB);
  assert.equal(state.workersLoading, true);
  assert.deepEqual(state.workersList, []);
  requests[1].reply(listPayload(accountB, "beta"));
  await current;
  assert.equal(state.workersAccountId, accountB);
  assert.deepEqual(state.workersList, [{ name: "beta" }]);
  assert.equal(state.workersLoading, false);
});

test("repeated list refreshes ignore both a stale result and its error/finally", async (t) => {
  const { actions, requests } = setupBrowser(t);
  const first = actions.loadWorkers();
  const second = actions.loadWorkers();
  requests[0].fail();
  await first;
  assert.equal(state.workersLoading, true);
  assert.equal(state.workersNotice, "");
  requests[1].reply(listPayload(accountA, "current"));
  await second;
  assert.deepEqual(state.workersList, [{ name: "current" }]);
});

for (const transition of ["subaccount", "credentials", "csrf", "reset"]) {
  test(`Worker requests reject responses after ${transition} changes even if the same Worker is selected`, async (t) => {
    const { actions, requests } = setupBrowser(t);
    const oldList = actions.loadWorkers();
    const oldDetail = actions.openEditWorker("alpha");
    if (transition === "subaccount") state.workersAccountId = accountB;
    if (transition === "credentials") state.activeCloudflareAccountId = "credential-b";
    if (transition === "csrf") state.csrfToken = "session-b";
    if (transition === "reset") {
      resetCloudflareAccountData();
      state.workersAccountId = accountA;
      state.workersModal = "edit";
      state.workersActiveName = "alpha";
    }
    const currentDetail = detail("alpha", "current session code");
    Object.assign(state, {
      workersActiveDetail: currentDetail, workersScript: currentDetail.script,
      workersLoadingDetail: true, workersLoading: true, workersNotice: "current session",
      workersList: [{ name: "current session" }],
    });
    requests[0].reply(listPayload(accountA, "old session"));
    requests[1].reply({ worker: detail("alpha", "old session code") });
    await Promise.all([oldList, oldDetail]);
    assert.equal(state.workersScript, "current session code");
    assert.equal(state.workersActiveDetail, currentDetail);
    assert.deepEqual(state.workersList, [{ name: "current session" }]);
    assert.equal(state.workersNotice, "current session");
    assert.equal(state.workersLoadingDetail, true);
    assert.equal(state.workersLoading, true);
  });
}

for (const outcome of ["success", "failure"]) {
  test(`route zone switching ignores stale ${outcome} and preserves the new loading lock`, async (t) => {
    const { actions, requests } = setupBrowser(t);
    selectLoadedWorker("alpha");
    const old = actions.loadWorkerRoutes();
    const current = actions.changeWorkerRouteZone({ target: { value: "zone-b" } });
    if (outcome === "success") requests[0].reply({ routes: [{ id: "old-route" }] });
    else requests[0].fail();
    await old;
    assert.deepEqual(state.workersRoutes, []);
    assert.equal(state.workersRoutesLoading, true);
    assert.equal(state.workersNotice, "");
    requests[1].reply({ routes: [{ id: "current-route" }] });
    await current;
    assert.deepEqual(state.workersRoutes, [{ id: "current-route" }]);
    assert.equal(state.workersRoutesLoading, false);
  });
}

test("same-zone route reloads use request identity and Worker selection", async (t) => {
  const { actions, requests } = setupBrowser(t);
  selectLoadedWorker("alpha");
  const old = actions.loadWorkerRoutes();
  const current = actions.loadWorkerRoutes();
  requests[1].reply({ routes: [{ id: "current-route" }] });
  await current;
  requests[0].reply({ routes: [{ id: "old-route" }] });
  await old;
  assert.deepEqual(state.workersRoutes, [{ id: "current-route" }]);

  const previousWorker = actions.loadWorkerRoutes();
  const nextWorker = actions.openEditWorker("beta");
  requests[2].reply({ routes: [{ id: "alpha-route" }] });
  await previousWorker;
  assert.deepEqual(state.workersRoutes, []);
  requests[3].reply({ worker: detail("beta") });
  await nextWorker;
});

const editMutations = [
  ["script", (actions) => actions.submitWorkerScript(submitEvent), { worker: { worker: { name: "alpha" } } }],
  ["subdomain", (actions) => actions.toggleWorkerSubdomain({ currentTarget: { checked: true } }), { subdomain: { enabled: true } }],
  ["binding", (actions) => actions.submitWorkerBinding(submitEvent), { settings: { bindings: [{ name: "late" }] } }],
  ["secret", (actions) => actions.submitWorkerSecret(submitEvent), { secret: { name: "late" } }],
  ["secret-delete", (actions) => actions.deleteWorkerSecret("existing"), { success: true }],
  ["cron", (actions) => actions.submitWorkerSchedules(submitEvent), { schedules: [{ cron: "late" }] }],
  ["tail", (actions) => actions.openWorkerTail(), { tail: { id: "late" } }],
  ["route", (actions) => actions.submitWorkerRoute(submitEvent), { route: { id: "late" } }],
  ["preferred-route", (actions) => actions.submitWorkerPreferredRoute(submitEvent), { deployment: { routePattern: "late/*", preferredHostname: "late.test" } }],
  ["route-delete", (actions) => actions.deleteWorkerRoute("existing"), { success: true }],
  ["domain", (actions) => actions.submitWorkerDomain(submitEvent), { domain: { id: "late" } }],
  ["domain-delete", (actions) => actions.deleteWorkerDomain("existing"), { success: true }],
];

for (const [name, start, payload] of editMutations) {
  for (const outcome of ["success", "failure"]) {
    test(`pending ${name} ${outcome} cannot change another Worker's UI or locks`, async (t) => {
      const browser = setupBrowser(t);
      selectLoadedWorker("alpha");
      const old = start(browser.actions);
      const current = browser.actions.openEditWorker("beta");
      assert.equal(state.workersSaving, false);
      assert.equal(state.workersPendingKey, "");
      browser.requests[1].reply({ worker: detail("beta") });
      await current;
      const currentDetail = state.workersActiveDetail;
      Object.assign(state, {
        workersNotice: "beta notice", workersSaving: true, workersPendingKey: "beta pending",
        workersRoutes: [{ id: "beta-route" }], workersTailInfo: { tail: { id: "beta-tail" } },
      });
      const renders = browser.renders;
      if (outcome === "success") browser.requests[0].reply(payload);
      else browser.requests[0].fail();
      await flush();
      // Resolve any wrongly started follow-up reads so a regression fails as an assertion, not a hang.
      for (const request of browser.requests.slice(2)) {
        request.reply(request.url.pathname.endsWith("/routes") ? { routes: [{ id: "late-route" }] } : listPayload(accountA, "late"));
      }
      await old;
      assert.equal(browser.requests.length, 2);
      assert.equal(state.workersActiveDetail, currentDetail);
      assert.equal(state.workersScript, "beta script");
      assert.equal(state.workersNotice, "beta notice");
      assert.equal(state.workersSaving, true);
      assert.equal(state.workersPendingKey, "beta pending");
      assert.deepEqual(state.workersRoutes, [{ id: "beta-route" }]);
      assert.deepEqual(state.workersTailInfo, { tail: { id: "beta-tail" } });
      assert.equal(browser.renders, renders);
    });
  }
}

for (const mutation of ["create", "delete"]) {
  for (const outcome of ["success", "failure"]) {
    test(`pending Worker ${mutation} ${outcome} cannot close a newer dialog`, async (t) => {
      const browser = setupBrowser(t);
      let old;
      if (mutation === "create") {
        browser.actions.openCreateWorkerModal();
        old = browser.actions.submitCreateWorker(submitEvent);
      } else {
        browser.actions.requestDeleteWorker("alpha");
        state.workersDeleteConfirm = "alpha";
        old = browser.actions.confirmDeleteWorker();
      }
      const current = browser.actions.openEditWorker("beta");
      assert.equal(state.workersSaving, false);
      browser.requests[1].reply({ worker: detail("beta") });
      await current;
      Object.assign(state, { workersNotice: "beta notice", workersSaving: true });
      if (outcome === "success") browser.requests[0].reply({ worker: { name: "alpha" } });
      else browser.requests[0].fail();
      await flush();
      for (const request of browser.requests.slice(2)) request.reply(listPayload(accountA, "late"));
      await old;
      assert.equal(browser.requests.length, 2);
      assert.equal(state.workersModal, "edit");
      assert.equal(state.workersActiveName, "beta");
      assert.equal(state.workersNotice, "beta notice");
      assert.equal(state.workersSaving, true);
    });
  }
}

test("an earlier pending action cannot release the lock owned by a later action in the same modal", async (t) => {
  const { actions, requests } = setupBrowser(t);
  selectLoadedWorker("alpha");
  const first = actions.toggleWorkerSubdomain({ currentTarget: { checked: true } });
  const second = actions.submitWorkerSecret(submitEvent);
  requests[0].reply({ subdomain: { enabled: true } });
  await first;
  assert.equal(state.workersActiveDetail.subdomain.enabled, true);
  assert.equal(state.workersPendingKey, "secret");
  requests[1].reply({ secret: { name: "config" } });
  await second;
  assert.equal(state.workersPendingKey, "");
});

test("a normal list refresh preserves a pending Worker's session identity", async (t) => {
  const { actions, requests } = setupBrowser(t);
  selectLoadedWorker("alpha");
  const mutation = actions.submitWorkerSecret(submitEvent);
  const refresh = actions.loadWorkers();
  requests[1].reply(listPayload(accountA, "alpha"));
  await refresh;
  requests[0].reply({ secret: { name: "config" } });
  await mutation;
  assert.deepEqual(state.workersActiveDetail.secrets, [{ name: "config" }]);
  assert.equal(state.workersNotice, "Worker Secret 已保存");
  assert.equal(state.workersPendingKey, "");
});

for (const transition of ["subaccount", "credentials", "csrf", "reset"]) {
  for (const outcome of ["success", "failure"]) {
    test(`a pending save ${outcome} after ${transition} changes preserves the new session's code and locks`, async (t) => {
      const { actions, requests } = setupBrowser(t);
      selectLoadedWorker("alpha");
      const old = actions.submitWorkerScript(submitEvent);
      if (transition === "subaccount") state.workersAccountId = accountB;
      if (transition === "credentials") state.activeCloudflareAccountId = "credential-b";
      if (transition === "csrf") state.csrfToken = "session-b";
      if (transition === "reset") {
        resetCloudflareAccountData();
        state.workersAccountId = accountA;
        selectLoadedWorker("alpha");
      }
      Object.assign(state, {
        workersScript: "current session code", workersSaving: true,
        workersPendingKey: "current pending", workersNotice: "current session notice",
      });
      if (outcome === "success") requests[0].reply({ worker: { worker: { name: "alpha" } } });
      else requests[0].fail();
      await flush();
      for (const request of requests.slice(1)) request.reply(listPayload(accountA, "late"));
      await old;
      assert.equal(requests.length, 1);
      assert.equal(state.workersScript, "current session code");
      assert.equal(state.workersSaving, true);
      assert.equal(state.workersPendingKey, "current pending");
      assert.equal(state.workersNotice, "current session notice");
    });
  }
}

for (const outcome of ["success", "failure"]) {
  test(`save follow-up list refresh ${outcome} cannot change a later modal's notice or lock`, async (t) => {
    const { actions, requests } = setupBrowser(t);
    selectLoadedWorker("alpha");
    const saving = actions.submitWorkerScript(submitEvent);
    requests[0].reply({ worker: { worker: { name: "alpha" } } });
    await flush();
    assert.equal(requests[1].url.pathname, "/api/workers");
    const current = actions.openEditWorker("beta");
    requests[2].reply({ worker: detail("beta") });
    await current;
    Object.assign(state, { workersSaving: true, workersNotice: "beta notice" });
    if (outcome === "success") requests[1].reply(listPayload(accountA, "beta"));
    else requests[1].fail();
    await saving;
    assert.equal(state.workersScript, "beta script");
    assert.equal(state.workersNotice, "beta notice");
    assert.equal(state.workersSaving, true);
    assert.equal(state.workersLoading, false);
  });
}

for (const order of [[0, 1], [1, 0]]) {
  test(`different Worker route deletions both update the list with completion order ${order}`, async (t) => {
    const { actions, requests } = setupBrowser(t);
    selectLoadedWorker("alpha");
    state.workersRoutes = [{ id: "route-a" }, { id: "route-b" }];
    const operations = [actions.deleteWorkerRoute("route-a"), actions.deleteWorkerRoute("route-b")];
    for (const index of order) {
      requests[index].reply({ success: true });
      await operations[index];
    }
    assert.deepEqual(state.workersRoutes, []);
    assert.equal(state.workersPendingKey, "");
  });
}

for (const mutation of ["create", "delete"]) {
  test(`different Worker domain ${mutation} operations both update the active detail`, async (t) => {
    const { actions, requests, fields } = setupBrowser(t);
    selectLoadedWorker("alpha");
    const domains = [
      { id: "domain-a", hostname: "a.alpha.test" },
      { id: "domain-b", hostname: "b.alpha.test" },
    ];
    state.workersActiveDetail.domains = mutation === "delete" ? domains : [];
    const operations = domains.map((domain) => {
      if (mutation === "delete") return actions.deleteWorkerDomain(domain.id);
      fields.set("hostname", domain.hostname);
      return actions.submitWorkerDomain(submitEvent);
    });
    requests[1].reply({ domain: domains[1], success: true });
    await flush();
    requests[0].reply({ domain: domains[0], success: true });
    await flush();
    for (const request of requests.slice(2)) request.reply(listPayload(accountA, "alpha"));
    await Promise.all(operations);
    assert.deepEqual(state.workersActiveDetail.domains, mutation === "delete" ? [] : domains);
    assert.equal(state.workersPendingKey, "");
    assert.equal(state.workersLoading, false);
  });
}

test("pending saves for different Worker Secret names both update the active detail", async (t) => {
  const { actions, requests, fields } = setupBrowser(t);
  selectLoadedWorker("alpha");
  fields.set("name", "secret-a");
  const first = actions.submitWorkerSecret(submitEvent);
  fields.set("name", "secret-b");
  const second = actions.submitWorkerSecret(submitEvent);
  requests[1].reply({ secret: { name: "secret-b" } });
  await second;
  requests[0].reply({ secret: { name: "secret-a" } });
  await first;
  assert.deepEqual(state.workersActiveDetail.secrets, [{ name: "secret-a" }, { name: "secret-b" }]);
  assert.equal(state.workersPendingKey, "");
});

for (const outcome of ["success", "failure"]) {
  test(`an older same-kind ${outcome} cannot replace the latest subdomain result or notice`, async (t) => {
    const { actions, requests } = setupBrowser(t);
    selectLoadedWorker("alpha");
    const old = actions.toggleWorkerSubdomain({ currentTarget: { checked: true } });
    const other = actions.submitWorkerSecret(submitEvent);
    const current = actions.toggleWorkerSubdomain({ currentTarget: { checked: false } });
    requests[2].reply({ subdomain: { enabled: false } });
    await current;
    if (outcome === "success") requests[0].reply({ subdomain: { enabled: true } });
    else requests[0].fail();
    await old;
    assert.equal(state.workersActiveDetail.subdomain.enabled, false);
    assert.equal(state.workersNotice, "workers.dev 子域已禁用");
    requests[1].reply({ secret: { name: "config" } });
    await other;
  });
}

test("a domain save's follow-up list error cannot replace the newly selected zone's notice", async (t) => {
  const { actions, requests } = setupBrowser(t);
  selectLoadedWorker("alpha");
  const saving = actions.submitWorkerDomain(submitEvent);
  requests[0].reply({ domain: { id: "new-domain" } });
  await flush();
  actions.changeWorkerDomainZone({ target: { value: "zone-b" } });
  state.workersNotice = "zone-b notice";
  requests[1].fail();
  await saving;
  assert.equal(state.workersNotice, "zone-b notice");
  assert.equal(state.workersLoading, false);
  assert.equal(state.workersPendingKey, "");
});

test("a manual list refresh cannot replace a newly opened Worker's notice", async (t) => {
  const { actions, requests } = setupBrowser(t);
  const listing = actions.loadWorkers();
  const current = actions.openEditWorker("beta");
  requests[1].reply({ worker: detail("beta") });
  await current;
  state.workersNotice = "beta notice";
  requests[0].fail();
  await listing;
  assert.equal(state.workersNotice, "beta notice");
  assert.equal(state.workersLoading, false);
});

test("a selected-zone change cannot apply a pending route deletion to the new zone", async (t) => {
  const { actions, requests } = setupBrowser(t);
  selectLoadedWorker("alpha");
  state.workersRoutes = [{ id: "same-route-id" }];
  const deleting = actions.deleteWorkerRoute("same-route-id");
  const current = actions.changeWorkerRouteZone({ target: { value: "zone-b" } });
  requests[1].reply({ routes: [{ id: "same-route-id", pattern: "beta.test/*" }] });
  await current;
  state.workersNotice = "zone-b notice";
  requests[0].reply({ success: true });
  await deleting;
  assert.deepEqual(state.workersRoutes, [{ id: "same-route-id", pattern: "beta.test/*" }]);
  assert.equal(state.workersNotice, "zone-b notice");
  assert.equal(state.workersPendingKey, "");
});

test("changing the preferred zone replaces pending route reads with routes for the new zone", async (t) => {
  const { actions, requests } = setupBrowser(t);
  selectLoadedWorker("alpha");
  const old = actions.loadWorkerRoutes();
  const current = actions.changeWorkerPreferredZone({ target: { value: "zone-b" } });
  assert.equal(requests[1].url.searchParams.get("zoneId"), "zone-b");
  requests[0].reply({ routes: [{ id: "alpha-route" }] });
  await old;
  assert.equal(state.workersRoutesLoading, true);
  assert.deepEqual(state.workersRoutes, []);
  requests[1].reply({ routes: [{ id: "beta-route" }] });
  await current;
  assert.deepEqual(state.workersRoutes, [{ id: "beta-route" }]);
  assert.equal(state.workersRouteZoneId, "zone-b");
  assert.equal(state.workersPreferredZoneId, "zone-b");
  assert.equal(state.workersRoutesLoading, false);
});

test("initial account discovery finishes list loading with the returned account selected", async (t) => {
  const { actions, requests } = setupBrowser(t);
  state.workersAccountId = "";
  state.workersAccounts = [];
  const loading = actions.loadWorkers();
  requests[0].reply(listPayload(accountA, "alpha"));
  await loading;
  assert.equal(state.workersAccountId, accountA);
  assert.equal(state.workersLoading, false);
  assert.equal(state.workersLoaded, true);
});

for (const outcome of ["success", "failure"]) {
  test(`a previous Worker's save ${outcome} preserves the current Worker's real pending save`, async (t) => {
    const { actions, requests, fields } = setupBrowser(t);
    selectLoadedWorker("alpha");
    const previousSave = actions.submitWorkerScript(submitEvent);
    const opening = actions.openEditWorker("beta");
    requests[1].reply({ worker: detail("beta") });
    await opening;
    fields.set("script", "beta deployment");
    const currentSave = actions.submitWorkerScript(submitEvent);
    if (outcome === "success") requests[0].reply({ worker: { worker: { name: "alpha" } } });
    else requests[0].fail();
    await previousSave;
    assert.equal(requests.length, 3);
    assert.equal(state.workersSaving, true);
    assert.equal(state.workersScript, "beta script");
    assert.equal(state.workersNotice, "");
    requests[2].reply({ worker: { worker: { name: "beta" } } });
    await flush();
    requests[3].reply(listPayload(accountA, "beta"));
    await currentSave;
    assert.equal(state.workersSaving, false);
    assert.equal(state.workersScript, "beta deployment");
    assert.equal(state.workersNotice, 'Worker "beta" 已保存并部署');
  });
}

for (const mutation of ["create", "delete"]) {
  test(`Worker ${mutation} completes and releases its own modal and saving state`, async (t) => {
    const { actions, requests, fields } = setupBrowser(t);
    let operation;
    if (mutation === "create") {
      fields.set("name", "alpha");
      actions.openCreateWorkerModal();
      operation = actions.submitCreateWorker(submitEvent);
    } else {
      actions.requestDeleteWorker("alpha");
      state.workersDeleteConfirm = "alpha";
      operation = actions.confirmDeleteWorker();
    }
    assert.equal(state.workersSaving, true);
    requests[0].reply({ worker: { name: "alpha" } });
    await flush();
    requests[1].reply(listPayload(accountA, "beta"));
    await operation;
    assert.equal(state.workersModal, "");
    assert.equal(state.workersSaving, false);
    assert.match(state.workersNotice, mutation === "create" ? /"alpha" 创建成功/ : /"alpha" 已删除/);
  });
}
