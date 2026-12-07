import assert from "node:assert/strict";
import test from "node:test";

import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "1".repeat(32);
const workerName = "script-format";
const cases = [
  ["classic line comment", "classic", '// export default belongs to modules\naddEventListener("fetch", () => {});'],
  ["classic block comment", "classic", '/* export default */ addEventListener("fetch", () => {});'],
  ["classic string", "classic", 'const example = "export default"; addEventListener("fetch", () => {});'],
  ["classic template", "classic", 'const example = `export default ${1 + 1}`; addEventListener("fetch", () => {});'],
  ["classic regular expression", "classic", 'const example = /export default/; addEventListener("fetch", () => {});'],
  ["classic dynamic import", "classic", 'async function load() { return import("node:crypto"); } addEventListener("fetch", () => {});'],
  ["classic escaped string", "classic", 'const example = "export\\n default"; addEventListener("fetch", () => {});'],
  ["module default export", "module", 'export default { fetch() { return new Response("ok"); } };'],
  ["module named default export", "module", 'const handler = { fetch() { return new Response("ok"); } }; export { handler as default };'],
  ["module comment-separated export", "module", 'export /* comment */ default { fetch() { return new Response("ok"); } };'],
  ["module named class export", "module", 'export class DurableObject {}'],
  ["module static import", "module", 'import value from "./dependency.js"; const handler = { fetch() { return new Response(value); } }; export { handler as default };'],
  ["module top-level await", "module", 'await Promise.resolve(); const handler = { fetch() { return new Response("ok"); } }; export { handler as default };'],
  ["module import.meta", "module", 'const source = import.meta.url; const handler = { fetch() { return new Response(source); } }; export { handler as default };'],
];

function fixture() {
  const uploads = [];
  const service = new WorkersService({ cloudflareClient: {
    async get(path) {
      return path === "accounts" ? { result: [{ id: accountId }] } : { result: {
        bindings: [{ name: "API_KEY", type: "secret_text" }],
        compatibility_date: "2024-09-23",
        compatibility_flags: ["nodejs_compat"],
        limits: { cpu_ms: 100 },
      } };
    },
    async putMultipart(_path, form) {
      const metadata = JSON.parse(await form.get("metadata").text());
      const file = form.get(metadata.main_module || metadata.body_part);
      uploads.push({ metadata, file, source: await file.text() });
      return { result: { id: workerName } };
    },
  } });
  return { service, uploads };
}

for (const [name, expectedFormat, source] of cases) {
  test(`Worker multipart selects the JavaScript format and MIME for ${name}`, async () => {
    const { service, uploads } = fixture();
    await service.uploadWorker(accountId, workerName, { script: source });
    assert.equal(uploads.length, 1);
    const { metadata, file, source: uploadedSource } = uploads[0];
    assert.equal(metadata.main_module ? "module" : "classic", expectedFormat);
    assert.equal(file.type, expectedFormat === "module" ? "application/javascript+module" : "application/javascript");
    assert.equal(file.name, expectedFormat === "module" ? "worker.js" : "script");
    assert.equal(uploadedSource, source);
    assert.equal(Object.hasOwn(metadata, expectedFormat === "module" ? "body_part" : "main_module"), false);
    assert.deepEqual(metadata.keep_bindings, ["secret_text"]);
    assert.deepEqual(metadata.compatibility_flags, ["nodejs_compat"]);
    assert.deepEqual(metadata.limits, { cpu_ms: 100 });
    assert.equal(metadata.keep_assets, true);
  });
}

test("Worker format detection compiles uploaded source without executing it", async () => {
  const marker = "__workerFormatExecutionProbe";
  assert.equal(Object.hasOwn(globalThis, marker), false);
  const { service, uploads } = fixture();
  const source = `globalThis.${marker} = true; throw new Error("uploaded code executed");`;
  try {
    await service.uploadWorker(accountId, workerName, { script: source });
    assert.equal(uploads[0].metadata.body_part, "script");
    assert.equal(Object.hasOwn(globalThis, marker), false);
  } finally {
    delete globalThis[marker];
  }
});
