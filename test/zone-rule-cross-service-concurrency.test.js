import assert from "node:assert/strict";
import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { FirewallRulesService } from "../src/services/cloudflare/firewall-rules-service.js";
import { PageRulesService } from "../src/services/cloudflare/page-rules-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { HttpError } from "../src/lib/http-error.js";
import { ZoneRuleMutationQueue } from "../src/services/cloudflare/zone-rule-mutation-queue.js";

const zoneId = "a".repeat(32);
const ruleId = "b".repeat(32);
const otherZoneId = "f".repeat(32);
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  return Promise.withResolvers();
}

function settingResult(id) {
  const definition = automationSettingsById.get(id);
  assert.ok(definition, `Unexpected setting read: ${id}`);
  return { id, value: definition.toApi ? definition.toApi(definition.fallback) : definition.fallback };
}

function firewallFixture({ existing = false, rejectFirstWrite = false } = {}) {
  const entered = deferred();
  const release = deferred();
  const rules = existing ? [{
    id: ruleId,
    action: "block",
    description: "[auto-optimization] block-query-params",
    filter: {
      id: "c".repeat(32),
      description: "[auto-optimization] block-query-params",
      expression: "len(http.request.uri.query) gt 0",
      paused: false,
    },
    paused: false,
  }] : [];
  const writes = [];
  let holdFirstWrite = true;
  const response = (result) => Response.json({ success: true, result, result_info: { total_count: rules.length, total_pages: 1 } });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/",
    endpointMode: "custom-https",
    authType: "api_token",
    apiToken: "synthetic-zone-rule-token",
    async fetchImpl(url, options) {
      const segments = new URL(url).pathname.split("/").filter(Boolean);
      const zoneIndex = segments.indexOf("zones");
      const endpoint = segments.slice(zoneIndex + 2).join("/");
      if (options.method === "GET") {
        if (endpoint === "firewall/rules") return response(structuredClone(rules));
        if (endpoint === "pagerules") return response([]);
        if (endpoint === "dns_records") return response([]);
        if (endpoint === "cache/tiered_cache_smart_topology_enable") return response({ value: "off" });
        if (endpoint === "") return response({ id: zoneId, name: "example.com" });
        if (endpoint.startsWith("settings/")) return response(settingResult(segments.at(-1)));
        assert.fail(`Unexpected Cloudflare GET: ${endpoint}`);
      }
      const body = options.body === undefined ? undefined : JSON.parse(options.body);
      writes.push({ method: options.method, path: endpoint, body });
      if (holdFirstWrite) {
        holdFirstWrite = false;
        entered.resolve();
        await release.promise;
        if (rejectFirstWrite) return Response.json({ success: false, errors: [{ message: "write denied" }] }, { status: 403 });
      }
      if (options.method === "POST") {
        const created = { id: String(rules.length + 1).padStart(32, "0"), ...body };
        rules.push(created);
        return response(created);
      }
      if (options.method === "PATCH") {
        const current = rules.find((rule) => rule.id === segments.at(-1));
        assert.ok(current);
        Object.assign(current, body, body.filter ? { filter: { ...current.filter, ...body.filter } } : {});
        return response(current);
      }
      const index = rules.findIndex((rule) => rule.id === segments.at(-1));
      if (index < 0) return Response.json({ success: false }, { status: 404 });
      const [deleted] = rules.splice(index, 1);
      return response(deleted || { id: segments.at(-1) });
    },
  });
  const zoneRuleMutationQueue = new ZoneRuleMutationQueue();
  const automation = new AutomationService({ cloudflareClient: client, zoneRuleMutationQueue });
  return {
    automation,
    manual: new FirewallRulesService({ cloudflareClient: client, zoneRuleMutationQueue }),
    entered: entered.promise,
    release: release.resolve,
    writes,
    rules,
  };
}

function pageRuleFixture({ existing = false, rejectFirstWrite = false } = {}) {
  const entered = deferred();
  const release = deferred();
  const rules = existing ? [{
    id: ruleId,
    status: "active",
    targets: [{ target: "url", constraint: { operator: "matches", value: "example.com/*" } }],
    actions: [{ id: "cache_level", value: "cache_everything" }],
  }] : [];
  const writes = [];
  let holdFirstWrite = true;
  const response = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/",
    endpointMode: "custom-https",
    authType: "api_token",
    apiToken: "synthetic-zone-page-rule-token",
    async fetchImpl(url, options) {
      const segments = new URL(url).pathname.split("/").filter(Boolean);
      const zoneIndex = segments.indexOf("zones");
      const endpoint = segments.slice(zoneIndex + 2).join("/");
      if (options.method === "GET") {
        if (endpoint === "pagerules") return response(structuredClone(rules));
        if (endpoint === "firewall/rules") return response([]);
        if (endpoint === "dns_records") return response([]);
        if (endpoint === "cache/tiered_cache_smart_topology_enable") return response({ value: "off" });
        if (endpoint === "") return response({ id: zoneId, name: "example.com" });
        if (endpoint.startsWith("settings/")) return response(settingResult(segments.at(-1)));
        assert.ok(endpoint.startsWith("pagerules/"), `Unexpected Cloudflare GET: ${endpoint}`);
        return response(structuredClone(rules.find((rule) => rule.id === segments.at(-1))));
      }
      const body = options.body === undefined ? undefined : JSON.parse(options.body);
      writes.push({ method: options.method, path: endpoint, body });
      if (holdFirstWrite) {
        holdFirstWrite = false;
        entered.resolve();
        await release.promise;
        if (rejectFirstWrite) return Response.json({ success: false, errors: [{ message: "write denied" }] }, { status: 403 });
      }
      if (options.method === "POST") {
        const created = { id: String(rules.length + 1).padStart(32, "0"), ...body };
        rules.push(created);
        return response(created);
      }
      if (options.method === "PATCH") {
        const current = rules.find((rule) => rule.id === segments.at(-1));
        assert.ok(current);
        Object.assign(current, body);
        return response(current);
      }
      const index = rules.findIndex((rule) => rule.id === segments.at(-1));
      if (index < 0) return Response.json({ success: false }, { status: 404 });
      const [deleted] = rules.splice(index, 1);
      return response(deleted || { id: segments.at(-1) });
    },
  });
  const zoneRuleMutationQueue = new ZoneRuleMutationQueue();
  const automation = new AutomationService({ cloudflareClient: client, zoneRuleMutationQueue });
  return {
    automation,
    manual: new PageRulesService({ cloudflareClient: client, zoneRuleMutationQueue }),
    entered: entered.promise,
    release: release.resolve,
    writes,
    rules,
  };
}

const firewallManualInputs = {
  create: { type: "custom", action: "allow", target: "http.host eq \"example.com\"" },
  update: { type: "custom", action: "allow", target: "http.host eq \"changed.example.com\"" },
};

for (const operation of ["create", "update", "delete"]) {
  test(`firewall ${operation} waits for an automation toggle in the same Zone`, async () => {
    const api = firewallFixture({ existing: operation !== "create" });
    const automation = api.automation.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
    await api.entered;
    const manual = operation === "create"
      ? api.manual.createRule(zoneId, firewallManualInputs.create)
      : operation === "update"
        ? api.manual.updateRule(zoneId, ruleId, firewallManualInputs.update)
        : api.manual.deleteRule(zoneId, ruleId);
    await nextTurn();
    const writesWhileBlocked = api.writes.length;
    api.release();
    const outcomes = await Promise.allSettled([automation, manual]);
    assert.equal(writesWhileBlocked, 1, "manual firewall mutation must wait for automation");
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
    if (operation === "create") {
      assert.equal(api.rules.length, 2);
      assert.equal(api.rules[1].action, "allow");
    } else if (operation === "update") {
      assert.equal(api.rules[0].action, "allow");
      assert.equal(api.rules[0].filter.expression, 'http.host eq "changed.example.com"');
      assert.equal(outcomes[1].value.id, ruleId);
    } else {
      assert.deepEqual(api.rules, []);
      assert.equal(outcomes[1].value.id, ruleId);
    }
  });
}

const pageManualInput = { urlPattern: "example.com/private/*", cacheLevel: "bypass" };

for (const operation of ["create", "update", "delete"]) {
  test(`page rule ${operation} waits for an automation toggle in the same Zone`, async () => {
    const api = pageRuleFixture({ existing: operation !== "create" });
    const automation = api.automation.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: operation === "create" });
    await api.entered;
    const manual = operation === "create"
      ? api.manual.createRule(zoneId, pageManualInput)
      : operation === "update"
        ? api.manual.updateRule(zoneId, ruleId, { status: "active" })
        : api.manual.deleteRule(zoneId, ruleId);
    await nextTurn();
    const writesWhileBlocked = api.writes.length;
    api.release();
    const outcomes = await Promise.allSettled([automation, manual]);
    assert.equal(writesWhileBlocked, 1, "manual page-rule mutation must wait for automation");
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
    if (operation === "create") {
      assert.equal(api.rules.length, 2);
      assert.equal(api.rules[1].targets[0].constraint.value, "example.com/private/*");
    } else if (operation === "update") {
      assert.equal(api.rules[0].status, "active");
      assert.equal(outcomes[1].value.status, "active");
      assert.deepEqual(api.rules[0].actions, [{ id: "cache_level", value: "cache_everything" }]);
    } else {
      assert.deepEqual(api.rules, []);
      assert.equal(outcomes[1].value.id, ruleId);
    }
  });
}

for (const [label, fixture, toggle, manual] of [
  ["firewall", firewallFixture, (service) => service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true }),
    (service) => service.createRule(otherZoneId, firewallManualInputs.create)],
  ["page rules", pageRuleFixture, (service) => service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: true }),
    (service) => service.createRule(otherZoneId, pageManualInput)],
]) {
  test(`${label} writes in another Zone proceed while an automation toggle waits`, async () => {
    const api = fixture();
    const first = toggle(api.automation);
    await api.entered;
    let otherFinished = false;
    const other = manual(api.manual).then(() => { otherFinished = true; });
    await nextTurn();
    const completedBeforeRelease = otherFinished;
    api.release();
    const outcomes = await Promise.allSettled([first, other]);
    assert.equal(completedBeforeRelease, true);
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
  });
}

for (const [label, fixture, toggle, manual] of [
  ["firewall", firewallFixture, (service) => service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true }),
    (service) => service.createRule(zoneId, firewallManualInputs.create)],
  ["page rules", pageRuleFixture, (service) => service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: true }),
    (service) => service.createRule(zoneId, pageManualInput)],
]) {
  test(`${label} queue releases a waiting manual write after an automation error`, async () => {
    const api = fixture({ rejectFirstWrite: true });
    const first = toggle(api.automation);
    const rejected = assert.rejects(first, { statusCode: 403 });
    await api.entered;
    const later = manual(api.manual);
    await nextTurn();
    const writesWhileBlocked = api.writes.length;
    api.release();
    const outcomes = await Promise.allSettled([rejected, later]);
    assert.equal(writesWhileBlocked, 1);
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
    assert.equal(api.writes.length, 2);
  });
}

for (const operation of ["create", "update", "delete"]) {
  for (const [label, fixture, createInput, toggle] of [
    ["firewall", firewallFixture, firewallManualInputs.create,
      (service) => service.updateFirewallToggle(zoneId.toUpperCase(), "blockQueryParams", { enabled: true })],
    ["page rules", pageRuleFixture, pageManualInput,
      (service) => service.updatePageRuleToggle(zoneId.toUpperCase(), "cacheAllPages", { enabled: true })],
  ]) {
    test(`automation ${label} waits for an earlier manual ${operation} and reads its result`, async () => {
      const api = fixture({ existing: operation !== "create" });
      const manual = operation === "create" ? api.manual.createRule(zoneId, createInput)
        : operation === "update" ? api.manual.updateRule(zoneId, ruleId,
          label === "firewall" ? firewallManualInputs.update : { status: "disabled" })
          : api.manual.deleteRule(zoneId, ruleId);
      await api.entered;
      let toggleFinished = false;
      const automation = toggle(api.automation).then((result) => { toggleFinished = true; return result; });
      await nextTurn();
      const writesWhileBlocked = api.writes.length;
      const finishedWhileBlocked = toggleFinished;
      api.release();
      const outcomes = await Promise.allSettled([manual, automation]);
      assert.equal(writesWhileBlocked, 1);
      assert.equal(finishedWhileBlocked, false);
      assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
      const stateKey = label === "firewall" ? "firewall" : "pageRules";
      const ruleKey = label === "firewall" ? "blockQueryParams" : "cacheAllPages";
      assert.equal(outcomes[1].value[stateKey][ruleKey].enabled, true);
      if (operation === "delete") {
        assert.equal(api.rules.length, 1);
        assert.notEqual(api.rules[0].id, ruleId);
      }
    });
  }
}

for (const [label, fixture, manualInput, toggle] of [
  ["firewall", firewallFixture, firewallManualInputs.create,
    (service) => service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true })],
  ["page rules", pageRuleFixture, pageManualInput,
    (service) => service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: true })],
]) {
  test(`automation ${label} proceeds after an earlier manual mutation fails`, async () => {
    const api = fixture({ rejectFirstWrite: true });
    const rejected = assert.rejects(api.manual.createRule(zoneId, manualInput), { statusCode: 403 });
    await api.entered;
    const automation = toggle(api.automation);
    await nextTurn();
    const writesWhileBlocked = api.writes.length;
    api.release();
    const outcomes = await Promise.allSettled([rejected, automation]);
    assert.equal(writesWhileBlocked, 1);
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
    assert.equal(api.rules.length, 1);
  });
}

test("a queued manual firewall write runs before automation toggles submitted later", async () => {
  const api = firewallFixture();
  const first = api.automation.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
  await api.entered;
  const manual = api.manual.createRule(zoneId, firewallManualInputs.create);
  const later = api.automation.updateFirewallToggle(zoneId, "blockNonGetTraffic", { enabled: true });
  await nextTurn();
  const writesWhileBlocked = api.writes.length;
  api.release();
  const outcomes = await Promise.allSettled([first, manual, later]);
  assert.equal(writesWhileBlocked, 1);
  assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled", "fulfilled"]);
  assert.deepEqual(api.writes.map(({ body }) => body.description), [
    "[auto-optimization] block-query-params",
    "面板自定义表达式规则",
    "[auto-optimization] block-non-get-traffic",
  ]);
});

for (const operation of ["update", "delete"]) {
  test(`WAF rule ${operation} waits for ruleset creation to finish`, async () => {
    const entered = deferred();
    const release = deferred();
    const rulesetId = "c".repeat(32);
    const writes = [];
    const phase = "http_request_firewall_custom";
    const current = { id: rulesetId, phase, rules: [] };
    const input = { action: "block", expression: "true", description: "first" };
    const service = new FirewallRulesService({ cloudflareClient: {
      async get() { throw new HttpError(404, "missing"); },
      async post(path, body) {
        writes.push(path);
        entered.resolve();
        await release.promise;
        current.rules.push({ id: ruleId, ...body.rules[0] });
        return { result: structuredClone(current) };
      },
      async patch(path, body) {
        writes.push(path);
        assert.equal(current.rules.length, 1, "creation has finished before the update");
        Object.assign(current.rules[0], body);
        return { result: structuredClone(current) };
      },
      async delete(path) {
        writes.push(path);
        assert.equal(current.rules.length, 1, "creation has finished before the delete");
        current.rules = [];
        return { result: structuredClone(current) };
      },
    } });
    const first = service.createRulesetRule(zoneId, input);
    await entered.promise;
    const later = operation === "update"
      ? service.updateRulesetRule(zoneId.toUpperCase(), rulesetId, ruleId, { ...input, description: "updated", phase })
      : service.deleteRulesetRule(zoneId.toUpperCase(), rulesetId, ruleId);
    const completed = Promise.allSettled([first, later]);
    await nextTurn();
    const writesWhileBlocked = writes.length;
    release.resolve();
    const outcomes = await completed;
    assert.equal(writesWhileBlocked, 1);
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
    assert.equal(current.rules.length, operation === "update" ? 1 : 0);
    if (operation === "update") assert.equal(current.rules[0].description, "updated");
  });
}

test("concurrent WAF ruleset creation waits after a missing entrypoint read", async () => {
  const entered = deferred();
  const release = deferred();
  const writes = [];
  const rulesetId = "c".repeat(32);
  let currentRuleset = null;
  let firstEntrypointRead = true;
  const zoneRuleMutationQueue = new ZoneRuleMutationQueue();
  const client = {
    async get() {
      const snapshot = currentRuleset && structuredClone(currentRuleset);
      if (firstEntrypointRead) {
        firstEntrypointRead = false;
        entered.resolve();
        await release.promise;
      }
      if (snapshot) return { result: snapshot };
      throw new HttpError(404, "missing");
    },
    async post(path, body) {
      writes.push(path);
      if (path === `zones/${zoneId}/rulesets`) {
        if (currentRuleset) throw new HttpError(409, "entrypoint already exists");
        const rule = { id: "d".repeat(32), ...body.rules[0] };
        currentRuleset = { id: rulesetId, phase: body.phase, rules: [rule] };
      } else {
        const rule = { id: "e".repeat(32), ...body };
        currentRuleset.rules.push(rule);
      }
      return { result: currentRuleset };
    },
  };
  const service = new FirewallRulesService({ cloudflareClient: client, zoneRuleMutationQueue });
  const input = { action: "block", expression: "true", description: "concurrent" };
  const first = service.createRulesetRule(zoneId, { ...input, description: "first rule" });
  await entered.promise;
  const second = service.createRulesetRule(zoneId, { ...input, description: "second rule" });
  await nextTurn();
  const writesWhileBlocked = writes.length;
  release.resolve();
  const outcomes = await Promise.allSettled([first, second]);
  assert.equal(writesWhileBlocked, 0, "the second WAF create must wait for the first entrypoint read");
  assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
  assert.deepEqual(writes, [`zones/${zoneId}/rulesets`, `zones/${zoneId}/rulesets/${rulesetId}/rules`]);
  assert.deepEqual(currentRuleset.rules.map(({ description }) => description), ["first rule", "second rule"]);
});

for (const [kind, serviceName, toggle, createInput] of [
  ["firewall/rules", "firewallRulesService", (service) => service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true }), firewallManualInputs.create],
  ["pagerules", "pageRulesService", (service) => service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: true }), pageManualInput],
]) {
  test(`the application container shares its ${kind} queue with automation`, async (t) => {
    const originalFetch = globalThis.fetch;
    const rules = [];
    const entered = deferred();
    const release = deferred();
    const writes = [];
    globalThis.fetch = async (url, options = {}) => {
      const segments = new URL(url).pathname.split("/").filter(Boolean);
      const zoneIndex = segments.indexOf("zones");
      const endpoint = segments.slice(zoneIndex + 2).join("/");
      if (options.method === "GET") {
        if (endpoint === "") return Response.json({ success: true, result: { id: zoneId, name: "example.com" } });
        assert.equal(endpoint, kind);
        return Response.json({ success: true, result: structuredClone(rules), result_info: { total_count: rules.length, total_pages: 1 } });
      }
      const body = JSON.parse(options.body);
      writes.push({ method: options.method, endpoint, body });
      if (options.method === "POST") {
        if (writes.length === 1) {
          entered.resolve();
          await release.promise;
        }
        const created = { id: String(rules.length + 1).padStart(32, "0"), ...body };
        rules.push(created);
        return Response.json({ success: true, result: created });
      }
      throw new Error(`Unexpected Cloudflare request: ${options.method} ${endpoint}`);
    };
    const container = createContainer(createConfig({
      SQLITE_PATH: ":memory:",
      PANEL_SECRET_KEY: "synthetic-bootstrap-secret-key-material-32-bytes",
    }));
    t.after(() => {
      container.sqliteStore.close();
      globalThis.fetch = originalFetch;
    });
    container.cloudflareClient.setCredentials({ authType: "api_token", apiToken: "synthetic-bootstrap-token" });
    container.automationService.getState = async () => ({});
    const first = toggle(container.automationService);
    await entered.promise;
    const manual = container[serviceName].createRule(zoneId, createInput);
    await nextTurn();
    const writesWhileBlocked = writes.length;
    release.resolve();
    const outcomes = await Promise.allSettled([first, manual]);
    assert.deepEqual(outcomes.map(({ status }) => status), ["fulfilled", "fulfilled"]);
    assert.equal(writesWhileBlocked, 1);
    assert.equal(writes.length, 2);
  });
}
