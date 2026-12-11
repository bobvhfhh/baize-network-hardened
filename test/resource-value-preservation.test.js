import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { gzipSync } from "node:zlib";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { state } from "../public/js/state.js";
import { DeveloperResourcesController } from "../src/controllers/developer-resources-controller.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";
import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";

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
  let writeResponse = null;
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
    if (writeResponse && options.method === "PUT") return writeResponse();
    return Response.json(String(url).includes("/detail") ? { resource: detail() } : { result: {} });
  });
  Object.assign(state, {
    mainSection: type, view: "domains", activeCloudflareAccountId: "panel-a", csrfToken: "session-a",
    developerResourceType: type, developerResourceLoadedType: type, developerResourceAccountId: accountId,
    developerResourceAccounts: [{ id: accountId }], developerResourceActiveId: detail().id,
    developerResourceDetail: detail(), developerResourceDetailLoading: false, developerResourceLoading: false,
    developerResourceDetailNotice: "", developerResourceKvKey: "payload", developerResourceKvValue: "",
    developerResourceKvDraft: null,
  });
  const actions = createDeveloperResourcesActions({ renderApp: renderDeveloperResourcesView });
  renderDeveloperResourcesView();
  return { actions, app, overrides, requests, setReadResponse(value) { readResponse = value; },
    setWriteResponse(value) { writeResponse = value; } };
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

for (const [status, value] of [[413, "\nlarge\0draft"], [503, "unsaved <text> & retry"]]) {
  test(`KV save ${status} preserves the rendered key and value for retry`, async (t) => {
    const { actions, app, overrides, requests, setWriteResponse } = setup(t, "kv");
    state.developerResourceKvValue = status === 413 ? "\nloaded value" : "loaded value";
    renderDeveloperResourcesView();
    overrides.set("key", "edited-key");
    overrides.set("value", status === 413 ? JSON.stringify(value) : value);
    setWriteResponse(() => Response.json({ error: "save rejected" }, { status }));
    await actions.submitKvValue(submitEvent);
    overrides.clear();

    const fields = formFields(app.innerHTML, "kv-value-form");
    assert.equal(fields.get("key"), "edited-key");
    assert.equal(fields.get("valueEncoding") === "json" ? JSON.parse(fields.get("value")) : fields.get("value"), value);
    assert.equal(state.developerResourceDetailNotice, "save rejected");
    setWriteResponse(() => Response.json({ result: {} }));
    await actions.submitKvValue(submitEvent);
    assert.equal(requests.filter(({ method }) => method === "PUT").at(-1).body.value, value);
    assert.equal(state.developerResourceKvValue, value);
  });
}

test("KV invalid JSON drafts survive validation and clear when another key is read", async (t) => {
  const { actions, app, overrides, requests, setReadResponse } = setup(t, "kv");
  state.developerResourceKvValue = "zero\0byte";
  renderDeveloperResourcesView();
  overrides.set("value", '"unfinished');
  await actions.submitKvValue(submitEvent);
  overrides.clear();
  assert.equal(formFields(app.innerHTML, "kv-value-form").get("value"), '"unfinished');
  assert.match(state.developerResourceDetailNotice, /JSON/);
  assert.equal(requests.length, 0);
  setReadResponse(() => Response.json({ value: { value: "another value" } }));
  await actions.readKvValue("another-key");
  assert.equal(formFields(app.innerHTML, "kv-value-form").get("value"), "another value");
  assert.equal(state.developerResourceKvDraft, null);
});

test("deleting a key clears its failed-save draft and prevents the next save from recreating it", async (t) => {
  const { actions, app, overrides, requests, setWriteResponse } = setup(t, "kv");
  replaceGlobal(t, "window", { confirm: () => true });
  state.developerResourceKvValue = "loaded value";
  renderDeveloperResourcesView();
  overrides.set("value", "unsaved retry");
  setWriteResponse(() => Response.json({ error: "save rejected" }, { status: 503 }));
  await actions.submitKvValue(submitEvent);
  overrides.clear();
  assert.equal(state.developerResourceKvDraft?.keyText, "payload");

  const deleting = actions.deleteKvValue("payload");
  await deleting;
  assert.equal(requests.filter(({ method }) => method === "DELETE").length, 1);
  assert.equal(state.developerResourceKvDraft, null);
  assert.equal(state.developerResourceKvKey, "");
  assert.deepEqual(Object.fromEntries(formFields(app.innerHTML, "kv-value-form")), { key: "", value: "" });

  await actions.submitKvValue(submitEvent);
  assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
});

test("deleting the loaded key preserves a failed-save draft aimed at a different key", async (t) => {
  const { actions, app, overrides, setWriteResponse } = setup(t, "kv");
  replaceGlobal(t, "window", { confirm: () => true });
  state.developerResourceKvValue = "loaded value";
  renderDeveloperResourcesView();
  overrides.set("key", '"new-key"');
  overrides.set("keyEncoding", "json");
  overrides.set("value", "new value");
  setWriteResponse(() => Response.json({ error: "save rejected" }, { status: 503 }));
  await actions.submitKvValue(submitEvent);
  overrides.clear();

  await actions.deleteKvValue("payload");
  assert.equal(state.developerResourceKvKey, "");
  assert.equal(state.developerResourceKvDraft?.keyText, '"new-key"');
  assert.equal(formFields(app.innerHTML, "kv-value-form").get("key"), '"new-key"');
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

test("KV reads reject values larger than the text editor limit", async () => {
  let canceled = false;
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async getRaw() {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0x61]));
          controller.close();
        },
        cancel() { canceled = true; },
      }), { headers: { "Content-Length": String(5 * 1024 * 1024 + 1) } });
    },
  } });

  await assert.rejects(service.getKvValue(accountId, namespaceId, "large"), {
    statusCode: 413,
  });
  assert.equal(canceled, true);
});

test("KV streams without a declared length stop as soon as they exceed the text editor limit", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let chunksRead = 0;
  let canceled = false;
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async getRaw() {
      return new Response(new ReadableStream({
        pull(controller) {
          chunksRead += 1;

          if (chunksRead > 6) {
            controller.close();
            return;
          }

          controller.enqueue(chunk);
        },
        cancel() { canceled = true; },
      }, { highWaterMark: 0 }));
    },
  } });

  await assert.rejects(service.getKvValue(accountId, namespaceId, "unbounded"), {
    statusCode: 413,
  });
  assert.equal(chunksRead, 6);
  assert.equal(canceled, true);
});

test("KV reads accept values exactly at the text editor limit", async () => {
  const bytes = new Uint8Array(5 * 1024 * 1024).fill(0x61);
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async getRaw() { return new Response(bytes); },
  } });

  const result = await service.getKvValue(accountId, namespaceId, "at-limit");

  assert.equal(Buffer.byteLength(result.value, "utf8"), 5 * 1024 * 1024);
  assert.equal(result.value[0], "a");
  assert.equal(result.value.at(-1), "a");
});

test("KV limits decompressed response bytes instead of compressed Content-Length", async (t) => {
  const limit = 5 * 1024 * 1024;
  const server = createServer((request, response) => {
    const bytes = Buffer.alloc(request.url === "/over" ? limit + 1 : limit, 0x61);
    const compressed = gzipSync(bytes, { level: 0 });
    assert.ok(compressed.byteLength > limit);
    response.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": compressed.byteLength });
    response.end(compressed);
  });
  await listenOnFetchSafePort(server);
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async getRaw(path) { return fetch(`http://127.0.0.1:${server.address().port}/${path.endsWith("/over") ? "over" : "at"}`); },
  } });
  assert.equal(Buffer.byteLength((await service.getKvValue(accountId, namespaceId, "at")).value), limit);
  await assert.rejects(service.getKvValue(accountId, namespaceId, "over"), { statusCode: 413 });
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

test("KV accepts a value whose JSON-escaped body exceeds 256 KiB", async () => {
  const value = "\0".repeat(50 * 1024);
  const writes = [];
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async putRaw(path, body) {
      writes.push({ path, body });
      return Response.json({ success: true });
    },
  } });
  const controller = new DeveloperResourcesController({ developerResourcesService: service });
  const request = Readable.from([Buffer.from(JSON.stringify({ accountId, key: "payload", value }))]);

  const result = await controller.putKvValue({
    params: { resourceId: namespaceId },
    request,
    url: new URL("http://localhost/api/developer-resources/kv"),
  });

  assert.equal(result.statusCode, 200);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body, value);
});

test("KV write accepts exactly the text editor limit and rejects one additional UTF-8 byte", async () => {
  let writes = 0;
  let accountLookups = 0;
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get() {
      accountLookups += 1;
      return { result: [{ id: accountId }] };
    },
    async putRaw() {
      writes += 1;
      return Response.json({ success: true });
    },
  } });
  const atLimit = "a".repeat(5 * 1024 * 1024);
  const overLimit = `${atLimit}a`;

  await service.putKvValue(accountId, namespaceId, { key: "payload", value: atLimit });
  await assert.rejects(service.putKvValue(accountId, namespaceId, { key: "payload", value: overLimit }), {
    statusCode: 413,
    message: "该 KV Value 超过文本编辑器支持的 5 MiB 上限。",
  });
  assert.equal(writes, 1);
  assert.equal(accountLookups, 1);
});
