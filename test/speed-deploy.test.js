import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";

import { allocatePanelPort, preparePanelTestEnvironment } from "./helpers/panel-test-environment.js";
import { SpeedDeployService } from "../src/services/cloudflare/speed-deploy-service.js";

async function listen(server) {
  const port = await listenOnFetchSafePort(server);
  return `http://127.0.0.1:${port}`;
}

async function waitForHttp(url) {
  const deadline = Date.now() + 3_000;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);

      if (response.ok) {
        return;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  throw new Error(`Timed out waiting for ${url}`);
}

function startPanel(env) {
  const prepared = preparePanelTestEnvironment(env);
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ...prepared.env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  return {
    child,
    async stop() {
      child.kill();
      await once(child, "exit").catch(() => {});
      prepared.cleanup();
    },
  };
}

async function readRequestBody(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  const bodyText = Buffer.concat(chunks).toString("utf8");
  return bodyText ? JSON.parse(bodyText) : null;
}

function jsonResponse(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json" });
  response.end(JSON.stringify(payload));
}

function cloudflareSuccess(result, resultInfo) {
  return {
    success: true,
    errors: [],
    messages: [],
    result,
    ...(resultInfo ? { result_info: resultInfo } : {}),
  };
}

function makeDnsRecord(overrides = {}) {
  return {
    id: "b".repeat(32),
    type: "A",
    name: "fallback.alpha.example",
    content: "192.0.2.20",
    ttl: 1,
    proxied: true,
    proxiable: true,
    comment: "自有回退源",
    tags: [],
    created_on: "2026-01-01T00:00:00Z",
    modified_on: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeCustomHostname(overrides = {}) {
  return {
    id: "custom-hostname-01",
    hostname: "cdn.alpha.example",
    custom_origin_server: "origin.alpha.example",
    status: "pending",
    ssl: {
      method: "http",
      status: "pending_validation",
      type: "dv",
      settings: { min_tls_version: "1.2" },
    },
    ...overrides,
  };
}

function createCloudflareMock({
  dnsRecords = [],
  customHostnames = [],
  fallbackOrigin = { origin: "fallback.alpha.example", status: "active" },
} = {}) {
  const zoneId = "a".repeat(32);
  const requests = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const body = await readRequestBody(request);

    requests.push({
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      body,
    });

    if (request.method === "GET" && url.pathname === `/zones/${zoneId}`) {
      jsonResponse(response, 200, cloudflareSuccess({ id: zoneId, name: "alpha.example" }));
      return;
    }

    if (request.method === "GET" && url.pathname === `/zones/${zoneId}/dns_records`) {
      jsonResponse(
        response,
        200,
        cloudflareSuccess(dnsRecords, {
          page: 1,
          per_page: 100,
          total_pages: 1,
          total_count: dnsRecords.length,
        })
      );
      return;
    }

    if (request.method === "POST" && url.pathname === `/zones/${zoneId}/dns_records`) {
      const record = makeDnsRecord({
        id: "c".repeat(32),
        ...body,
        name: body.name.includes(".") ? body.name : `${body.name}.alpha.example`,
      });
      dnsRecords.push(record);
      jsonResponse(response, 200, cloudflareSuccess(record));
      return;
    }

    if (
      request.method === "PATCH" &&
      url.pathname.startsWith(`/zones/${zoneId}/dns_records/`)
    ) {
      const recordId = url.pathname.split("/").at(-1);
      const nextRecord = makeDnsRecord({
        id: recordId,
        ...body,
        name: body.name.includes(".") ? body.name : `${body.name}.alpha.example`,
      });
      dnsRecords = dnsRecords.map((record) =>
        record.id === recordId ? nextRecord : record
      );
      jsonResponse(response, 200, cloudflareSuccess(nextRecord));
      return;
    }

    if (request.method === "GET" && url.pathname === `/zones/${zoneId}/settings/ssl`) {
      jsonResponse(response, 200, cloudflareSuccess({ id: "ssl", value: "full", editable: true }));
      return;
    }

    if (request.method === "PATCH" && url.pathname === `/zones/${zoneId}/settings/ssl`) {
      jsonResponse(
        response,
        200,
        cloudflareSuccess({
          id: "ssl",
          value: body.value,
          editable: true,
        })
      );
      return;
    }

    if (
      request.method === "GET" &&
      url.pathname === `/zones/${zoneId}/custom_hostnames/fallback_origin`
    ) {
      jsonResponse(response, 200, cloudflareSuccess(fallbackOrigin));
      return;
    }

    if (
      request.method === "PUT" &&
      url.pathname === `/zones/${zoneId}/custom_hostnames/fallback_origin`
    ) {
      jsonResponse(
        response,
        200,
        cloudflareSuccess({
          origin: body.origin,
          status: "active",
        })
      );
      return;
    }

    if (request.method === "GET" && url.pathname === `/zones/${zoneId}/custom_hostnames`) {
      const hostname = url.searchParams.get("hostname");
      const result = hostname
        ? customHostnames.filter((item) => item.hostname === hostname)
        : customHostnames;
      jsonResponse(
        response,
        200,
        cloudflareSuccess(result, {
          page: 1,
          per_page: 50,
          total_pages: 1,
          total_count: result.length,
        })
      );
      return;
    }

    if (request.method === "POST" && url.pathname === `/zones/${zoneId}/custom_hostnames`) {
      const hostname = makeCustomHostname(body);
      customHostnames.push(hostname);
      jsonResponse(response, 200, cloudflareSuccess(hostname));
      return;
    }

    if (
      request.method === "PATCH" &&
      url.pathname.startsWith(`/zones/${zoneId}/custom_hostnames/`)
    ) {
      const hostnameId = url.pathname.split("/").at(-1);
      const existingHostname = customHostnames.find((item) => item.id === hostnameId);
      const hostname = makeCustomHostname({
        ...existingHostname,
        ...body,
        id: hostnameId,
      });
      customHostnames = customHostnames.map((item) =>
        item.id === hostnameId ? hostname : item
      );
      jsonResponse(response, 200, cloudflareSuccess(hostname));
      return;
    }

    if (request.method === "DELETE" && url.pathname.startsWith(`/zones/${zoneId}/`)) {
      response.writeHead(204);
      response.end();
      return;
    }

    jsonResponse(response, 404, {
      success: false,
      errors: [{ message: "not found" }],
      messages: [],
    });
  });

  return { requests, server };
}

async function postSpeedDeploy(panelPort, zoneId, body) {
  const response = await fetch(
    `http://127.0.0.1:${panelPort}/api/zones/${zoneId}/speed-deploy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
  const payload = await response.json();

  return { payload, response };
}

test("deploys one-click acceleration through Cloudflare SaaS APIs", async () => {
  const zoneId = "a".repeat(32);
  const cloudflareMock = createCloudflareMock({
    dnsRecords: [
      makeDnsRecord({
        id: "d".repeat(32),
        type: "A",
        name: "origin.alpha.example",
        content: "192.0.2.10",
        proxied: false,
        comment: "",
      }),
      makeDnsRecord(),
    ],
  });
  const mockUrl = await listen(cloudflareMock.server);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "global-key",
    CLOUDFLARE_API_BASE_URL: mockUrl,
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const { payload, response } = await postSpeedDeploy(panelPort, zoneId, {
      accessDomain: "cdn.alpha.example",
      targetDomain: "origin.alpha.example",
      fallbackOrigin: "fallback.alpha.example",
      cacheTtl: "0",
      optimizedDomain: "saas.sin.fan",
      zoneName: "alpha.example",
    });

    assert.equal(response.status, 200);
    assert.equal(payload.deployment.accessDomain, "cdn.alpha.example");
    assert.equal(payload.deployment.accessRecord.name, "cdn.alpha.example");
    assert.equal(payload.deployment.accessRecord.content, "saas.sin.fan");
    assert.equal(payload.deployment.fallbackRecord.name, "fallback.alpha.example");
    assert.equal(payload.deployment.fallbackOrigin.origin, "fallback.alpha.example");
    assert.equal(payload.deployment.sslSetting.value, "strict");

    assert.deepEqual(
      cloudflareMock.requests.map((request) => [request.method, request.path]),
      [
        ["GET", `/zones/${zoneId}`],
        ["GET", `/zones/${zoneId}/dns_records`],
        ["GET", `/zones/${zoneId}/custom_hostnames`],
        ["GET", `/zones/${zoneId}/settings/ssl`],
        ["GET", `/zones/${zoneId}/custom_hostnames/fallback_origin`],
        ["POST", `/zones/${zoneId}/dns_records`],
        ["PATCH", `/zones/${zoneId}/settings/ssl`],
        ["PUT", `/zones/${zoneId}/custom_hostnames/fallback_origin`],
        ["POST", `/zones/${zoneId}/custom_hostnames`],
      ]
    );

    assert.deepEqual(cloudflareMock.requests[5].body, {
      type: "CNAME",
      name: "cdn.alpha.example",
      content: "saas.sin.fan",
      ttl: 1,
      proxied: false,
      comment: "一键加速优选域名",
    });
    assert.deepEqual(cloudflareMock.requests[6].body, { value: "strict" });
    assert.deepEqual(cloudflareMock.requests[7].body, {
      origin: "fallback.alpha.example",
    });
    assert.equal(cloudflareMock.requests[2].query.hostname, "cdn.alpha.example");
    assert.deepEqual(cloudflareMock.requests[8].body, {
      hostname: "cdn.alpha.example",
      custom_origin_server: "origin.alpha.example",
      ssl: {
        method: "http",
        type: "dv",
        settings: {
          min_tls_version: "1.2",
        },
      },
    });
  } finally {
    await panel.stop();
    cloudflareMock.server.close();
  }
});

test("preserves user fallback DNS while updating an existing custom hostname", async () => {
  const zoneId = "a".repeat(32);
  const fallbackRecordId = "b".repeat(32);
  const customHostnameId = "existing-hostname-01";
  const cloudflareMock = createCloudflareMock({
    customHostnames: [
      makeCustomHostname({
        id: customHostnameId,
        hostname: "cdn.alpha.example",
        custom_origin_server: "old-origin.alpha.example",
      }),
    ],
    dnsRecords: [
      makeDnsRecord({
        id: "1".repeat(32),
        type: "A",
        name: "origin.alpha.example",
        content: "192.0.2.10",
        proxied: false,
        comment: "",
      }),
      makeDnsRecord({
        id: "2".repeat(32),
        type: "CNAME",
        name: "cdn.alpha.example",
        content: "old-target.example",
        proxied: true,
        comment: "",
      }),
      makeDnsRecord({
        id: fallbackRecordId,
        proxied: true,
        comment: "",
      }),
    ],
  });
  const mockUrl = await listen(cloudflareMock.server);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "global-key",
    CLOUDFLARE_API_BASE_URL: mockUrl,
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const { payload, response } = await postSpeedDeploy(panelPort, zoneId, {
      accessDomain: "cdn.alpha.example",
      targetDomain: "origin.alpha.example",
      fallbackOrigin: "fallback.alpha.example",
      cacheTtl: "0",
      optimizedDomain: "saas.sin.fan",
      zoneName: "alpha.example",
    });

    assert.equal(response.status, 200);
    assert.equal(payload.deployment.accessRecord.content, "saas.sin.fan");
    assert.equal(payload.deployment.accessRecord.proxied, false);
    assert.equal(payload.deployment.fallbackRecord.proxied, true);
    assert.equal(payload.deployment.customHostname.customOriginServer, "origin.alpha.example");

    assert.deepEqual(
      cloudflareMock.requests.map((request) => [request.method, request.path]),
      [
        ["GET", `/zones/${zoneId}`],
        ["GET", `/zones/${zoneId}/dns_records`],
        ["GET", `/zones/${zoneId}/custom_hostnames`],
        ["GET", `/zones/${zoneId}/settings/ssl`],
        ["GET", `/zones/${zoneId}/custom_hostnames/fallback_origin`],
        ["GET", `/zones/${zoneId}/dns_records`],
        ["PATCH", `/zones/${zoneId}/dns_records/${"2".repeat(32)}`],
        ["PATCH", `/zones/${zoneId}/settings/ssl`],
        ["PUT", `/zones/${zoneId}/custom_hostnames/fallback_origin`],
        ["PATCH", `/zones/${zoneId}/custom_hostnames/${customHostnameId}`],
      ]
    );
    assert.deepEqual(cloudflareMock.requests[6].body, {
      type: "CNAME",
      name: "cdn.alpha.example",
      content: "saas.sin.fan",
      ttl: 1,
      proxied: false,
      comment: "一键加速优选域名",
    });
    assert.equal(payload.deployment.fallbackRecord.content, "192.0.2.20");
    assert.equal(
      cloudflareMock.requests.some((request) => request.path.endsWith(`/dns_records/${fallbackRecordId}`)),
      false
    );
    assert.deepEqual(cloudflareMock.requests[9].body, {
      custom_origin_server: "origin.alpha.example",
      ssl: {
        method: "http",
        type: "dv",
        settings: {
          min_tls_version: "1.2",
        },
      },
    });
  } finally {
    await panel.stop();
    cloudflareMock.server.close();
  }
});

test("uses an explicitly supplied optimized domain", async () => {
  const zoneId = "a".repeat(32);
  const cloudflareMock = createCloudflareMock({
    dnsRecords: [
      makeDnsRecord({
        id: "d".repeat(32),
        type: "A",
        name: "origin.alpha.example",
        content: "192.0.2.10",
        proxied: false,
        comment: "",
      }),
      makeDnsRecord(),
    ],
  });
  const mockUrl = await listen(cloudflareMock.server);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "global-key",
    CLOUDFLARE_API_BASE_URL: mockUrl,
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const { payload, response } = await postSpeedDeploy(panelPort, zoneId, {
      accessDomain: "cdn.alpha.example",
      targetDomain: "origin.alpha.example",
      fallbackOrigin: "fallback.alpha.example",
      cacheTtl: "0",
      optimizedDomain: "custom.optimized.example",
      zoneName: "alpha.example",
    });

    assert.equal(response.status, 200);
    assert.equal(payload.deployment.optimizedDomain, "custom.optimized.example");
    assert.deepEqual(cloudflareMock.requests[5].body, {
      type: "CNAME",
      name: "cdn.alpha.example",
      content: "custom.optimized.example",
      ttl: 1,
      proxied: false,
      comment: "一键加速优选域名",
    });
  } finally {
    await panel.stop();
    cloudflareMock.server.close();
  }
});

test("requires explicit optimized domain and user-owned fallback in the configuration form", async () => {
  const [{ state }, { renderSpeedView }, { defaultSpeedForm }] = await Promise.all([
    import("../public/js/state.js"),
    import("../public/js/views/speed-view.js"),
    import("../public/js/constants.js"),
  ]);
  const app = {
    className: "",
    innerHTML: "",
  };

  global.document = {
    querySelector(selector) {
      assert.equal(selector, "#app");
      return app;
    },
  };

  state.connected = true;
  state.mainSection = "speed";
  state.view = "domains";
  state.speedStep = "domains";
  state.speedForm = { ...defaultSpeedForm };

  renderSpeedView();

  assert.equal(state.speedForm.optimizedDomain, "");
  assert.equal(state.speedForm.fallbackOrigin, "");
  assert.match(app.innerHTML, /name="optimizedDomain"[\s\S]*?value=""[\s\S]*?required/);
  assert.match(app.innerHTML, /name="fallbackOrigin"[\s\S]*?value=""[\s\S]*?required/);
  assert.match(app.innerHTML, /该域名运营者控制后续解析/);
  assert.doesNotMatch(app.innerHTML, /saas\.sin\.fan|cdn\.cnno\.de|cdn\.ddeed\.de/);

  delete global.document;
});

test("warns when an in-zone source domain has no DNS record", async () => {
  const zoneId = "a".repeat(32);
  const cloudflareMock = createCloudflareMock();
  const mockUrl = await listen(cloudflareMock.server);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "global-key",
    CLOUDFLARE_API_BASE_URL: mockUrl,
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const { payload, response } = await postSpeedDeploy(panelPort, zoneId, {
      accessDomain: "cdn.alpha.example",
      targetDomain: "origin.alpha.example",
      fallbackOrigin: "fallback.alpha.example",
      cacheTtl: "0",
      optimizedDomain: "cdn.cnno.de",
      zoneName: "alpha.example",
    });

    assert.equal(response.status, 409);
    assert.match(payload.error, /源站域名 origin\.alpha\.example 未添加 DNS 解析/);
    assert.deepEqual(
      cloudflareMock.requests.map((request) => [request.method, request.path]),
      [["GET", `/zones/${zoneId}`], ["GET", `/zones/${zoneId}/dns_records`]]
    );
  } finally {
    await panel.stop();
    cloudflareMock.server.close();
  }
});

test("rejects one-click acceleration when the access domain is outside the zone", async () => {
  const zoneId = "a".repeat(32);
  const cloudflareMock = createCloudflareMock();
  const mockUrl = await listen(cloudflareMock.server);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "global-key",
    CLOUDFLARE_API_BASE_URL: mockUrl,
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const { payload, response } = await postSpeedDeploy(panelPort, zoneId, {
      accessDomain: "cdn.other.example",
      targetDomain: "origin.alpha.example",
      fallbackOrigin: "fallback.alpha.example",
      cacheTtl: "0",
      optimizedDomain: "saas.sin.fan",
      zoneName: "alpha.example",
    });

    assert.equal(response.status, 400);
    assert.match(payload.error, /访问域名必须属于 alpha\.example/);
    assert.equal(cloudflareMock.requests.length, 0);
  } finally {
    await panel.stop();
    cloudflareMock.server.close();
  }
});

function createDeploymentFixture({ records = [makeDnsRecord()], zoneName = "alpha.example", hostnameLookup = () => cloudflareSuccess([]) } = {}) {
  const writes = [];
  const cloudflareClient = {
    async get(path) {
      if (path.endsWith("/settings/ssl")) return cloudflareSuccess({ id: "ssl", value: "full", editable: true });
      if (path.endsWith("/fallback_origin")) return cloudflareSuccess({ origin: "fallback.alpha.example", status: "active" });
      if (path === `zones/${"a".repeat(32)}`) {
        return cloudflareSuccess({ name: zoneName });
      }
      if (path.endsWith("/custom_hostnames")) {
        return hostnameLookup();
      }
      throw new Error(`Unexpected read: ${path}`);
    },
    async patch(path, body) {
      writes.push({ method: "PATCH", path, body });
      return cloudflareSuccess({ id: "ssl", ...body });
    },
    async put(path, body) {
      writes.push({ method: "PUT", path, body });
      return cloudflareSuccess({ ...body, status: "active" });
    },
    async post(path, body) {
      writes.push({ method: "POST", path, body });
      return cloudflareSuccess(makeCustomHostname(body));
    },
  };
  const dnsRecordsService = {
    async listRecords() {
      return records;
    },
    async createRecord(zoneId, body) {
      writes.push({ method: "POST", path: `zones/${zoneId}/dns_records`, body });
      return makeDnsRecord(body);
    },
    async updateRecord(zoneId, id, body) {
      writes.push({ method: "PATCH", path: `zones/${zoneId}/dns_records/${id}`, body });
      return makeDnsRecord({ ...body, id });
    },
  };

  return {
    service: new SpeedDeployService({ cloudflareClient, dnsRecordsService }),
    writes,
  };
}

const validDeployment = {
  accessDomain: "cdn.alpha.example",
  targetDomain: "source.example.net",
  fallbackOrigin: "fallback.alpha.example",
  optimizedDomain: "trusted-cdn.example.net",
  zoneName: "alpha.example",
  cacheTtl: "0",
};

test("failed custom hostname preflight preserves DNS, SSL and the zone fallback", async () => {
  const denied = Object.assign(new Error("permission denied"), { statusCode: 403 });
  for (const [lookup, status] of [
    [() => { throw denied; }, 403],
    [() => cloudflareSuccess(null), 502],
    [() => cloudflareSuccess([{ hostname: validDeployment.accessDomain }]), 502],
  ]) {
    const { service, writes } = createDeploymentFixture({
      records: [makeDnsRecord(), makeDnsRecord({ name: validDeployment.accessDomain, id: "c".repeat(32) })],
      hostnameLookup: lookup,
    });
    await assert.rejects(service.deploy("a".repeat(32), validDeployment), (error) => error.statusCode === status);
    assert.deepEqual(writes, []);
  }
});

test("rejects incomplete or invalid fallback configuration before any Cloudflare write", async (t) => {
  const cases = [
    { name: "missing optimized domain", input: { optimizedDomain: "" }, status: 400, message: /请输入优选域名/ },
    { name: "missing fallback", input: { fallbackOrigin: "" }, status: 400, message: /请输入自有回退源域名/ },
    { name: "fallback outside zone", input: { fallbackOrigin: "fallback.other.example" }, status: 400, message: /自有回退源域名必须属于/ },
    { name: "fallback equals access", input: { fallbackOrigin: "cdn.alpha.example" }, status: 400, message: /必须与访问域名不同/ },
    { name: "zone name spoofed", zoneName: "real.example", status: 400, message: /Zone 不一致/ },
    { name: "missing DNS record", records: [], status: 409, message: /开启 Cloudflare 代理/ },
    { name: "record is DNS-only", records: [makeDnsRecord({ proxied: false })], status: 409, message: /开启 Cloudflare 代理/ },
    { name: "only TXT record exists", records: [makeDnsRecord({ type: "TXT", content: "note" })], status: 409, message: /开启 Cloudflare 代理/ },
    { name: "one address record is DNS-only", records: [makeDnsRecord(), makeDnsRecord({ type: "AAAA", content: "2001:db8::1", proxied: false })], status: 409, message: /开启 Cloudflare 代理/ },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const { service, writes } = createDeploymentFixture(scenario);
      await assert.rejects(
        service.deploy("a".repeat(32), { ...validDeployment, ...scenario.input }),
        (error) => error.statusCode === scenario.status && scenario.message.test(error.message)
      );
      assert.deepEqual(writes, []);
    });
  }
});

test("deploys with existing user-owned proxied A, AAAA and CNAME fallback records", async (t) => {
  for (const [type, content] of [["A", "192.0.2.20"], ["AAAA", "2001:db8::20"], ["CNAME", "origin.example.net"]]) {
    await t.test(type, async () => {
      const record = makeDnsRecord({ type, content });
      const originalRecord = { ...record };
      const { service, writes } = createDeploymentFixture({ records: [record] });
      const deployment = await service.deploy("a".repeat(32), validDeployment);

      assert.deepEqual(record, originalRecord);
      assert.equal(deployment.fallbackRecord, record);
      assert.equal(deployment.fallbackOrigin.origin, validDeployment.fallbackOrigin);
      assert.deepEqual(
        writes.filter((request) => request.path.includes("/dns_records")),
        [{ method: "POST", path: `zones/${"a".repeat(32)}/dns_records`, body: {
          type: "CNAME", name: validDeployment.accessDomain,
          content: validDeployment.optimizedDomain, ttl: 1, proxied: false,
          comment: "一键加速优选域名",
        } }]
      );
      assert.deepEqual(
        writes.find((request) => request.path.endsWith("/fallback_origin")).body,
        { origin: validDeployment.fallbackOrigin }
      );
    });
  }
});

test("keeps legacy accelerated domains visible and removable when fallback lookup fails", async () => {
  const zoneId = "a".repeat(32);
  const accessRecord = makeDnsRecord({
    id: "c".repeat(32), type: "CNAME", name: "cdn.alpha.example",
    content: "saas.sin.fan", proxied: false, comment: "一键加速优选域名",
  });
  const deleted = [];
  const service = new SpeedDeployService({
    cloudflareClient: {
      async get(path) {
        if (path === `zones/${zoneId}`) return cloudflareSuccess({ name: "alpha.example" });
        if (path.endsWith("/fallback_origin")) throw new Error("not available");
        return cloudflareSuccess([makeCustomHostname()]);
      },
      async deleteAny(path) { deleted.push(path); },
    },
    dnsRecordsService: {
      async listRecords() { return [accessRecord]; },
      async deleteRecord(id, recordId) { deleted.push(`zones/${id}/dns_records/${recordId}`); },
    },
  });

  const inventory = await service.listManagedDomains(zoneId);
  assert.equal(inventory.domains[0].optimizedDomain, "saas.sin.fan");
  assert.equal(inventory.domains[0].fallbackOrigin, "");
  assert.equal(inventory.domains[0].fallbackOriginStatus, "unknown");
  await service.deleteManagedDomain(zoneId, accessRecord.name);
  assert.deepEqual(deleted, [
    `zones/${zoneId}/custom_hostnames/custom-hostname-01`,
    `zones/${zoneId}/dns_records/${accessRecord.id}`,
  ]);
});

test("speed configuration carries explicit preferred and fallback domains to the API", async () => {
  const [{ state }, { createSpeedActions }] = await Promise.all([
    import("../public/js/state.js"),
    import("../public/js/actions/speed-actions.js"),
  ]);
  const previous = { document: global.document, FormData: global.FormData, window: global.window, fetch: global.fetch };
  const formValues = new Map(Object.entries(validDeployment));
  const requests = [];
  global.document = { querySelector() { return {}; } };
  global.FormData = class { get(name) { return formValues.get(name); } };
  global.window = { setTimeout() { return 1; }, clearTimeout() {} };
  global.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ deployment: {
      fallbackOrigin: { origin: validDeployment.fallbackOrigin },
      customHostname: { status: "active" },
    } }), { headers: { "Content-Type": "application/json" } });
  };

  try {
    state.zones = [{ id: "a".repeat(32), name: validDeployment.zoneName }];
    const actions = createSpeedActions({ renderApp() {} });
    const event = { preventDefault() {} };

    formValues.set("optimizedDomain", "");
    actions.submitSpeedConfig(event);
    assert.match(state.speedNotice, /请输入自己信任的优选域名/);
    assert.deepEqual(requests, []);

    formValues.set("optimizedDomain", validDeployment.optimizedDomain);
    formValues.set("fallbackOrigin", "");
    actions.submitSpeedConfig(event);
    assert.match(state.speedNotice, /请输入自有回退源域名/);
    assert.deepEqual(requests, []);

    formValues.set("fallbackOrigin", validDeployment.fallbackOrigin);
    actions.submitSpeedConfig(event);
    assert.equal(state.speedStep, "deploy");
    await actions.startSpeedDeploy();
    assert.deepEqual(requests, [{ url: `/api/zones/${"a".repeat(32)}/speed-deploy`, body: validDeployment }]);
    assert.equal(state.speedStep, "complete");
    assert.equal(state.speedAcceleratedDomains[0].fallbackOrigin, validDeployment.fallbackOrigin);
  } finally {
    Object.assign(global, previous);
  }
});
