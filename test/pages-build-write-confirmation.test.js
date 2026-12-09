import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "a".repeat(32);
const projectName = "sample-pages";
const project = { id: "project-id", name: projectName, production_branch: "release", build_config: {
  build_command: "npm run build", destination_dir: "dist", root_dir: "src",
} };
const input = { productionBranch: "release", buildCommand: "npm run build", destinationDir: "dist", rootDir: "src" };

function fixture(result, readResult = project) {
  const requests = [];
  const client = new CloudflareClient({ authType: "api_token", apiToken: "pages-write-confirmation-test-token",
    async fetchImpl(url, options) {
      requests.push({ path: url.pathname, method: options.method, body: options.body ? JSON.parse(options.body) : undefined });
      if (url.pathname.endsWith("/accounts")) {
        return Response.json({ success: true, result: [{ id: accountId }] });
      }
      assert.ok(url.pathname.endsWith(`/pages/projects/${projectName}`));
      assert.ok(["GET", "PATCH"].includes(options.method));
      return Response.json({ success: true, result: options.method === "PATCH" ? result : readResult });
    },
  });
  return { service: new DeveloperResourcesService({ cloudflareClient: client }), requests };
}

for (const [name, result] of [
  ["another project", { ...project, name: "another-project" }],
  ["stale production branch", { ...project, production_branch: "main" }],
  ["stale build command", { ...project, build_config: { ...project.build_config, build_command: "old command" } }],
  ["stale destination", { ...project, build_config: { ...project.build_config, destination_dir: "public" } }],
  ["stale root", { ...project, build_config: { ...project.build_config, root_dir: "." } }],
  ["null nonempty command", { ...project, build_config: { ...project.build_config, build_command: null } }],
]) {
  test(`Pages rejects a confirmed response containing ${name}`, async () => {
    const api = fixture(result);
    await assert.rejects(api.service.updatePagesBuildConfig(accountId, projectName, input), { statusCode: 502 });
  });
}

test("Pages accepts exactly confirmed submitted fields and preserves multiline commands", async () => {
  const command = " \nbuild\r\nnext\0 ";
  const api = fixture({ ...project, build_config: { ...project.build_config, build_command: command } });
  const result = await api.service.updatePagesBuildConfig(accountId, projectName, { buildCommand: command });
  assert.equal(result.item.buildConfig.buildCommand, command);
  assert.deepEqual(api.requests.filter(({ method }) => method === "PATCH").map(({ body }) => body), [
    { build_config: { build_command: command } },
  ]);
});

test("Pages branch-only confirmation accepts an omitted optional build configuration", async () => {
  const api = fixture({ id: project.id, name: projectName, production_branch: "release" });
  const result = await api.service.updatePagesBuildConfig(accountId, projectName, { productionBranch: "release" });
  assert.equal(result.item.productionBranch, "release");
  assert.equal(result.item.buildConfig, null);
  assert.equal(api.requests.filter(({ method, path }) => method === "GET" && !path.endsWith("/accounts")).length, 0);
});

test("Pages accepts null build fields when explicitly clearing a configuration value", async () => {
  const api = fixture({ ...project, build_config: { ...project.build_config, build_command: null } });
  const result = await api.service.updatePagesBuildConfig(accountId, projectName, { buildCommand: "" });
  assert.equal(result.item.buildConfig.buildCommand, "");
});

for (const result of [
  { id: project.id, name: projectName },
  { id: project.id, name: projectName, production_branch: "release", build_config: {} },
  { id: project.id, production_branch: "release", build_config: project.build_config },
]) {
  test(`Pages re-reads optional confirmation fields omitted from ${JSON.stringify(result)}`, async () => {
    const api = fixture(result);
    const saved = await api.service.updatePagesBuildConfig(accountId, projectName, input);
    assert.equal(saved.item.productionBranch, "release");
    assert.equal(saved.item.buildConfig.buildCommand, "npm run build");
    assert.equal(api.requests.filter(({ method, path }) => method === "GET" && !path.endsWith("/accounts")).length, 1);
  });
}

for (const readResult of [
  { name: projectName },
  { ...project, name: "another-project" },
  { ...project, production_branch: "main" },
]) {
  test(`Pages rejects an unconfirmed re-read ${JSON.stringify(readResult)}`, async () => {
    const api = fixture({ name: projectName }, readResult);
    await assert.rejects(api.service.updatePagesBuildConfig(accountId, projectName, input), { statusCode: 502 });
  });
}
