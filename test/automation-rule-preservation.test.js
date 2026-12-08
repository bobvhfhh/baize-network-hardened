import assert from "node:assert/strict";
import { test } from "node:test";

import { automationFirewallDefinitions, automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { AutomationService } from "../src/services/cloudflare/automation-service.js";

const zoneId = "a".repeat(32);
const zoneName = "alpha.example";
const queryRule = automationFirewallDefinitions.blockQueryParams;

function createAutomation({ firewallRules = [], pageRules = [], confirm = (rule) => rule, paginate = false } = {}) {
  const storedFirewallRules = structuredClone(firewallRules);
  const storedPageRules = structuredClone(pageRules);
  const writes = [];
  let tieredCaching = "off";
  const service = new AutomationService({
    cloudflareClient: {
      async get(path, query = {}) {
        if (path === `zones/${zoneId}`) {
          return { result: { id: zoneId, name: zoneName } };
        }

        let rules;
        if (path.endsWith("/firewall/rules")) {
          rules = storedFirewallRules;
        } else if (path.endsWith("/pagerules")) {
          rules = storedPageRules;
        } else if (path.endsWith("/dns_records")) {
          rules = [];
        }
        if (rules) {
          const perPage = query.per_page || 50;
          const page = query.page || 1;
          return { result: structuredClone(paginate ? rules.slice((page - 1) * perPage, page * perPage) : rules),
            result_info: { total_count: rules.length, total_pages: paginate ? Math.ceil(rules.length / perPage) : 1 } };
        }

        if (path.endsWith("/cache/tiered_cache_smart_topology_enable")) {
          return { result: { value: tieredCaching } };
        }

        const settingId = path.split("/settings/")[1];
        const definition = automationSettingsById.get(settingId);
        assert.ok(definition, `Unexpected read: ${path}`);
        return { result: { id: settingId, value: definition.toApi ? definition.toApi(definition.fallback) : definition.fallback } };
      },
      async patch(path, body) {
        writes.push({ method: "PATCH", path, body: structuredClone(body) });
        if (path.endsWith("/cache/tiered_cache_smart_topology_enable")) {
          tieredCaching = body.value;
          return { result: confirm({ value: tieredCaching }) };
        }
        const rules = path.includes("/firewall/rules/") ? storedFirewallRules : storedPageRules;
        const rule = rules.find((item) => item.id === path.split("/").at(-1));
        assert.ok(rule, `Unexpected update: ${path}`);
        Object.assign(rule, structuredClone(body));
        return { result: confirm(structuredClone(rule)) };
      },
      async post(path, body) {
        writes.push({ method: "POST", path, body: structuredClone(body) });
        const rules = path.endsWith("/firewall/rules") ? storedFirewallRules : storedPageRules;
        const rule = { id: String(rules.length + 1).padStart(32, "0"), ...structuredClone(body) };
        rules.push(rule);
        return { result: confirm(structuredClone(rule)) };
      },
    },
  });

  return { service, writes, firewallRules: storedFirewallRules, pageRules: storedPageRules };
}

function manualQueryRule() {
  return {
    id: "b".repeat(32),
    action: "allow",
    description: "manual-allow",
    filter: {
      id: "c".repeat(32),
      description: "Manual query exception",
      expression: queryRule.expression,
      paused: false,
    },
    paused: false,
    priority: 5,
  };
}

test("automation page toggles preserve existing actions, targets and priority", async () => {
  const original = {
    id: "f".repeat(32),
    targets: [
      { target: "url", constraint: { operator: "matches", value: `${zoneName}/*` } },
      { target: "url", constraint: { operator: "matches", value: `https://${zoneName}/*` } },
    ],
    actions: [
      { id: "cache_level", value: "cache_everything" },
      { id: "edge_cache_ttl", value: 86400 },
      { id: "browser_cache_ttl", value: 7200 },
    ],
    status: "active",
    priority: 7,
  };
  const { service, writes, pageRules } = createAutomation({ pageRules: [original] });

  const disabled = await service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: false });
  assert.equal(disabled.pageRules.cacheAllPages.enabled, false);
  assert.deepEqual(writes[0], {
    method: "PATCH",
    path: `zones/${zoneId}/pagerules/${original.id}`,
    body: { status: "disabled" },
  });
  assert.deepEqual(pageRules, [{ ...original, status: "disabled" }]);

  const enabled = await service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: true });
  assert.equal(enabled.pageRules.cacheAllPages.enabled, true);
  assert.deepEqual(writes[1].body, { status: "active" });
  assert.deepEqual(pageRules, [original]);
});

test("automation creates its own firewall rule without taking over an equivalent manual allow rule", async () => {
  const original = manualQueryRule();
  const { service, writes, firewallRules } = createAutomation({ firewallRules: [original] });

  const enabled = await service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
  assert.deepEqual(firewallRules.find((rule) => rule.id === original.id), original);
  assert.equal(writes[0].method, "POST");
  assert.equal(writes[0].path, `zones/${zoneId}/firewall/rules`);
  const managedRule = firewallRules.find((rule) => rule.id !== original.id);
  assert.equal(managedRule.description, queryRule.description);
  assert.equal(managedRule.filter.description, queryRule.description);
  assert.equal(managedRule.action, "block");
  assert.equal(enabled.firewall.blockQueryParams.ruleId, managedRule.id);
  assert.equal(enabled.firewall.blockQueryParams.enabled, true);

  await service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
  const disabled = await service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: false });
  assert.equal(disabled.firewall.blockQueryParams.enabled, false);
  await service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });

  assert.equal(writes.filter((write) => write.method === "POST").length, 1);
  assert.equal(writes.slice(1).every((write) => write.path.endsWith(`/${managedRule.id}`)), true);
  assert.deepEqual(firewallRules.find((rule) => rule.id === original.id), original);
  assert.equal(firewallRules.length, 2);
});

test("an equivalent unmarked firewall rule neither enables the panel toggle nor changes when disabled", async () => {
  const original = manualQueryRule();
  const { service, writes, firewallRules } = createAutomation({ firewallRules: [original] });

  const state = await service.readFirewallState(zoneId);
  assert.equal(state.firewall.blockQueryParams.enabled, false);
  assert.equal(state.firewall.blockQueryParams.ruleId, "");
  await service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: false });
  assert.deepEqual(writes, []);
  assert.deepEqual(firewallRules, [original]);
});

test("automation recognizes the existing panel marker on either the rule or its filter", async () => {
  for (const filterMarker of [false, true]) {
    const manual = manualQueryRule();
    const managed = {
      ...manual,
      id: "d".repeat(32),
      action: "block",
      description: filterMarker ? "Managed query filter" : queryRule.description,
      filter: {
        ...manual.filter,
        id: "e".repeat(32),
        description: filterMarker ? queryRule.description : "Managed query filter",
        paused: true,
      },
      paused: true,
    };
    const { service, writes, firewallRules } = createAutomation({ firewallRules: [manual, managed] });

    await service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
    assert.deepEqual(writes.map(({ method, path }) => [method, path]), [
      ["PATCH", `zones/${zoneId}/firewall/rules/${managed.id}`],
    ]);
    assert.deepEqual(firewallRules.find((rule) => rule.id === manual.id), manual);
  }
});

const managedPageRule = { id: "f".repeat(32), status: "active",
  targets: [{ target: "url", constraint: { operator: "matches", value: `${zoneName}/*` } }],
  actions: [{ id: "cache_level", value: "cache_everything" }] };

for (const [module, field, update, read, key, healthy] of [
  ["firewall", "firewallRules", "updateFirewallToggle", "readFirewallState", "blockQueryParams", manualQueryRule()],
  ["page rules", "pageRules", "updatePageRuleToggle", "readPageRulesState", "cacheAllPages", managedPageRule],
]) {
  for (const malformed of [null, {}]) {
    test(`automation ${module} rejects a malformed second page before any write`, async () => {
      const firstPage = Array.from({ length: 50 }, (_, index) => ({ ...healthy, id: String(index + 1).padStart(32, "0") }));
      const api = createAutomation({ [field]: [...firstPage, malformed], paginate: true });
      await assert.rejects(api.service[update](zoneId, key, { enabled: true }), (error) => error.statusCode === 502);
      assert.deepEqual(api.writes, []);
      assert.equal((await api.service[read](zoneId)).warnings.length, 1);
    });
  }
}

for (const module of ["firewall", "page rules"]) {
  for (const existing of [false, true]) {
    for (const [label, confirm] of [
      ["missing result", () => undefined], ["empty result", () => ({})],
      ["wrong state", (rule) => module === "firewall"
        ? { ...rule, paused: true } : { ...rule, status: "disabled" }],
      ...(existing ? [["wrong ID", (rule) => ({ ...rule, id: "e".repeat(32) })]] : []),
    ]) {
      test(`automation ${module} ${existing ? "update" : "create"} rejects ${label} confirmation`, async () => {
        const api = createAutomation({ confirm,
          firewallRules: module === "firewall" && existing
            ? [{ ...manualQueryRule(), description: queryRule.description, action: "block", paused: true }] : [],
          pageRules: module === "page rules" && existing ? [{ ...managedPageRule, status: "disabled" }] : [],
        });
        await assert.rejects(module === "firewall"
          ? api.service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true })
          : api.service.updatePageRuleToggle(zoneId, "cacheAllPages", { enabled: true }),
        (error) => error.statusCode === 502);
        assert.equal(api.writes.length, 1);
      });
    }
  }
}

test("automation firewall accepts the API's one-item array confirmation", async () => {
  const api = createAutomation({ confirm: (rule) => [rule] });
  const result = await api.service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
  assert.equal(result.firewall.blockQueryParams.enabled, true);
});

for (const [label, result] of [["missing", undefined], ["empty", {}], ["wrong value", { value: "off" }]]) {
  test(`automation tiered caching rejects ${label} confirmation`, async () => {
    const api = createAutomation({ confirm: () => result });
    await assert.rejects(api.service.updateTieredCaching(zoneId, { enabled: true }), (error) => error.statusCode === 502);
    assert.equal(api.writes.length, 1);
  });
}

test("automation tiered caching accepts a matching confirmation", async () => {
  const api = createAutomation();
  const result = await api.service.updateTieredCaching(zoneId, { enabled: true });
  assert.deepEqual(result.tieredCaching, { supported: true, enabled: true });
});

for (const [module, field, update, read, malformedItems] of [
  ["firewall", "firewallRules", "updateFirewallToggle", "readFirewallState", [
    null, {}, [], "invalid", { ...manualQueryRule(), id: 123 },
    { ...manualQueryRule(), filter: null }, { ...manualQueryRule(), filter: { expression: 123 } },
  ]],
  ["page rules", "pageRules", "updatePageRuleToggle", "readPageRulesState", [
    null, {}, [], "invalid", { ...managedPageRule, id: 123 },
    { ...managedPageRule, targets: [null] }, { ...managedPageRule, actions: [null] },
  ]],
]) {
  for (const [index, item] of malformedItems.entries()) {
    test(`automation ${module} malformed item ${index + 1} stops toggle writes`, async () => {
      const api = createAutomation({ [field]: [item] });
      await assert.rejects(api.service[update](zoneId, module === "firewall" ? "blockQueryParams" : "cacheAllPages",
        { enabled: true }), (error) => error.statusCode === 502 && /格式异常/.test(error.message));
      assert.deepEqual(api.writes, []);
    });

    test(`automation ${module} malformed item ${index + 1} produces a format warning`, async () => {
      const api = createAutomation({ [field]: [item] });
      const result = await api.service[read](zoneId);
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /格式异常/);
      assert.doesNotMatch(result.warnings[0], /TypeError|Cannot read/);
    });
  }
}
