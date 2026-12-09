import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { state } from "../public/js/state.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "1".repeat(32);
const namespaceId = "2".repeat(32);
const buildConfig = {
  productionBranch: "release", buildCommand: "pnpm run build", destinationDir: "dist/client", rootDir: "web",
};
const submitEvent = { preventDefault() {} };

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
}

function decodeHtml(value) {
  return value.replaceAll("&quot;", '"').replaceAll("&#039;", "'").replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

function formFields(html, formId) {
  const fields = new Map();
  const body = html.match(new RegExp(`<form[^>]*id="${formId}"[^>]*>([\\s\\S]*?)</form>`))?.[1] || "";
  for (const match of body.matchAll(/<input\b([^>]*)>/g)) {
    const name = match[1].match(/\bname="([^"]*)"/)?.[1];
    if (name) fields.set(name, decodeHtml(match[1].match(/\bvalue="([^"]*)"/)?.[1] || ""));
  }
  for (const match of body.matchAll(/<textarea\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/g)) {
    // HTML parsing normalizes line endings and NUL and ignores one leading textarea newline.
    fields.set(match[1], decodeHtml(match[2]).replaceAll("\r\n", "\n").replaceAll("\r", "\n")
      .replaceAll("\0", "\ufffd").replace(/^\n/, ""));
  }
  return fields;
}

function setup(t, type = "pages", config = buildConfig) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  const app = { innerHTML: "" };
  const overrides = new Map();
  const requests = [];
  let readResponse = null;
  const detail = () => ({ type, id: type === "pages" ? "sample-pages" : namespaceId,
    item: { badge: "release", productionBranch: "release", buildConfig: config }, extras: { keys: [] } });
  replaceGlobal(t, "document", { querySelector(selector) {
    if (selector === "#app") return app;
    return { fields: formFields(app.innerHTML, selector.slice(1)) };
  } });
  replaceGlobal(t, "FormData", class {
    constructor(form) { this.fields = new Map([...form.fields, ...overrides]); }
    get(name) { return this.fields.get(name) ?? null; }
  });
  replaceGlobal(t, "fetch", async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (readResponse && String(url).includes("/values?") && !options.method) return readResponse();
    return Response.json(String(url).includes("/detail") ? { resource: detail() } : { result: {} });
  });
  Object.assign(state, {
    mainSection: type, view: "domains", activeCloudflareAccountId: "panel-a", csrfToken: "session-a",
    developerResourceType: type, developerResourceLoadedType: type, developerResourceAccountId: accountId,
    developerResourceAccounts: [{ id: accountId }], developerResourceActiveId: detail().id,
    developerResourceDetail: detail(), developerResourceDetailLoading: false, developerResourceLoading: false,
    developerResourceDetailNotice: "", developerResourceKvKey: "payload", developerResourceKvValue: "",
  });
  const actions = createDeveloperResourcesActions({ renderApp: renderDeveloperResourcesView });
  renderDeveloperResourcesView();
  return { actions, app, overrides, requests, setReadResponse(value) { readResponse = value; } };
}

function pagesService(project) {
  return new DeveloperResourcesService({ cloudflareClient: {
    async get(path) {
      if (path === "accounts") return { result: [{ id: accountId }] };
      if (path.endsWith("/domains") || path.endsWith("/deployments")) return { result: [] };
      return { result: project };
    },
  } });
}

test("Pages detail retains the loaded build configuration for editing", async () => {
  const detail = await pagesService({ name: "sample-pages", production_branch: "release", build_config: {
    build_command: "pnpm run build", destination_dir: "dist/client", root_dir: "web", web_analytics_tag: "existing-tag",
  } }).getDetail("pages", accountId, "sample-pages");
  assert.deepEqual(detail.item.buildConfig, buildConfig);
});

test("Pages missing or malformed loaded configuration stays unavailable", async () => {
  for (const value of [undefined, null, [], "invalid", { destination_dir: 5 }]) {
    const detail = await pagesService({ name: "sample-pages", production_branch: "release",
      ...(value === undefined ? {} : { build_config: value }) }).getDetail("pages", accountId, "sample-pages");
    assert.equal(detail.item.buildConfig, null, JSON.stringify(value));
  }
  const detail = await pagesService({ name: "sample-pages", production_branch: "release", build_config: {} })
    .getDetail("pages", accountId, "sample-pages");
  assert.deepEqual(detail.item.buildConfig, { productionBranch: "release", buildCommand: "", destinationDir: "", rootDir: "" });
  const nullable = await pagesService({ name: "sample-pages", production_branch: "release",
    build_config: { build_command: null, destination_dir: null, root_dir: null } })
    .getDetail("pages", accountId, "sample-pages");
  assert.deepEqual(nullable.item.buildConfig, { productionBranch: "release", buildCommand: "", destinationDir: "", rootDir: "" });
});

test("Pages branch-only edits submit only the changed branch and preserve build fields", async (t) => {
  const { actions, app, overrides, requests } = setup(t);
  assert.deepEqual(Object.fromEntries(formFields(app.innerHTML, "pages-build-form")), buildConfig);
  overrides.set("productionBranch", "next");
  await actions.submitPagesBuildConfig(submitEvent);
  assert.deepEqual(requests.find(({ method }) => method === "PATCH")?.body, { accountId, productionBranch: "next" });
});

test("Pages unchanged settings issue no request, while explicit field clearing remains possible", async (t) => {
  const { actions, overrides, requests } = setup(t);
  await actions.submitPagesBuildConfig(submitEvent);
  assert.equal(requests.length, 0);
  overrides.set("buildCommand", "");
  await actions.submitPagesBuildConfig(submitEvent);
  assert.deepEqual(requests.find(({ method }) => method === "PATCH")?.body, { accountId, buildCommand: "" });
});

test("Pages without build configuration can edit only the successfully loaded branch", async (t) => {
  const { actions, app, overrides, requests } = setup(t, "pages", null);
  assert.match(app.innerHTML, /name="buildCommand"[^>]*disabled/);
  assert.match(app.innerHTML, /此项目未返回可编辑的构建配置/);
  overrides.set("productionBranch", "next");
  overrides.set("buildCommand", "cannot be sent without a loaded configuration");
  await actions.submitPagesBuildConfig(submitEvent);
  assert.deepEqual(requests.find(({ method }) => method === "PATCH")?.body, { accountId, productionBranch: "next" });
});

test("Pages refuses saving when neither branch nor build configuration was loaded", async (t) => {
  const { actions, app, overrides, requests } = setup(t, "pages", null);
  state.developerResourceDetail.item.productionBranch = null;
  renderDeveloperResourcesView();
  assert.match(app.innerHTML, /type="submit" disabled>保存构建配置/);
  overrides.set("productionBranch", "next");
  await actions.submitPagesBuildConfig(submitEvent);
  assert.equal(requests.length, 0);
  assert.match(state.developerResourceDetailNotice, /配置.*读取|配置.*加载/);
});

test("Pages encoded field editing preserves multiline commands and rejects malformed JSON", async (t) => {
  const loaded = { ...buildConfig, buildCommand: "\ncmd\r\nnext\0" };
  const { actions, app, overrides, requests } = setup(t, "pages", loaded);
  const fields = formFields(app.innerHTML, "pages-build-form");
  assert.equal(fields.get("buildCommandEncoding"), "json");
  assert.equal(fields.get("buildCommand"), JSON.stringify(loaded.buildCommand));
  overrides.set("productionBranch", "next");
  await actions.submitPagesBuildConfig(submitEvent);
  assert.deepEqual(requests.find(({ method }) => method === "PATCH")?.body, { accountId, productionBranch: "next" });
  requests.length = 0;
  overrides.set("buildCommand", '"broken');
  await actions.submitPagesBuildConfig(submitEvent);
  assert.equal(requests.length, 0);
  assert.match(state.developerResourceDetailNotice, /JSON/);
});

test("Pages backend patches only supplied fields and retains exact command text", async () => {
  const writes = [];
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async patch(path, body) {
      writes.push({ path, body });
      return { result: { name: "sample-pages", production_branch: "next", ...body } };
    },
  } });
  await service.updatePagesBuildConfig(accountId, "sample-pages", { productionBranch: "next" });
  await service.updatePagesBuildConfig(accountId, "sample-pages", { buildCommand: "" });
  const command = " \ncommand\r\nnext\0 ";
  await service.updatePagesBuildConfig(accountId, "sample-pages", { buildCommand: command });
  assert.deepEqual(writes.map(({ body }) => body), [
    { production_branch: "next" }, { build_config: { build_command: "" } },
    { build_config: { build_command: command } },
  ]);
});

test("Pages malformed edits are rejected before account lookups or writes", async () => {
  let calls = 0;
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { calls += 1; return { result: [{ id: accountId }] }; },
    async patch() { calls += 1; return { result: {} }; },
  } });
  for (const input of [{ productionBranch: "" }, { productionBranch: null }, { buildCommand: {} },
    { destinationDir: ["dist"] }, { rootDir: null }, { buildCommand: "bad\ud800" }]) {
    await assert.rejects(service.updatePagesBuildConfig(accountId, "sample-pages", input), error => error.statusCode === 400);
    assert.equal(calls, 0);
  }
});

test("KV textarea roundtrips preserve leading newlines, CRLF, CR, NUL, BOM and quoted text", async (t) => {
  const { actions, app, requests } = setup(t, "kv");
  for (const value of ["\nleading newline", "one\r\ntwo", "one\rtwo", "zero\0byte", "\ufeffBOM", 'quote " slash \\ & < >', "line\nnext", "ordinary text"]) {
    state.developerResourceKvValue = value;
    renderDeveloperResourcesView();
    const fields = formFields(app.innerHTML, "kv-value-form");
    const encoded = fields.get("valueEncoding") === "json";
    assert.equal(encoded ? JSON.parse(fields.get("value")) : fields.get("value"), value);
    requests.length = 0;
    await actions.submitKvValue(submitEvent);
    assert.equal(requests.find(({ method }) => method === "PUT")?.body.value, value);
  }
});

test("KV invalid JSON or non-string JSON edits never issue a write", async (t) => {
  const { actions, app, overrides, requests } = setup(t, "kv");
  state.developerResourceKvValue = "\nleading newline";
  renderDeveloperResourcesView();
  assert.match(app.innerHTML, /Value（JSON 字符串）/);
  for (const value of ['"broken', "42", "null", "[]", "{}", '"\\ud800"']) {
    overrides.set("value", value);
    await actions.submitKvValue(submitEvent);
    assert.equal(requests.length, 0, value);
    assert.match(state.developerResourceDetailNotice, /Value.*JSON|Value.*Unicode/);
  }
});

test("KV JSON edits can produce an ordinary value and switch back to text editing", async (t) => {
  const { actions, app, overrides, requests } = setup(t, "kv");
  state.developerResourceKvValue = "zero\0byte";
  renderDeveloperResourcesView();
  overrides.set("value", JSON.stringify("ordinary edited text"));
  await actions.submitKvValue(submitEvent);
  assert.equal(requests.find(({ method }) => method === "PUT")?.body.value, "ordinary edited text");
  assert.equal(state.developerResourceKvValue, "ordinary edited text");
  assert.equal(formFields(app.innerHTML, "kv-value-form").has("valueEncoding"), false);
});

test("KV failed binary or network reads clear the target and prevent an unchanged empty overwrite", async (t) => {
  const { actions, requests, setReadResponse } = setup(t, "kv");
  for (const read of [
    () => Response.json({ error: "KV Value is not valid UTF-8" }, { status: 415 }),
    () => { throw new Error("synthetic network failure"); },
  ]) {
    requests.length = 0;
    setReadResponse(read);
    await actions.readKvValue("existing-binary");
    assert.equal(state.developerResourceKvKey, "");
    assert.equal(state.developerResourceKvValue, "");
    await actions.submitKvValue(submitEvent);
    assert.equal(requests.filter(({ method }) => method === "PUT").length, 0);
  }
  setReadResponse(() => Response.json({ value: { key: "empty-text", value: "" } }));
  await actions.readKvValue("empty-text");
  assert.equal(state.developerResourceKvKey, "empty-text");
  assert.equal(state.developerResourceKvValue, "");
  await actions.submitKvValue(submitEvent);
  assert.deepEqual(requests.find(({ method }) => method === "PUT")?.body, { accountId, key: "empty-text", value: "" });
});

test("a late failed KV read cannot clear the new resource's current target", async (t) => {
  const { actions, requests, setReadResponse } = setup(t, "kv");
  let fail;
  setReadResponse(() => new Promise(resolve => { fail = resolve; }));
  const previousRead = actions.readKvValue("old-binary");
  await actions.openDeveloperResourceDetail("other-namespace");
  setReadResponse(() => Response.json({ value: { value: "current value" } }));
  await actions.readKvValue("current-key");
  fail(Response.json({ error: "old invalid UTF-8" }, { status: 415 }));
  await previousRead;
  assert.equal(state.developerResourceActiveId, "other-namespace");
  assert.equal(state.developerResourceKvKey, "current-key");
  assert.equal(state.developerResourceKvValue, "current value");
  assert.equal(requests.filter(({ method }) => method === "PUT").length, 0);
});

test("KV strict UTF-8 reads retain BOM and reject bytes that would decode with replacement", async () => {
  for (const [bytes, expected] of [
    [new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), "\ufeffa"],
    [new TextEncoder().encode("valid\0\r\n🔑"), "valid\0\r\n🔑"],
    [new Uint8Array(), ""],
  ]) {
    const service = new DeveloperResourcesService({ cloudflareClient: {
      async get() { return { result: [{ id: accountId }] }; },
      async getRaw() { return new Response(bytes); },
    } });
    const value = await service.getKvValue(accountId, namespaceId, "payload");
    assert.equal(value.value, expected);
    assert.deepEqual(new TextEncoder().encode(value.value), bytes);
  }
  for (const bytes of [new Uint8Array([0xff, 0xfe]), new Uint8Array([0xc0, 0x80]), new Uint8Array([0xed, 0xa0, 0x80])]) {
    const service = new DeveloperResourcesService({ cloudflareClient: {
      async get() { return { result: [{ id: accountId }] }; },
      async getRaw() { return new Response(bytes); },
    } });
    await assert.rejects(service.getKvValue(accountId, namespaceId, "payload"), error => error.statusCode === 415);
  }
});

test("KV rejects lone-surrogate values before any upstream request", async () => {
  let calls = 0;
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { calls += 1; return { result: [{ id: accountId }] }; },
    async putRaw() { calls += 1; return Response.json({ success: true }); },
  } });
  await assert.rejects(service.putKvValue(accountId, namespaceId, { key: "payload", value: "bad\ud800" }),
    error => error.statusCode === 400);
  assert.equal(calls, 0);
});
