import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { bindEvents } from "../public/js/events.js";
import { state } from "../public/js/state.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";
import { DeveloperResourcesController } from "../src/controllers/developer-resources-controller.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "1".repeat(32);
const namespaceId = "2".repeat(32);
const otherNamespaceId = "3".repeat(32);
const namespacePath = `accounts/${accountId}/storage/kv/namespaces/${namespaceId}`;
const opaqueCursor = " opaque+/=?&%0A\r\n中文 ";

function createBackend(pages) {
  const requests = [];
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get(path, options = {}) {
      requests.push({ path, options });
      if (path === "accounts") {
        return { result: [{ id: accountId }] };
      }
      if (!path.endsWith("/keys")) {
        return { result: { id: namespaceId, title: "Test namespace" } };
      }
      assert.equal(path, `${namespacePath}/keys`);
      const result = typeof pages === "function" ? await pages(options) : pages.get(options.cursor || "");
      if (result instanceof Error) {
        throw result;
      }
      assert.ok(result, `unexpected cursor: ${JSON.stringify(options.cursor)}`);
      return result;
    },
  } });
  const controller = new DeveloperResourcesController({ developerResourcesService: service });
  const fetch = async (path) => {
    try {
      const url = new URL(path, "https://panel.test");
      const result = await controller.detail({ params: { type: "kv", resourceId: namespaceId }, url });
      return Response.json(result.body, { status: result.statusCode });
    } catch (error) {
      return Response.json({ error: error.message }, { status: error.statusCode || 500 });
    }
  };
  return { service, controller, requests, fetch };
}

function page(names, cursor = "") {
  return { result: names.map((name) => ({ name })), result_info: { cursor } };
}

function detail(names, cursor = "", id = namespaceId) {
  return { resource: { id, type: "kv", extras: { keys: names.map((name) => ({ name })), keysCursor: cursor } } };
}

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete globalThis[name];
    }
  });
}

function setupFrontend(t, fetch) {
  const previousState = { ...state };
  t.after(() => Object.assign(state, previousState));
  const app = { innerHTML: "" };
  const moreButton = {
    addEventListener(event, listener) {
      assert.equal(event, "click");
      this.click = listener;
    },
  };
  replaceGlobal(t, "document", {
    querySelector(selector) {
      if (selector === "#app") return app;
      if (selector === "#kv-keys-load-more" && app.innerHTML.includes('id="kv-keys-load-more"')) return moreButton;
      return null;
    },
    querySelectorAll() { return []; },
  });
  replaceGlobal(t, "fetch", fetch);
  Object.assign(state, {
    mainSection: "kv",
    developerResourceAccountId: accountId,
    developerResourceAccounts: [{ id: accountId }],
    developerResourceActiveId: "",
    developerResourceDetail: null,
    developerResourceDetailLoading: false,
    developerResourceDetailNotice: "",
    developerResourceKvKey: "",
    developerResourceKvValue: "",
  });
  const actions = createDeveloperResourcesActions({ renderApp: renderDeveloperResourcesView });
  return { actions, app, moreButton };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("KV detail forwards an opaque cursor and keeps the listKvKeys array contract with a 50-key limit", async () => {
  const keys = [" name ", "a\r\n\0b", "literal%0A"];
  const backend = createBackend(new Map([
    ["", page(keys, opaqueCursor)],
    [opaqueCursor, page([], "next cursor")],
  ]));
  const result = await backend.service.listKvKeys(accountId, namespaceId, { limit: 1000 });
  assert.ok(Array.isArray(result));
  assert.deepEqual(result.map((key) => key.name), keys);
  assert.equal(backend.requests.at(-1).options.limit, 50);

  const url = new URL("https://panel.test/detail");
  url.searchParams.set("accountId", accountId);
  url.searchParams.set("cursor", opaqueCursor);
  const response = await backend.controller.detail({ params: { type: "kv", resourceId: namespaceId }, url });
  assert.deepEqual(response.body.resource.extras.keys, []);
  assert.equal(response.body.resource.extras.keysCursor, "next cursor");
  assert.deepEqual(backend.requests.at(-1).options, { prefix: undefined, cursor: opaqueCursor, limit: 50 });
});

test("KV rejects malformed and repeated upstream cursors with 502 and does not follow them", async () => {
  for (const cursor of [null, 42, {}, ["next"], "repeat"]) {
    const backend = createBackend(new Map([["repeat", page([], cursor)]]));
    await assert.rejects(
      backend.service.getDetail("kv", accountId, namespaceId, { cursor: "repeat" }),
      (error) => error.statusCode === 502
    );
    assert.equal(backend.requests.filter((request) => request.path.endsWith("/keys")).length, 1);
  }
});

test("KV load-more appends exact keys once, continues through empty pages, and transmits opaque cursors", async (t) => {
  const initial = Array.from({ length: 50 }, (_, index) => `key-${index}`);
  initial[0] = " name ";
  const added = ["name", "a\nb", "a\rb", "a\0b", "literal%0A"];
  const backend = createBackend(new Map([
    ["", page(initial, opaqueCursor)],
    [opaqueCursor, page([], "second+/=& cursor")],
    ["second+/=& cursor", page([initial[0], ...added])],
  ]));
  const browserRequests = [];
  const { actions, app, moreButton } = setupFrontend(t, async (url) => {
    browserRequests.push(url);
    return backend.fetch(url);
  });
  await actions.openDeveloperResourceDetail(namespaceId);
  assert.equal(state.developerResourceDetail.extras.keys.length, 50);
  assert.match(app.innerHTML, /id="kv-keys-load-more"/);
  bindEvents(actions);
  await moreButton.click();
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), initial);
  assert.equal(new URL(browserRequests.at(-1), "https://panel.test").searchParams.get("cursor"), opaqueCursor);
  assert.equal(state.developerResourceDetail.extras.keysCursor, "second+/=& cursor");
  assert.match(app.innerHTML, /id="kv-keys-load-more"/);
  await actions.loadMoreKvKeys();
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), [...initial, ...added]);
  assert.equal(state.developerResourceDetail.extras.keysCursor, "");
  assert.doesNotMatch(app.innerHTML, /id="kv-keys-load-more"/);
  for (const name of added) {
    assert.ok(app.innerHTML.includes(`data-kv-key="${encodeURIComponent(name)}"`));
  }
});

test("an empty initial KV page still offers load-more and reaches the next real key", async (t) => {
  const backend = createBackend(new Map([["", page([], "after tombstones")], ["after tombstones", page(["visible key"])]]));
  const { actions, app } = setupFrontend(t, backend.fetch);
  await actions.openDeveloperResourceDetail(namespaceId);
  assert.match(app.innerHTML, /本页暂无 Key，可继续加载/);
  assert.match(app.innerHTML, /加载更多/);
  await actions.loadMoreKvKeys();
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), ["visible key"]);
});

test("KV page failures retain keys and cursor for retry while concurrent load-more clicks share one request", async (t) => {
  const pending = deferred();
  let nextPageCalls = 0;
  const { actions, app } = setupFrontend(t, async (url) => {
    const cursor = new URL(url, "https://panel.test").searchParams.get("cursor");
    if (!cursor) return Response.json(detail(["saved"], "retry cursor"));
    nextPageCalls += 1;
    return nextPageCalls === 1 ? pending.promise : Response.json(detail(["after retry"]));
  });
  await actions.openDeveloperResourceDetail(namespaceId);
  const first = actions.loadMoreKvKeys();
  await actions.loadMoreKvKeys();
  assert.equal(nextPageCalls, 1);
  assert.match(app.innerHTML, /id="kv-keys-load-more"[^>]*disabled/);
  pending.resolve(Response.json({ error: "temporary KV failure" }, { status: 503 }));
  await first;
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), ["saved"]);
  assert.equal(state.developerResourceDetail.extras.keysCursor, "retry cursor");
  assert.match(state.developerResourceDetailNotice, /temporary KV failure/);
  assert.doesNotMatch(app.innerHTML, /id="kv-keys-load-more"[^>]*disabled/);
  await actions.loadMoreKvKeys();
  assert.equal(nextPageCalls, 2);
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), ["saved", "after retry"]);
});

test("KV cursor cycles stop further loads without changing the existing keys or cursor", async (t) => {
  const responses = [detail(["first"], "A"), detail(["second"], "B"), detail(["unexpected"], "A")];
  let calls = 0;
  const { actions, app } = setupFrontend(t, async () => Response.json(responses[calls++]));
  await actions.openDeveloperResourceDetail(namespaceId);
  await actions.loadMoreKvKeys();
  await actions.loadMoreKvKeys();
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), ["first", "second"]);
  assert.equal(state.developerResourceDetail.extras.keysCursor, "B");
  assert.match(state.developerResourceDetailNotice, /重复 cursor/);
  assert.doesNotMatch(app.innerHTML, /id="kv-keys-load-more"/);
  await actions.loadMoreKvKeys();
  assert.equal(calls, 3);
});

test("closing KV detail discards pending initial and next-page responses", async (t) => {
  const pendingInitial = deferred();
  const pendingPage = deferred();
  let calls = 0;
  const { actions } = setupFrontend(t, async () => {
    calls += 1;
    return calls === 1 ? pendingInitial.promise : calls === 2 ? Response.json(detail(["current"], "next")) : pendingPage.promise;
  });
  const first = actions.openDeveloperResourceDetail(namespaceId);
  actions.closeDeveloperResourceDetail();
  pendingInitial.resolve(Response.json(detail(["stale initial"], "stale")));
  await first;
  assert.equal(state.developerResourceDetail, null);
  assert.equal(state.developerResourceActiveId, "");
  await actions.openDeveloperResourceDetail(namespaceId);
  const more = actions.loadMoreKvKeys();
  actions.closeDeveloperResourceDetail();
  pendingPage.resolve(Response.json(detail(["stale page"])));
  await more;
  assert.equal(state.developerResourceDetail, null);
  assert.equal(state.developerResourceDetailNotice, "");
});

test("switching KV namespaces discards pending initial and next-page responses", async (t) => {
  const initial = deferred();
  const nextPage = deferred();
  let calls = 0;
  const { actions } = setupFrontend(t, async (url) => {
    calls += 1;
    if (calls === 1) return initial.promise;
    if (new URL(url, "https://panel.test").searchParams.has("cursor")) return nextPage.promise;
    return Response.json(detail(["other namespace"], "next", otherNamespaceId));
  });
  const first = actions.openDeveloperResourceDetail(namespaceId);
  await actions.openDeveloperResourceDetail(otherNamespaceId);
  initial.resolve(Response.json(detail(["stale initial"])));
  await first;
  assert.equal(state.developerResourceDetail.id, otherNamespaceId);
  const more = actions.loadMoreKvKeys();
  await actions.openDeveloperResourceDetail(namespaceId);
  const current = state.developerResourceDetail;
  nextPage.resolve(Response.json(detail(["stale page"])));
  await more;
  assert.equal(state.developerResourceDetail, current);
  assert.deepEqual(state.developerResourceDetail.extras.keys.map((key) => key.name), ["other namespace"]);
  assert.equal(state.developerResourceDetailNotice, "");
});
