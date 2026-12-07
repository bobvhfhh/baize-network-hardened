import assert from "node:assert/strict";
import test from "node:test";

import { FirewallRulesService } from "../src/services/cloudflare/firewall-rules-service.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const zoneId = "a".repeat(32);
const ruleId = "b".repeat(32);
const accountId = "c".repeat(32);
const rulesetId = "ruleset-1";
const phase = "http_request_firewall_custom";
const legacyInput = { type: "custom", action: "block", target: 'http.host eq "example.com"' };
const modernInput = { action: "block", expression: 'http.host eq "example.com"', description: "test rule" };
const invalidValues = ["false", "true", 0, 1, null, {}, []];

function firewallFixture() {
  const writes = [];
  const ruleset = (rules = []) => ({ id: rulesetId, phase, rules });
  const write = async (path, body) => {
    writes.push({ path, body });
    return { result: path.includes("/rulesets/")
      ? ruleset([{ id: ruleId, ...body }])
      : { id: ruleId, ...body } };
  };
  return { writes, service: new FirewallRulesService({ cloudflareClient: {
    async get() { return { result: ruleset() }; }, post: write, patch: write,
  } }) };
}

for (const operation of ["create", "update"]) {
  test("legacy firewall " + operation + " rejects non-boolean paused values before writing", async () => {
    const { service, writes } = firewallFixture();
    for (const paused of invalidValues) {
      const input = { ...legacyInput, paused };
      await assert.rejects(operation === "create"
        ? service.createRule(zoneId, input)
        : service.updateRule(zoneId, ruleId, input), { statusCode: 400 });
    }
    assert.deepEqual(writes, []);
  });

  test("modern WAF " + operation + " rejects non-boolean enabled values before writing", async () => {
    const { service, writes } = firewallFixture();
    for (const enabled of invalidValues) {
      const input = { ...modernInput, enabled };
      await assert.rejects(operation === "create"
        ? service.createRulesetRule(zoneId, input)
        : service.updateRulesetRule(zoneId, rulesetId, ruleId, { ...input, phase }), { statusCode: 400 });
    }
    assert.deepEqual(writes, []);
  });
}

test("firewall boolean defaults and explicit false values retain their meaning", async () => {
  const { service, writes } = firewallFixture();
  await service.createRule(zoneId, legacyInput);
  await service.updateRule(zoneId, ruleId, { ...legacyInput, paused: true });
  await service.updateRule(zoneId, ruleId, { ...legacyInput, paused: false });
  await service.createRulesetRule(zoneId, modernInput);
  await service.updateRulesetRule(zoneId, rulesetId, ruleId, { ...modernInput, phase, enabled: false });
  assert.deepEqual(writes.slice(0, 3).map(({ body }) => [body.paused, body.filter.paused]),
    [[false, false], [true, true], [false, false]]);
  assert.deepEqual(writes.slice(3).map(({ body }) => body.enabled), [true, false]);
});

function workerFixture() {
  const writes = [];
  return { writes, service: new WorkersService({ cloudflareClient: {
    async get() { return { result: [{ id: accountId }] }; },
    async post(path, body) { writes.push({ path, body }); return { result: body }; },
  } }) };
}

test("Worker subdomain rejects non-boolean enabled and preview flags before writing", async () => {
  const { service, writes } = workerFixture();
  for (const field of ["enabled", "previewsEnabled"]) {
    for (const value of invalidValues) {
      await assert.rejects(service.updateSubdomain(accountId, "demo", { enabled: false, [field]: value }),
        { statusCode: 400 });
    }
  }
  await assert.rejects(service.updateSubdomain(accountId, "demo", {}), { statusCode: 400 });
  assert.deepEqual(writes, []);
});

test("Worker subdomain preserves explicit flags and defaults previews to enabled", async () => {
  const { service, writes } = workerFixture();
  for (const input of [{ enabled: false }, { enabled: true }, { enabled: false, previewsEnabled: true }]) {
    await service.updateSubdomain(accountId, "demo", input);
  }
  assert.deepEqual(writes.map(({ body }) => body), [
    { enabled: false, previews_enabled: false },
    { enabled: true, previews_enabled: true },
    { enabled: false, previews_enabled: true },
  ]);
});

test("WAF updates require the phase before sending a possibly destructive rate-limit PATCH", async () => {
  const { service, writes } = firewallFixture();
  await assert.rejects(service.updateRulesetRule(zoneId, rulesetId, ruleId, modernInput), { statusCode: 400 });
  assert.deepEqual(writes, []);
});
