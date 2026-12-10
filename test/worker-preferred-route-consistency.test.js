import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const zoneId = "a".repeat(32);
const input = { zoneName: "example.com", scriptName: "demo", pattern: "cdn.example.com/*", preferredHostname: "preferred.example.net" };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function fixture({ beforeDns, cleanupError, existing = false, dnsRecord = null } = {}) {
  let counter = 0;
  const routes = new Map(existing ? [["existing-route", { id: "existing-route", pattern: input.pattern, script: input.scriptName }]] : []);
  const deleted = [];
  let currentDnsRecord = dnsRecord ? { ...dnsRecord } : null;
  const dnsCalls = [];
  const service = new WorkersService({
    cloudflareClient: {
      async get() { return { result: [...routes.values()] }; },
      async post(path, body) {
        const route = { id: "route-" + ++counter, ...body };
        routes.set(route.id, route);
        return { result: route };
      },
      async delete(path) {
        const id = path.split("/").at(-1);
        deleted.push(id);
        if (cleanupError) throw cleanupError;
        routes.delete(id);
        return { result: { id } };
      },
    },
    dnsRecordsService: {
      async listRecords() { return currentDnsRecord ? [{ ...currentDnsRecord }] : []; },
      async upsertCnameRecord(zone, body) {
        dnsCalls.push(["upsert", body]);
        if (beforeDns) await beforeDns({ body, get: () => currentDnsRecord, set: (value) => { currentDnsRecord = value; } });
        currentDnsRecord = { id: "dns-record", type: "CNAME", ttl: 1, proxied: false,
          comment: "Worker preferred hostname", ...body };
        return { ...currentDnsRecord };
      },
      async updateRecord(zone, id, body, options) {
        dnsCalls.push(["update", body, options]);
        assert.equal(currentDnsRecord?.id, id);
        currentDnsRecord = { ...currentDnsRecord, ...body };
        return { ...currentDnsRecord };
      },
      async deleteRecord(zone, id, options) {
        dnsCalls.push(["delete", id, options]);
        assert.equal(currentDnsRecord?.id, id);
        currentDnsRecord = null;
        return { id };
      },
    },
  });
  return { service, routes, deleted, dnsCalls, getDnsRecord: () => currentDnsRecord };
}

test("a failed preferred route cannot roll back a concurrent successful deployment's route", async () => {
  const entered = deferred();
  const release = deferred();
  let writes = 0;
  const api = fixture({ async beforeDns() {
    if (++writes === 1) {
      entered.resolve();
      await release.promise;
      throw new HttpError(503, "first DNS write failed");
    }
  } });
  const first = api.service.createPreferredRoute(zoneId, input).then(() => null, (error) => error);
  await entered.promise;
  const second = api.service.createPreferredRoute(zoneId.toUpperCase(), input);
  await new Promise((resolve) => setImmediate(resolve));
  const writesBeforeRelease = writes;
  release.resolve();
  const [failure, success] = await Promise.all([first, second]);
  assert.equal(failure.statusCode, 503);
  assert.equal(api.routes.has(success.route.id), true, "the confirmed route still exists after both operations settle");
  assert.equal(writesBeforeRelease, 1);
});

test("preferred route failure reports unsuccessful rollback and the remaining route", async () => {
  const api = fixture({
    async beforeDns() { throw new HttpError(409, "DNS write failed"); },
    cleanupError: new HttpError(403, "rollback denied"),
  });
  await assert.rejects(api.service.createPreferredRoute(zoneId, input), (error) => {
    assert.match(error.message, /DNS write failed/);
    assert.match(error.message, /rollback denied/);
    assert.match(error.message, /route-1/);
    return true;
  });
  assert.equal(api.routes.size, 1);
});

test("a failed DNS write preserves an existing preferred route", async () => {
  const error = new HttpError(503, "DNS write failed");
  const api = fixture({ existing: true, async beforeDns() { throw error; } });
  await assert.rejects(api.service.createPreferredRoute(zoneId, input), (actual) => actual === error);
  assert.deepEqual(api.deleted, []);
  assert.equal(api.routes.has("existing-route"), true);
});

test("an ambiguous failed DNS write restores the existing CNAME and removes a new route", async () => {
  const before = {
    id: "dns-record",
    type: "CNAME",
    name: "cdn.example.com",
    content: "old.example.net",
    ttl: 300,
    proxied: false,
    comment: "manual",
    tags: [],
  };
  const api = fixture({ dnsRecord: before, async beforeDns({ body, set }) {
    set({ ...before, ...body, id: before.id });
    throw new HttpError(502, "DNS write may have been applied");
  } });

  await assert.rejects(api.service.createPreferredRoute(zoneId, input), (error) => {
    assert.equal(error.statusCode, 502);
    assert.match(error.message, /DNS write may have been applied/);
    return true;
  });
  assert.deepEqual(api.getDnsRecord(), before);
  assert.equal(api.routes.size, 0);
  assert.equal(api.deleted[0], "route-1");
  assert.deepEqual(api.dnsCalls.map(([method]) => method), ["upsert", "update"]);
});

test("an ambiguous creation removes the new DNS record and the created route", async () => {
  const api = fixture({ async beforeDns({ body, set }) {
    set({ id: "dns-record", ...body, tags: [] });
    throw new HttpError(502, "DNS create may have been applied");
  } });

  await assert.rejects(api.service.createPreferredRoute(zoneId, input), /DNS create may have been applied/);

  assert.equal(api.getDnsRecord(), null);
  assert.equal(api.routes.size, 0);
  assert.equal(api.deleted[0], "route-1");
  assert.deepEqual(api.dnsCalls.map(([method]) => method), ["upsert", "delete"]);
});

test("route deletion waits for preferred DNS configuration in the same zone", async () => {
  const entered = deferred();
  const release = deferred();
  const events = [];
  const api = fixture({ existing: true, async beforeDns() {
    entered.resolve();
    await release.promise;
    events.push("DNS write settled");
  } });
  const create = api.service.createPreferredRoute(zoneId, input);
  await entered.promise;
  const remove = api.service.deleteRoute(zoneId, "existing-route").then((result) => {
    events.push("route deleted");
    return result;
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(api.deleted, []);
  release.resolve();
  const [created] = await Promise.all([create, remove]);

  assert.equal(created.route.id, "existing-route");
  assert.deepEqual(events, ["DNS write settled", "route deleted"]);
  assert.deepEqual(api.deleted, ["existing-route"]);
});
