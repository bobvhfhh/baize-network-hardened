import assert from "node:assert/strict";
import test from "node:test";
import { FirewallRulesController } from "../src/controllers/firewall-rules-controller.js";
import { HttpError } from "../src/lib/http-error.js";
import { FirewallRulesService } from "../src/services/cloudflare/firewall-rules-service.js";
import { createZoneSettingsActions } from "../public/js/actions/zone-settings-actions.js";
import { findFirewallExample } from "../public/js/firewall-examples.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderFirewallSettingsView } from "../public/js/views/zone/firewall-view.js";

const zone = "a".repeat(32);
const prefix = `zones/${zone}`;
const phase = "http_request_firewall_custom";
const rulesetId = "b".repeat(32);
const createdId = "c".repeat(32);
const input = { action: "block", expression: "true", description: "Example rule" };
const ruleset = (rules = []) => ({ id: rulesetId, phase, rules });
const service = (cloudflareClient) => new FirewallRulesService({ cloudflareClient });

test("WAF append returns the exact created rule when another matching rule follows it", async () => {
  const previous = { ...input, id: "existing", ref: "existing-ref" };
  const api = service({
    async get(path) {
      assert.equal(path, `${prefix}/rulesets/phases/${phase}/entrypoint`);
      return { result: ruleset([previous]) };
    },
    async post(path, body) {
      assert.equal(path, `${prefix}/rulesets/${rulesetId}/rules`);
      assert.equal(typeof body.ref, "string");
      assert.notEqual(body.ref, previous.ref);
      return { result: ruleset([previous, { ...body, id: createdId }, { ...previous, id: "concurrent", ref: "concurrent" }]) };
    },
  });
  const rule = await api.createRulesetRule(zone, input);
  assert.equal(rule.id, createdId);
  assert.equal(rule.rulesetId, rulesetId);
});

test("a missing entrypoint creates a ruleset with the original rate limit and defaults", async () => {
  const api = service({
    async get() { throw new HttpError(404, "Missing"); },
    async post(path, body) {
      assert.equal(path, `${prefix}/rulesets`);
      assert.equal(body.phase, "http_ratelimit");
      assert.deepEqual(body.rules[0].ratelimit, {
        characteristics: ["cf.colo.id", "ip.src"], period: 60, requests_per_period: 60, mitigation_timeout: 600,
      });
      return { result: { ...body, id: rulesetId, rules: [{ ...body.rules[0], id: createdId }] } };
    },
  });
  assert.equal((await api.createRulesetRule(zone, { ...input, phase: "http_ratelimit" })).id, createdId);
});

test("a malformed entrypoint or read error never triggers a ruleset write", async () => {
  for (const result of [{ rules: [] }, { id: "wrong/id", rules: [] }, { ...ruleset(), phase: "http_ratelimit" }]) {
    const api = service({ async get() { return { result }; }, post: assert.fail });
    await assert.rejects(api.createRulesetRule(zone, input), { statusCode: 502 });
  }
  const api = service({ async get() { throw new HttpError(403, "Forbidden"); }, post: assert.fail });
  await assert.rejects(api.createRulesetRule(zone, input), { statusCode: 403 });
});

test("a write that cannot be verified reports the uncertainty without guessing a rule or retrying", async () => {
  const fake = { ...input, id: "another", ref: "another" };
  const api = service({
    async get() { return { result: ruleset() }; },
    async post() { return { result: ruleset([fake]) }; },
    async patch() { return { result: ruleset([fake]) }; },
  });
  const uncertain = { statusCode: 502, message: /先刷新/ };
  await assert.rejects(api.createRulesetRule(zone, input), uncertain);
  await assert.rejects(api.updateRulesetRule(zone, rulesetId, createdId, { ...input, phase }), uncertain);
  const wrongRuleset = service({
    async get() { return { result: ruleset() }; },
    async post(path, body) { return { result: { ...ruleset([{ ...body, id: createdId }]), id: "different" } }; },
  });
  await assert.rejects(wrongRuleset.createRulesetRule(zone, input), uncertain);
});

test("invalid rate limit values are rejected before any upstream request", async () => {
  const api = service({ get: assert.fail, post: assert.fail });
  for (const fields of [{ requestsPerPeriod: 0 }, { period: 0 }, { mitigationTimeout: -1 },
    { mitigationTimeout: false }, { mitigationTimeout: null }, { mitigationTimeout: " " }, { mitigationTimeout: 1.5 },
    { mitigationTimeout: Number.MAX_SAFE_INTEGER + 1 }]) {
    await assert.rejects(api.createRulesetRule(zone, { ...input, phase: "http_ratelimit", ...fields }), { statusCode: 400 });
  }
});

test("legacy API removal or missing legacy permission leaves both modern phases available", async () => {
  for (const status of [410, 403]) {
    const controller = new FirewallRulesController({ firewallRulesService: service({
      async get(path) {
        if (path === `${prefix}/firewall/rules`) throw new HttpError(status, "Legacy unavailable");
        const match = path.match(/\/phases\/(http_request_firewall_custom|http_ratelimit)\/entrypoint$/);
        assert.ok(match);
        return { result: { ...ruleset([{ ...input, id: createdId }]), phase: match[1] } };
      },
    }) });
    const { statusCode, body } = await controller.list({ params: { zoneId: zone } });
    assert.equal(statusCode, 200);
    assert.equal(body.legacyAvailable, false);
    assert.deepEqual(body.rules, []);
    assert.equal(body.rulesets[phase].rules[0].id, createdId);
    assert.equal(body.rulesets.http_ratelimit.rules[0].id, createdId);
    assert.match(body.warnings[0], new RegExp(String(status)));
  }
});

test("legacy firewall examples preserve expression syntax and referer boundaries", async () => {
  const cases = [
    {
      id: "0:1",
      action: "js_challenge",
      expression: 'not (lower(http.user_agent) contains "mozilla")',
      description: "挑战 User-Agent 中不含 mozilla 的请求",
      note: "动作：JS Challenge",
    },
    {
      id: "5:0",
      action: "block",
      description: "仅允许 example.com 与 www.example.com 的 HTTP/HTTPS Referer",
      note: "请替换为自有站点域名；空 Referer 不会被此规则拦截",
    },
  ];

  for (const expected of cases) {
    const example = findFirewallExample(expected.id);
    assert.equal(example.note, expected.note);
    assert.equal(example.action, expected.action);
    assert.equal(example.description, expected.description);
    if (expected.id === "0:1") {
      assert.equal(example.expression, expected.expression);
    } else if (expected.id === "5:0") {
      assert.match(example.expression, /starts_with\(http\.referer, /);
      assert.match(example.expression, /coalesce\(http\.referer, ""\) ne ""/);
      assert.doesNotMatch(example.expression, /http\.referer starts_with/);

      const exactValues = [...example.expression.matchAll(/http\.referer eq "([^"]+)"/g)]
        .map(([, value]) => value);
      const prefixes = [...example.expression.matchAll(/starts_with\(http\.referer, "([^"]+)"\)/g)]
        .map(([, value]) => value);
      const isBlocked = (referer) => (referer ?? "") !== "" &&
        !exactValues.includes(referer) && !prefixes.some((prefix) => referer.startsWith(prefix));

      for (const [referer, blocked] of [
        [null, false],
        ["", false],
        ["https://example.com", false],
        ["https://example.com?x=1", false],
        ["https://example.com/path?q=1", false],
        ["http://www.example.com/path", false],
        ["https://example.com.evil.test/path", true],
        ["https://www.example.com.evil.test/path", true],
        ["https://evil.test/path", true],
      ]) {
        assert.equal(isBlocked(referer), blocked, referer || "empty Referer");
      }
    }
    const submitted = [];
    const api = service({
      async post(path, body) {
        submitted.push({ path, body });
        return { result: { id: createdId, action: body.action, filter: body.filter } };
      },
    });

    await api.createRule(zone, {
      type: "custom",
      action: example.action,
      target: example.expression,
      description: example.description,
    });

    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].path, `${prefix}/firewall/rules`);
    assert.equal(submitted[0].body.action, expected.action);
    assert.equal(submitted[0].body.description, expected.description);
    assert.equal(submitted[0].body.filter.expression, example.expression);
    assert.equal(submitted[0].body.filter.paused, false);
  }
});

test("the rate limit form preserves zero and remains usable after legacy API retirement", async (t) => {
  const originalState = { ...state };
  t.after(() => Object.assign(state, originalState));
  resetCloudflareAccountData();
  Object.assign(state, {
    selectedZone: { id: zone, name: "alpha.test" },
    view: "zone", zoneSection: "firewall", zoneViewIdentity: `${zone}/firewall`,
    activeCloudflareAccountId: "synthetic-account", csrfToken: "synthetic-csrf",
  });
  const fields = { ...input, phase: "http_ratelimit", requestsPerPeriod: "60", period: "60", mitigationTimeout: "0" };
  const globals = {
    document: { querySelector: () => ({ fields }) },
    FormData: class { constructor(form) { this.fields = form.fields; } get(name) { return this.fields[name] ?? null; } },
  };
  const writes = [];
  const api = service({
    async get(path) {
      if (path === `${prefix}/firewall/rules`) throw new HttpError(410, "Retired");
      const match = path.match(/\/phases\/(http_request_firewall_custom|http_ratelimit)\/entrypoint$/);
      assert.ok(match);
      return { result: { ...ruleset(), phase: match[1] } };
    },
    async post(path, body) {
      assert.equal(path, `${prefix}/rulesets/${rulesetId}/rules`);
      writes.push(body);
      return { result: { ...ruleset([{ ...body, id: createdId }]), phase: "http_ratelimit" } };
    },
  });
  const controller = new FirewallRulesController({ firewallRulesService: api });
  globals.fetch = async (url, options = {}) => {
    if (options.method === "POST") {
      assert.equal(url, `/api/zones/${zone}/firewall-rulesets/rules`);
      return Response.json({ rule: await api.createRulesetRule(zone, JSON.parse(options.body)) });
    }
    assert.equal(url, `/api/zones/${zone}/firewall-rules`);
    return Response.json((await controller.list({ params: { zoneId: zone } })).body);
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  const actions = createZoneSettingsActions({ renderApp() {} });
  await actions.loadFirewallRules();
  assert.equal(state.firewallLegacyAvailable, false);
  const html = renderFirewallSettingsView();
  assert.match(html, /id="ruleset-rule-form"/);
  assert.doesNotMatch(html, /id="firewall-rule-form"/);
  assert.match(html, /410/);
  await actions.saveFirewallRule({ preventDefault() {} });
  assert.equal(writes.length, 0);
  await actions.saveRulesetRule({ preventDefault() {} });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].ratelimit.mitigation_timeout, 0);
  assert.equal(writes[0].ratelimit.requests_per_period, 60);
  assert.equal(writes[0].ratelimit.period, 60);
  assert.equal(state.notice, "新版防火墙规则已创建");
});
