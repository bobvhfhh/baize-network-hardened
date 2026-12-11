import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { createDomainActions } from "../public/js/actions/domain-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function resource(id, extras = {}) {
  return { resource: { id, extras } };
}

function setup(t, fetchImpl, type = "kv") {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  const fields = new Map();
  const app = { innerHTML: "" };
  for (const [name, value] of Object.entries({
    fetch: fetchImpl,
    document: { querySelector: (selector) => selector === "#app" ? app : { fields } },
    FormData: class { constructor(form) { this.fields = form.fields; } get(key) { return this.fields.get(key) ?? null; } },
    window: { confirm: () => true },
    location: { hash: "", pathname: "/" },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  Object.assign(state, {
    mainSection: type, view: "domains", activeCloudflareAccountId: "panel-a", csrfToken: "session-a",
    developerResourceType: type, developerResourceLoadedType: type,
    developerResourceAccountId: "account-a", developerResourceAccounts: [{ id: "account-a" }],
    developerResourceActiveId: "", developerResourceDetail: null, developerResourceDetailLoading: false,
    developerResourceDetailNotice: "", developerResourceKvKey: "", developerResourceKvValue: "",
    developerResourceTunnelToken: null, developerResourceLoading: false, developerResourceItems: [],
    developerResourceModal: "", developerResourceSaving: false, developerResourceNotice: "",
  });
  const actions = createDeveloperResourcesActions({ renderApp: renderDeveloperResourcesView });
  return { actions, fields, app, navigation: createDomainActions({
    renderApp: renderDeveloperResourcesView,
  }) };
}

const submitEvent = { preventDefault() {} };

test("a late KV read cannot populate another namespace or become its next write", async (t) => {
  const pending = deferred();
  const writes = [];
  const { actions, fields } = setup(t, async (url, options = {}) => {
    if (options.method === "PUT") {
      writes.push({ url, body: JSON.parse(options.body) });
      return Response.json({ result: {} });
    }
    if (url.includes("/values?")) return pending.promise;
    return Response.json(resource(url.includes("/namespace-b/") ? "namespace-b" : "namespace-a"));
  });
  await actions.openDeveloperResourceDetail("namespace-a");
  const read = actions.readKvValue("alpha key");
  actions.closeDeveloperResourceDetail();
  await actions.openDeveloperResourceDetail("namespace-b");
  pending.resolve(Response.json({ value: { value: "alpha secret value" } }));
  await read;
  assert.equal(state.developerResourceActiveId, "namespace-b");
  assert.equal(state.developerResourceKvKey, "");
  assert.equal(state.developerResourceKvValue, "");
  assert.equal(state.developerResourceDetailNotice, "");
  fields.set("key", state.developerResourceKvKey || "beta key");
  fields.set("value", state.developerResourceKvValue || "beta value");
  await actions.submitKvValue(submitEvent);
  assert.deepEqual(writes, [{
    url: "/api/developer-resources/kv/namespace-b/values",
    body: { accountId: "account-a", key: "beta key", value: "beta value" },
  }]);
});

test("the latest KV read owns its value, error and loading state", async (t) => {
  const pendingA = deferred();
  const pendingB = deferred();
  const { actions } = setup(t, async (url) => {
    if (!url.includes("/values?")) return Response.json(resource("namespace-a"));
    return url.includes("key=alpha") ? pendingA.promise : pendingB.promise;
  });
  await actions.openDeveloperResourceDetail("namespace-a");
  const first = actions.readKvValue("alpha");
  const second = actions.readKvValue("beta");
  pendingA.resolve(Response.json({ error: "old read failed" }, { status: 503 }));
  await first;
  assert.equal(state.developerResourceDetailLoading, true);
  assert.equal(state.developerResourceDetailNotice, "");
  assert.equal(state.developerResourceKvKey, "beta");
  pendingB.resolve(Response.json({ value: { value: "beta result" } }));
  await second;
  assert.equal(state.developerResourceKvValue, "beta result");
  assert.equal(state.developerResourceDetailLoading, false);
});

test("KV edits and Tunnel tokens clear when details close or switch", async (t) => {
  const { actions } = setup(t, async () => Response.json(resource("namespace-a")));
  await actions.openDeveloperResourceDetail("namespace-a");
  Object.assign(state, { developerResourceKvKey: "private key", developerResourceKvValue: "private value" });
  await actions.openDeveloperResourceDetail("namespace-b");
  assert.equal(state.developerResourceKvKey, "");
  assert.equal(state.developerResourceKvValue, "");
  state.developerResourceTunnelToken = { token: "private token" };
  actions.closeDeveloperResourceDetail();
  assert.equal(state.developerResourceTunnelToken, null);
});

test("a token read from a closed Tunnel cannot populate a reopened same-name detail", async (t) => {
  const pending = deferred();
  const { actions } = setup(t, async (url) => url.endsWith("/token?accountId=account-a")
    ? pending.promise : Response.json(resource("same-tunnel")), "tunnels");
  await actions.openDeveloperResourceDetail("same-tunnel");
  const read = actions.loadTunnelToken();
  actions.closeDeveloperResourceDetail();
  await actions.openDeveloperResourceDetail("same-tunnel");
  pending.resolve(Response.json({ token: "closed detail token" }));
  await read;
  assert.equal(state.developerResourceTunnelToken, null);
  assert.equal(state.developerResourceDetailNotice, "");
});

test("stale lists cannot switch the current resource type/account or close its detail", async (t) => {
  const old = deferred();
  const { actions } = setup(t, async (url) => {
    if (url.includes("/detail?")) return Response.json(resource("new-bucket"));
    if (url.startsWith("/api/developer-resources/kv?")) return old.promise;
    return Response.json({ resources: { type: "r2", accountId: "account-b", items: [{ id: "new-bucket" }] } });
  });
  const first = actions.loadDeveloperResources();
  state.mainSection = "r2";
  state.developerResourceAccountId = "account-b";
  await actions.loadDeveloperResources();
  await actions.openDeveloperResourceDetail("new-bucket");
  old.resolve(Response.json({ resources: { type: "kv", accountId: "account-a", items: [{ id: "old-kv" }] } }));
  await first;
  assert.equal(state.developerResourceType, "r2");
  assert.equal(state.developerResourceAccountId, "account-b");
  assert.deepEqual(state.developerResourceItems, [{ id: "new-bucket" }]);
  assert.equal(state.developerResourceActiveId, "new-bucket");
});

test("writes finish against the original resource and cannot refresh or unlock a new detail", async (t) => {
  const pendingWrite = deferred();
  const pendingRead = deferred();
  const requests = [];
  const { actions, fields } = setup(t, async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET" });
    if (options.method === "PUT") return pendingWrite.promise;
    if (url.includes("/values?")) return pendingRead.promise;
    return Response.json(resource(url.includes("/namespace-b/") ? "namespace-b" : "namespace-a"));
  });
  await actions.openDeveloperResourceDetail("namespace-a");
  fields.set("key", "saved key"); fields.set("value", "saved value");
  const write = actions.submitKvValue(submitEvent);
  await actions.openDeveloperResourceDetail("namespace-b");
  const read = actions.readKvValue("beta");
  pendingWrite.resolve(Response.json({ result: {} }));
  await write;
  assert.equal(requests.filter(({ url }) => url.includes("/namespace-b/detail")).length, 1);
  assert.equal(state.developerResourceDetailLoading, true);
  assert.equal(state.developerResourceKvValue, "");
  assert.equal(state.developerResourceDetailNotice, "");
  pendingRead.resolve(Response.json({ value: { value: "beta" } }));
  await read;
});

test("resetting account data invalidates requests even after returning to identical selections", async (t) => {
  const pending = deferred();
  const { actions } = setup(t, async (url) => url.includes("/values?") ? pending.promise : Response.json(resource("namespace-a")));
  await actions.openDeveloperResourceDetail("namespace-a");
  const read = actions.readKvValue("private");
  resetCloudflareAccountData();
  Object.assign(state, { mainSection: "kv", developerResourceType: "kv", developerResourceAccountId: "account-a" });
  await actions.openDeveloperResourceDetail("namespace-a");
  pending.resolve(Response.json({ value: { value: "old session value" } }));
  await read;
  assert.equal(state.developerResourceKvValue, "");
  assert.equal(state.developerResourceDetailNotice, "");
});

test("late resource creation cannot close a later create dialog", async (t) => {
  const pending = deferred();
  const { actions, fields } = setup(t, async (_url, options = {}) => options.method === "POST"
    ? pending.promise : Response.json({ resources: { type: "kv", items: [] } }));
  actions.openDeveloperResourceCreateModal();
  fields.set("name", "first namespace");
  const create = actions.submitDeveloperResource(submitEvent);
  actions.closeDeveloperResourceModal();
  actions.openDeveloperResourceCreateModal();
  pending.resolve(Response.json({ resource: { id: "first" } }));
  await create;
  assert.equal(state.developerResourceModal, "create");
  assert.equal(state.developerResourceNotice, "");
});

for (const operation of ["create", "delete"]) {
  for (const returnBeforeResponse of [false, true]) {
    test(`${operation} navigation clears the modal and reloads successful writes ${returnBeforeResponse ? "after returning" : "before returning"}`, async (t) => {
      const pending = deferred();
      let writes = 0;
      let completed = false;
      const changedItems = operation === "create" ? [{ id: "created", name: "created" }] : [];
      const oldItems = operation === "delete" ? [{ id: "old", name: "old" }] : [];
      const { actions, navigation, fields, app } = setup(t, async (_url, options = {}) => {
        if (options.method === "POST" || options.method === "DELETE") {
          writes += 1;
          return writes === 1 ? pending.promise : Response.json({ resource: { id: "second" } });
        }
        return Response.json({ resources: { type: "kv", accountId: "account-a",
          items: completed ? changedItems : oldItems } });
      });
      state.developerResourceItems = oldItems;
      const submit = () => operation === "create"
        ? actions.submitDeveloperResource(submitEvent) : actions.confirmDeleteDeveloperResource();
      const open = () => {
        if (operation === "create") {
          actions.openDeveloperResourceCreateModal();
          fields.set("name", "created");
        } else {
          actions.requestDeleteDeveloperResource("old", "old");
          actions.updateDeveloperResourceDeleteConfirm({ target: { value: "old" } });
        }
      };
      open();
      const saving = submit();
      assert.equal(state.developerResourceSaving, true);
      navigation.openMainSection("workers");
      const cleared = { saving: state.developerResourceSaving, modal: state.developerResourceModal,
        deleteId: state.developerResourceDeleteId, deleteName: state.developerResourceDeleteName,
        deleteConfirm: state.developerResourceDeleteConfirm };
      if (returnBeforeResponse) {
        navigation.openMainSection("kv");
        await actions.ensureDeveloperResourcesLoaded();
      }
      completed = true;
      pending.resolve(Response.json({ resource: { id: "created" } }));
      await saving;
      if (!returnBeforeResponse) {
        navigation.openMainSection("kv");
        await actions.ensureDeveloperResourcesLoaded();
      }
      assert.deepEqual(cleared, { saving: false, modal: "", deleteId: "", deleteName: "", deleteConfirm: "" });
      assert.equal(state.developerResourceSaving, false);
      assert.equal(state.developerResourceModal, "");
      assert.doesNotMatch(app.innerHTML, /创建中\.\.\.|删除中\.\.\./);
      assert.deepEqual(state.developerResourceItems, changedItems);
      open();
      await submit();
      assert.equal(writes, 2);
    });
  }
}

for (const operation of ["create", "delete"]) {
  test(`a ${operation} response from before navigation cannot close or unlock a later modal`, async (t) => {
    const old = deferred();
    const latest = deferred();
    let writes = 0;
    const { actions, navigation, fields } = setup(t, async (_url, options = {}) => {
      if (options.method === "POST" || options.method === "DELETE") {
        writes += 1;
        return writes === 1 ? old.promise : latest.promise;
      }
      return Response.json({ resources: { type: "kv", accountId: "account-a", items: [] } });
    });
    const openAndSubmit = () => {
      if (operation === "create") {
        actions.openDeveloperResourceCreateModal();
        fields.set("name", "namespace");
        return actions.submitDeveloperResource(submitEvent);
      }
      actions.requestDeleteDeveloperResource("namespace", "namespace");
      actions.updateDeveloperResourceDeleteConfirm({ target: { value: "namespace" } });
      return actions.confirmDeleteDeveloperResource();
    };
    const savingOld = openAndSubmit();
    navigation.openMainSection("workers");
    navigation.openMainSection("kv");
    await actions.ensureDeveloperResourcesLoaded();
    const savingLatest = openAndSubmit();
    const sentLatest = writes === 2;
    old.resolve(Response.json({ resource: { id: "old" } }));
    await savingOld;
    const preserved = { modal: state.developerResourceModal, saving: state.developerResourceSaving,
      notice: state.developerResourceNotice };
    latest.resolve(Response.json({ resource: { id: "latest" } }));
    await savingLatest;
    assert.equal(sentLatest, true);
    assert.deepEqual(preserved, { modal: operation, saving: true, notice: "" });
    assert.equal(state.developerResourceSaving, false);
    assert.equal(state.developerResourceModal, "");
  });
}

test("a completed abandoned create defers refresh until the newer detail closes", async (t) => {
  const pending = deferred();
  let completed = false;
  const { actions, navigation, fields, app } = setup(t, async (url, options = {}) => {
    if (options.method === "POST") return pending.promise;
    if (url.includes("/detail?")) return Response.json(resource("current-namespace"));
    return Response.json({ resources: { type: "kv", accountId: "account-a",
      items: completed ? [{ id: "created", name: "created" }] : [] } });
  });
  actions.openDeveloperResourceCreateModal();
  fields.set("name", "created");
  const creating = actions.submitDeveloperResource(submitEvent);
  navigation.openMainSection("workers");
  navigation.openMainSection("kv");
  await actions.ensureDeveloperResourcesLoaded();
  await actions.openDeveloperResourceDetail("current-namespace");
  const detail = state.developerResourceDetail;
  state.developerResourceNotice = "current notice";
  state.developerResourceKvKey = "editing key";
  state.developerResourceKvValue = "editing value";
  const editingView = app.innerHTML;
  completed = true;
  pending.resolve(Response.json({ resource: { id: "created" } }));
  await creating;
  assert.equal(app.innerHTML, editingView);
  assert.equal(state.developerResourceLoadedType, "");
  assert.equal(state.developerResourceDetail, detail);
  assert.equal(state.developerResourceActiveId, "current-namespace");
  assert.equal(state.developerResourceKvKey, "editing key");
  assert.equal(state.developerResourceKvValue, "editing value");
  assert.equal(state.developerResourceNotice, "current notice");
  await actions.closeDeveloperResourceDetail();
  assert.deepEqual(state.developerResourceItems, [{ id: "created", name: "created" }]);
  assert.equal(state.developerResourceLoadedType, "kv");
  assert.equal(state.developerResourceNotice, "current notice");
});

for (const operation of ["create", "delete"]) {
  test(`closing a pending ${operation} modal reloads after its successful response`, async (t) => {
    const pending = deferred();
    let completed = false;
    let reads = 0;
    const initialItems = operation === "delete" ? [{ id: "gone", name: "gone" }] : [];
    const updatedItems = operation === "create" ? [{ id: "created", name: "created" }] : [];
    const { actions, fields } = setup(t, async (_url, options = {}) => {
      if (options.method === "POST" || options.method === "DELETE") return pending.promise;
      reads += 1;
      return Response.json({ resources: { type: "kv", accountId: "account-a",
        items: completed ? updatedItems : initialItems } });
    });
    state.developerResourceItems = initialItems;
    if (operation === "create") {
      actions.openDeveloperResourceCreateModal();
      fields.set("name", "created");
    } else {
      actions.requestDeleteDeveloperResource("gone", "gone");
      actions.updateDeveloperResourceDeleteConfirm({ target: { value: "gone" } });
    }

    const saving = operation === "create"
      ? actions.submitDeveloperResource(submitEvent) : actions.confirmDeleteDeveloperResource();
    await actions.closeDeveloperResourceModal();
    assert.equal(reads, 0);
    completed = true;
    pending.resolve(Response.json(operation === "create" ? { resource: { id: "created" } } : { result: {} }));
    await saving;

    assert.equal(reads, 1);
    assert.deepEqual(state.developerResourceItems, updatedItems);
    assert.equal(state.developerResourceLoadedType, "kv");
  });

  test(`a successful cancelled ${operation} preserves a reopened modal and refreshes when it closes`, async (t) => {
    const pending = deferred();
    let completed = false;
    let reads = 0;
    const initialItems = operation === "delete" ? [{ id: "gone", name: "gone" }] : [];
    const updatedItems = operation === "create" ? [{ id: "created", name: "created" }] : [];
    const { actions, fields, app } = setup(t, async (_url, options = {}) => {
      if (options.method === "POST" || options.method === "DELETE") return pending.promise;
      reads += 1;
      return Response.json({ resources: { type: "kv", accountId: "account-a",
        items: completed ? updatedItems : initialItems } });
    });
    state.developerResourceItems = initialItems;
    const submitOldMutation = () => {
      if (operation === "create") {
        actions.openDeveloperResourceCreateModal();
        fields.set("name", "created");
        return actions.submitDeveloperResource(submitEvent);
      }
      actions.requestDeleteDeveloperResource("gone", "gone");
      actions.updateDeveloperResourceDeleteConfirm({ target: { value: "gone" } });
      return actions.confirmDeleteDeveloperResource();
    };
    const saving = submitOldMutation();
    await actions.closeDeveloperResourceModal();
    if (operation === "create") {
      actions.openDeveloperResourceCreateModal();
      fields.set("name", "new draft");
    } else {
      actions.requestDeleteDeveloperResource("gone", "gone");
      actions.updateDeveloperResourceDeleteConfirm({ target: { value: "new confirmation" } });
    }
    const reopenedView = app.innerHTML;
    completed = true;
    pending.resolve(Response.json(operation === "create" ? { resource: { id: "created" } } : { result: {} }));
    await saving;

    assert.equal(reads, 0);
    assert.equal(state.developerResourceModal, operation);
    assert.equal(state.developerResourceSaving, false);
    assert.equal(app.innerHTML, reopenedView);
    await actions.closeDeveloperResourceModal();
    assert.equal(reads, 1);
    assert.deepEqual(state.developerResourceItems, updatedItems);
  });
}

for (const close of ["detail", "modal"]) {
  test(`closing a ${close} without an abandoned mutation does not request an unloaded list`, async (t) => {
    let reads = 0;
    const { actions } = setup(t, async () => {
      reads += 1;
      return Response.json({ resources: { type: "kv", accountId: "account-a", items: [] } });
    });
    state.developerResourceLoadedType = "";
    if (close === "detail") {
      state.developerResourceActiveId = "namespace";
      await actions.closeDeveloperResourceDetail();
    } else {
      actions.openDeveloperResourceCreateModal();
      await actions.closeDeveloperResourceModal();
    }
    assert.equal(reads, 0);
    assert.equal(state.developerResourceLoading, false);
  });
}

for (const modal of ["create", "delete"]) {
  test(`an abandoned create does not redraw a newer ${modal} modal and refreshes after it closes`, async (t) => {
    const pending = deferred();
    let completed = false;
    const { actions, navigation, fields, app } = setup(t, async (_url, options = {}) => {
      if (options.method === "POST") return pending.promise;
      return Response.json({ resources: { type: "kv", accountId: "account-a",
        items: completed ? [{ id: "created", name: "created" }] : [] } });
    });
    actions.openDeveloperResourceCreateModal();
    fields.set("name", "old namespace");
    const creating = actions.submitDeveloperResource(submitEvent);
    navigation.openMainSection("workers");
    navigation.openMainSection("kv");
    await actions.ensureDeveloperResourcesLoaded();
    if (modal === "create") {
      actions.openDeveloperResourceCreateModal();
      fields.set("name", "new draft");
    } else {
      actions.requestDeleteDeveloperResource("namespace", "namespace");
      actions.updateDeveloperResourceDeleteConfirm({ target: { value: "name" } });
    }
    const editingView = app.innerHTML;
    completed = true;
    pending.resolve(Response.json({ resource: { id: "created" } }));
    await creating;
    assert.equal(app.innerHTML, editingView);
    assert.equal(state.developerResourceModal, modal);
    assert.equal(state.developerResourceSaving, false);
    await actions.closeDeveloperResourceModal();
    assert.deepEqual(state.developerResourceItems, [{ id: "created", name: "created" }]);
    assert.equal(state.developerResourceLoadedType, "kv");
  });
}

for (const operation of ["create", "delete"]) {
  test(`a failed abandoned ${operation} cannot repopulate the modal or overwrite a new notice`, async (t) => {
    const pending = deferred();
    const { actions, navigation, fields } = setup(t, async (_url, options = {}) => {
      if (options.method === "POST" || options.method === "DELETE") return pending.promise;
      return Response.json({ resources: { type: "kv", accountId: "account-a", items: [] } });
    });
    if (operation === "create") {
      actions.openDeveloperResourceCreateModal();
      fields.set("name", "namespace");
    } else {
      actions.requestDeleteDeveloperResource("namespace", "namespace");
      actions.updateDeveloperResourceDeleteConfirm({ target: { value: "namespace" } });
    }
    const saving = operation === "create" ? actions.submitDeveloperResource(submitEvent)
      : actions.confirmDeleteDeveloperResource();
    navigation.openMainSection("workers");
    navigation.openMainSection("kv");
    await actions.ensureDeveloperResourcesLoaded();
    state.developerResourceNotice = "new notice";
    pending.resolve(Response.json({ error: "old failure" }, { status: 503 }));
    await saving;
    assert.equal(state.developerResourceModal, "");
    assert.equal(state.developerResourceSaving, false);
    assert.equal(state.developerResourceNotice, "new notice");
  });
}

test("a successful abandoned create cannot reload or invalidate another account's resource list", async (t) => {
  const pending = deferred();
  let reads = 0;
  const { actions, navigation, fields } = setup(t, async (_url, options = {}) => {
    if (options.method === "POST") return pending.promise;
    reads += 1;
    return Response.json({ resources: { type: "kv", accountId: "account-b", items: [{ id: "new-account" }] } });
  });
  actions.openDeveloperResourceCreateModal();
  fields.set("name", "old namespace");
  const creating = actions.submitDeveloperResource(submitEvent);
  navigation.openMainSection("workers");
  state.activeCloudflareAccountId = "panel-b";
  state.cloudflareDataGeneration += 1;
  state.developerResourceAccountId = "account-b";
  navigation.openMainSection("kv");
  await actions.ensureDeveloperResourcesLoaded();
  pending.resolve(Response.json({ resource: { id: "old" } }));
  await creating;
  assert.equal(reads, 1);
  assert.equal(state.developerResourceLoadedType, "kv");
  assert.deepEqual(state.developerResourceItems, [{ id: "new-account" }]);
  assert.equal(state.developerResourceSaving, false);
});

test("switching accounts removes old rows and rejects their queued actions until the new list arrives", async (t) => {
  const pending = deferred();
  const requests = [];
  const { actions, app } = setup(t, async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET" });
    return pending.promise;
  }, "r2");
  state.developerResourceItems = [{ id: "same-bucket", name: "same-bucket" }];
  const change = actions.changeDeveloperResourceAccount({ target: { value: "account-b" } });
  assert.deepEqual(state.developerResourceItems, []);
  assert.doesNotMatch(app.innerHTML, /data-devres-id="same-bucket"/);
  await actions.openDeveloperResourceDetail("same-bucket");
  actions.requestDeleteDeveloperResource("same-bucket", "same-bucket");
  state.developerResourceDeleteConfirm = "same-bucket";
  await actions.confirmDeleteDeveloperResource();
  assert.equal(requests.length, 1);
  assert.equal(state.developerResourceActiveId, "");
  assert.equal(state.developerResourceModal, "");
  pending.resolve(Response.json({ resources: { type: "r2", accountId: "account-b", items: [{ id: "new-bucket" }] } }));
  await change;
  assert.equal(state.developerResourceLoading, false);
  assert.deepEqual(state.developerResourceItems, [{ id: "new-bucket" }]);
});

test("first list adopts its resolved account and releases loading for normal detail management", async (t) => {
  const { actions } = setup(t, async (url) => url.includes("/detail?")
    ? Response.json(resource("namespace-a"))
    : Response.json({ resources: { type: "kv", accountId: "first-account", accounts: [{ id: "first-account" }], items: [] } }));
  Object.assign(state, { developerResourceAccountId: "", developerResourceAccounts: [] });
  await actions.loadDeveloperResources();
  assert.equal(state.developerResourceAccountId, "first-account");
  assert.equal(state.developerResourceLoading, false);
  await actions.openDeveloperResourceDetail("namespace-a");
  assert.equal(state.developerResourceDetail.id, "namespace-a");
});

test("a failed KV read cannot pair a new key with the previously displayed value", async (t) => {
  const { actions } = setup(t, async (url) => url.includes("/values?")
    ? Response.json({ error: "key unavailable" }, { status: 503 })
    : Response.json(resource("namespace-a")));
  await actions.openDeveloperResourceDetail("namespace-a");
  state.developerResourceKvKey = "old key";
  state.developerResourceKvValue = "old private value";
  await actions.readKvValue("new key");
  assert.equal(state.developerResourceKvKey, "");
  assert.equal(state.developerResourceKvValue, "");
  assert.equal(state.developerResourceDetailNotice, "key unavailable");
});

test("KV cannot save an unfinished read or send duplicate pending writes", async (t) => {
  const pendingRead = deferred();
  const pendingWrite = deferred();
  let writes = 0;
  const { actions, app, fields } = setup(t, async (url, options = {}) => {
    if (url.includes("/values?")) return pendingRead.promise;
    if (options.method === "PUT") { writes += 1; return pendingWrite.promise; }
    return Response.json(resource("namespace-a"));
  });
  await actions.openDeveloperResourceDetail("namespace-a");
  const read = actions.readKvValue("key");
  assert.match(app.innerHTML, /type="submit" disabled>保存 Value/);
  fields.set("key", "key"); fields.set("value", "");
  await actions.submitKvValue(submitEvent);
  assert.equal(writes, 0);
  pendingRead.resolve(Response.json({ value: { value: "original value" } }));
  await read;
  fields.set("value", "edited value");
  const save = actions.submitKvValue(submitEvent);
  await actions.submitKvValue(submitEvent);
  assert.equal(writes, 1);
  pendingWrite.resolve(Response.json({ result: {} }));
  await save;
  assert.equal(state.developerResourceKvValue, "edited value");
  assert.equal(state.developerResourceDetailLoading, false);
});

test("a KV read cannot take over a pending write or change its draft and loading lock", async (t) => {
  const pendingWrite = deferred();
  let writes = 0;
  let reads = 0;
  const { actions, fields } = setup(t, async (url, options = {}) => {
    if (options.method === "PUT") { writes += 1; return pendingWrite.promise; }
    if (url.includes("/values?")) { reads += 1; return Response.json({ value: { value: "other value" } }); }
    return Response.json(resource("namespace-a"));
  });
  await actions.openDeveloperResourceDetail("namespace-a");
  Object.assign(state, { developerResourceKvKey: "editing key", developerResourceKvValue: "editing value" });
  fields.set("key", "editing key"); fields.set("value", "saved value");
  const saving = actions.submitKvValue(submitEvent);
  try {
    await actions.readKvValue("other key");
    assert.equal(reads, 0);
    assert.equal(state.developerResourceKvKey, "editing key");
    assert.equal(state.developerResourceKvValue, "editing value");
    assert.equal(state.developerResourceDetailLoading, true);
    await actions.submitKvValue(submitEvent);
    assert.equal(writes, 1);
  } finally {
    pendingWrite.resolve(Response.json({ result: {} }));
    await saving;
  }
  assert.equal(state.developerResourceKvValue, "saved value");
  assert.equal(state.developerResourceDetailLoading, false);
});

test("a Tunnel token read cannot take over a pending configuration write", async (t) => {
  const pendingWrite = deferred();
  let writes = 0;
  let reads = 0;
  const { actions, fields } = setup(t, async (url, options = {}) => {
    if (options.method === "PUT") { writes += 1; return pendingWrite.promise; }
    if (url.includes("/token?")) { reads += 1; return Response.json({ token: "other token" }); }
    return Response.json({ resource: { id: "tunnel-a", item: { configSrc: "cloudflare" },
      extras: { configuration: { source: "cloudflare", config: { ingress: [] } } } } });
  }, "tunnels");
  await actions.openDeveloperResourceDetail("tunnel-a");
  fields.set("config", '{"ingress":[]}');
  const saving = actions.submitTunnelConfiguration(submitEvent);
  try {
    await actions.loadTunnelToken();
    assert.equal(reads, 0);
    assert.equal(state.developerResourceTunnelToken, null);
    assert.equal(state.developerResourceDetailLoading, true);
    await actions.submitTunnelConfiguration(submitEvent);
    assert.equal(writes, 1);
  } finally {
    pendingWrite.resolve(Response.json({ result: {} }));
    await saving;
  }
  assert.equal(state.developerResourceDetailLoading, false);
});
