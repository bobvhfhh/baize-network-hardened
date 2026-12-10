import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { createDomainActions } from "../public/js/actions/domain-actions.js";
import { state } from "../public/js/state.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";
import { renderSpeedView } from "../public/js/views/speed-view.js";

function setup(t, fetchImpl) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  const app = { innerHTML: "" };
  const fields = new Map([["key", "key"], ["value", "new value"]]);
  for (const [name, value] of Object.entries({
    fetch: fetchImpl,
    document: { querySelector: (selector) => selector === "#app" ? app : { fields } },
    FormData: class { constructor(form) { this.fields = form.fields; } get(key) { return this.fields.get(key); } },
    location: { hash: "", pathname: "/" },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  Object.assign(state, {
    mainSection: "kv", view: "domains", activeCloudflareAccountId: "panel-a", csrfToken: "session-a",
    developerResourceType: "kv", developerResourceLoadedType: "kv", developerResourceLoading: false,
    developerResourceActiveId: "", developerResourceDetail: null, developerResourceDetailLoading: false,
    developerResourceAccountId: "account-a", developerResourceAccounts: [{ id: "account-a" }],
    developerResourceNotice: "", workerTemplateNotice: "",
  });
  return { app, actions: createDeveloperResourcesActions({ renderApp() {} }),
    navigation: createDomainActions({ renderApp() {} }) };
}

for (const progress of [0, 50, 100]) {
  test(`deployment progress renders ${progress}% without CSP-blocked inline styles`, (t) => {
    const { app } = setup(t);
    Object.assign(state, { mainSection: "speed", speedStep: "deploy", speedProgress: progress });
    renderSpeedView();
    assert.match(app.innerHTML, new RegExp(`<progress[^>]*value="${progress}"[^>]*max="100"`));
    assert.doesNotMatch(app.innerHTML, /\sstyle=/);
    assert.match(app.innerHTML, new RegExp(`aria-valuenow="${progress}"`));
  });
}

for (const operation of ["detail", "read", "write"]) {
  test(`leaving resources abandons a pending ${operation} and permits a new detail write`, async (t) => {
    let resolve;
    const pending = new Promise((done) => { resolve = done; });
    let writes = 0;
    let delay = operation === "detail";
    const { actions, navigation } = setup(t, async (url, options = {}) => {
      if (options.method === "PUT") {
        writes += 1;
        if (operation === "write" && writes === 1) return pending;
        return Response.json({ result: {} });
      }
      if (delay || url.includes("/values?")) return pending;
      return Response.json(url.includes("/detail?")
        ? { resource: { id: "namespace-a", extras: {} } }
        : { resources: { type: "kv", accountId: "account-a", items: [] } });
    });
    let request = actions.openDeveloperResourceDetail("namespace-a");
    if (operation !== "detail") {
      await request;
      request = operation === "read" ? actions.readKvValue("old key")
        : actions.submitKvValue({ preventDefault() {} });
    }
    navigation.openMainSection("workers");
    assert.equal(state.developerResourceDetailLoading, false);
    assert.equal(state.developerResourceActiveId, "");
    assert.equal(state.developerResourceDetail, null);
    delay = false;
    navigation.openMainSection("kv");
    await actions.ensureDeveloperResourcesLoaded();
    await actions.openDeveloperResourceDetail("namespace-a");
    resolve(Response.json({ resource: { id: "stale", extras: {} }, value: { value: "stale" }, result: {} }));
    await request;
    assert.equal(state.developerResourceDetail.id, "namespace-a");
    assert.notEqual(state.developerResourceKvValue, "stale");
    assert.equal(state.developerResourceDetailLoading, false);
    await actions.submitKvValue({ preventDefault() {} });
    assert.equal(writes, operation === "write" ? 2 : 1);
  });
}

test("resources and templates render only their own notices", (t) => {
  const { app } = setup(t);
  state.developerResourceNotice = "资源列表失败";
  state.workerTemplateNotice = "模板已保存";
  renderDeveloperResourcesView();
  assert.match(app.innerHTML, /资源列表失败/);
  assert.doesNotMatch(app.innerHTML, /模板已保存/);
  state.mainSection = "templates";
  renderDeveloperResourcesView();
  assert.match(app.innerHTML, /模板已保存/);
  assert.doesNotMatch(app.innerHTML, /资源列表失败/);
});
