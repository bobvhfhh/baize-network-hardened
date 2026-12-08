import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "1".repeat(32);
const tunnelId = "2".repeat(32);

function createService(options = {}) {
  const { configSrc = "cloudflare", configuration, failure } = options;
  const requests = [];
  const service = new DeveloperResourcesService({ cloudflareClient: {
    async get(path) {
      requests.push({ method: "GET", path });
      if (path === "accounts") return { result: [{ id: accountId }] };
      if (path.endsWith("/configurations")) {
        if (failure) throw failure;
        return { result: configuration };
      }
      return { result: { id: tunnelId, name: "existing-tunnel", config_src: configSrc } };
    },
    async put(path, body, requestOptions) {
      requests.push({ method: "PUT", path, body, options: requestOptions });
      return { result: Object.hasOwn(options, "putResult")
        ? options.putResult
        : { source: "cloudflare", config: body.config } };
    },
  } });
  return { service, requests };
}

test("Tunnel details retain configuration source and the entire successfully read configuration", async () => {
  for (const ingress of [[], [{ service: "http_status:404" }]]) {
    const configuration = {
      source: "cloudflare",
      version: 7,
      config: {
        ingress,
        warp_routing: { enabled: true },
        originRequest: { connectTimeout: 12 },
        futureSetting: { preserve: "exactly" },
      },
    };
    const { service } = createService({ configuration });
    const detail = await service.getDetail("tunnels", accountId, tunnelId);
    assert.equal(detail.item.configSrc, "cloudflare");
    assert.deepEqual(detail.extras.configuration, configuration);
    assert.deepEqual(detail.warnings, []);
    const saved = await service.updateTunnelConfiguration(accountId, tunnelId, {
      config: detail.extras.configuration.config,
    });
    assert.deepEqual(saved.configuration.config, configuration.config);
  }
});

test("locally managed Tunnel details stay readable without requesting a remote configuration", async () => {
  const { service, requests } = createService({
    configSrc: "local",
    failure: new HttpError(404, "no remote configuration"),
  });
  const detail = await service.getDetail("tunnels", accountId, tunnelId);
  assert.equal(detail.item.configSrc, "local");
  assert.equal(detail.extras.configuration, null);
  assert.equal(requests.some(({ path }) => path.endsWith("/configurations")), false);
  assert.match(detail.warnings.join(" "), /本地/);
});

test("failed Tunnel configuration reads remain unavailable with a warning", async () => {
  for (const status of [403, 404, 503]) {
    const { service } = createService({ failure: new HttpError(status, "configuration unavailable") });
    const detail = await service.getDetail("tunnels", accountId, tunnelId);
    assert.equal(detail.extras.configuration, null);
    assert.match(detail.warnings.join(" "), /配置读取失败/);
  }
});

test("malformed Tunnel configuration responses never become editable empty configurations", async (t) => {
  const values = [
    undefined, null, false, "config", [], {}, { config: null }, { config: [] },
    { config: {} }, { config: { ingress: null } }, { config: { ingress: {} } },
  ];
  for (const [index, configuration] of values.entries()) {
    await t.test(`invalid response ${index}`, async () => {
      const { service } = createService({ configuration });
      await assert.rejects(service.getTunnelConfiguration(accountId, tunnelId),
        (error) => error.statusCode === 502);
      const detail = await service.getDetail("tunnels", accountId, tunnelId);
      assert.equal(detail.extras.configuration, null);
      assert.match(detail.warnings.join(" "), /配置读取失败/);
    });
  }
});

test("Tunnel configuration replacement requires explicit complete input before any upstream request", async (t) => {
  const values = [undefined, null, [], {}, { config: null }, { config: [] },
    { config: "bad" }, { config: {} }, { ingress: null }, { ingress: "" }];
  for (const [index, input] of values.entries()) {
    await t.test(`invalid replacement ${index}`, async () => {
      const { service, requests } = createService();
      await assert.rejects(service.updateTunnelConfiguration(accountId, tunnelId, input),
        (error) => error.statusCode === 400);
      assert.deepEqual(requests, []);
    });
  }
});

test("Tunnel configuration writes reject missing or malformed confirmations without exposing ingress content", async (t) => {
  const secretOrigin = "http://synthetic-private-origin-marker";
  const invalidResults = [
    ["missing result", undefined],
    ["null result", null],
    ["false result", false],
    ["string result", "config"],
    ["array result", []],
    ["empty object", {}],
    ["null config", { config: null }],
    ["array config", { config: [] }],
    ["missing ingress", { config: {} }],
    ["null ingress", { config: { ingress: null } }],
    ["object ingress", { config: { ingress: {} } }],
  ];

  for (const [label, putResult] of invalidResults) {
    await t.test(label, async () => {
      const { service, requests } = createService({ putResult });
      await assert.rejects(service.updateTunnelConfiguration(accountId, tunnelId, {
        config: { ingress: [{ service: secretOrigin }] },
      }), (error) => {
        assert.equal(error.statusCode, 502);
        assert.match(error.message, /写入结果未确认/);
        assert.equal(error.message.includes(secretOrigin), false);
        return true;
      });
      assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
    });
  }
});

test("explicit legacy ingress replacement remains supported and sensitive", async () => {
  const { service, requests } = createService();
  const ingress = [{ service: "http_status:404" }];
  await service.updateTunnelConfiguration(accountId, tunnelId, {
    ingress, warpRouting: { enabled: true },
  });
  const write = requests.find(({ method }) => method === "PUT");
  assert.deepEqual(write.body, { config: { ingress, warp_routing: { enabled: true } } });
  assert.equal(write.options.sensitive, true);
});
