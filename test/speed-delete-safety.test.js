import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { SpeedDeployService, speedDeployConstants } from "../src/services/cloudflare/speed-deploy-service.js";

const zoneId = "a".repeat(32);
const accessDomain = "cdn.alpha.example";
const customHostname = { id: "custom-hostname-01", hostname: accessDomain };
const managedRecord = {
  id: "b".repeat(32),
  type: "CNAME",
  name: accessDomain,
  content: "trusted-cdn.example.net",
  comment: speedDeployConstants.accessDomainComment,
};
const customHostnamePath = `zones/${zoneId}/custom_hostnames/${customHostname.id}`;
const dnsRecordPath = `zones/${zoneId}/dns_records/${managedRecord.id}`;

function fixture({
  records = [managedRecord],
  hostnameResult = [customHostname],
  hostnameReadError,
  dnsReadError,
  hostnameDeleteError,
  hostnameDeletePayload,
} = {}) {
  const reads = [];
  const destructive = [];
  const service = new SpeedDeployService({
    cloudflareClient: {
      async get(path, query) {
        reads.push({ path, query });
        if (path === customHostnamePath) {
          return { result: customHostname };
        }
        assert.equal(path, `zones/${zoneId}/custom_hostnames`);
        assert.equal(query.hostname, accessDomain);

        if (hostnameReadError) {
          throw hostnameReadError;
        }

        return { result: hostnameResult };
      },
      async deleteAny(path) {
        destructive.push({ type: "custom_hostname", path });

        if (hostnameDeleteError) {
          throw hostnameDeleteError;
        }

        return hostnameDeletePayload;
      },
    },
    dnsRecordsService: {
      async listRecords(id) {
        assert.equal(id, zoneId);
        reads.push({ path: `zones/${id}/dns_records` });

        if (dnsReadError) {
          throw dnsReadError;
        }

        return records;
      },
      async deleteRecord(id, recordId) {
        destructive.push({ type: "dns", path: `zones/${id}/dns_records/${recordId}` });
      },
    },
  });

  return { service, reads, destructive };
}

test("speed deletion preserves both resources when custom hostname lookup fails", async (t) => {
  for (const error of [
    new HttpError(403, "Custom hostname permission denied"),
    new HttpError(429, "Custom hostname rate limit"),
    new HttpError(500, "Custom hostname internal error"),
    new HttpError(503, "Custom hostname unavailable"),
    new HttpError(504, "Custom hostname timeout"),
    new Error("Custom hostname network disconnected"),
  ]) {
    await t.test(error.message, async () => {
      const { service, destructive } = fixture({ hostnameReadError: error });
      await assert.rejects(service.deleteManagedDomain(zoneId, accessDomain), (received) => received === error);
      assert.deepEqual(destructive, []);
    });
  }
});

test("speed deletion preserves both resources when DNS lookup fails", async () => {
  const error = new HttpError(503, "DNS lookup unavailable");
  const { service, destructive } = fixture({ dnsReadError: error });
  await assert.rejects(service.deleteManagedDomain(zoneId, accessDomain), (received) => received === error);
  assert.deepEqual(destructive, []);
});

test("speed deletion stops on malformed custom hostname responses", async () => {
  for (const hostnameResult of [null, {}, "invalid"]) {
    const { service, destructive } = fixture({ hostnameResult });
    await assert.rejects(
      service.deleteManagedDomain(zoneId, accessDomain),
      (error) => error.statusCode === 502
    );
    assert.deepEqual(destructive, []);
  }
});

test("a failed custom hostname deletion leaves DNS intact and preserves the original error", async (t) => {
  for (const error of [
    new HttpError(403, "Custom hostname deletion denied"),
    new HttpError(404, "Custom hostname disappeared during deletion"),
    new HttpError(429, "Custom hostname deletion rate limit"),
    new HttpError(503, "Custom hostname deletion unavailable"),
    new Error("Custom hostname deletion disconnected"),
  ]) {
    await t.test(error.message, async () => {
      const { service, destructive } = fixture({ hostnameDeleteError: error });
      await assert.rejects(service.deleteManagedDomain(zoneId, accessDomain), (received) => received === error);
      assert.deepEqual(destructive, [{ type: "custom_hostname", path: customHostnamePath }]);
    });
  }
});

test("speed deletion rejects confirmation for another custom hostname and leaves DNS intact", async () => {
  const { service, destructive } = fixture({
    hostnameDeletePayload: { success: true, result: { id: "other-hostname" } },
  });
  await assert.rejects(service.deleteManagedDomain(zoneId, accessDomain), {
    name: "HttpError",
    statusCode: 502,
    message: "Cloudflare 自定义主机名删除结果未确认。",
  });
  assert.deepEqual(destructive, [{ type: "custom_hostname", path: customHostnamePath }]);
});

test("speed deletion accepts matching or omitted custom hostname deletion IDs", async (t) => {
  for (const [label, hostnameDeletePayload] of [
    ["matching ID", { success: true, result: { id: customHostname.id } }],
    ["no result", { success: true }],
    ["no ID", { success: true, result: {} }],
    ["empty response", undefined],
  ]) {
    await t.test(label, async () => {
      const { service, destructive } = fixture({ hostnameDeletePayload });
      const result = await service.deleteManagedDomain(zoneId, accessDomain);
      assert.deepEqual(destructive, [
        { type: "custom_hostname", path: customHostnamePath },
        { type: "dns", path: dnsRecordPath },
      ]);
      assert.deepEqual(result.deleted, [
        { type: "custom_hostname", id: customHostname.id, name: accessDomain },
        { type: "dns", id: managedRecord.id, name: accessDomain },
      ]);
    });
  }
});

test("custom hostname rollback rejects deletion confirmation for another hostname", async () => {
  const { service, destructive } = fixture({
    hostnameDeletePayload: { success: true, result: { id: "other-hostname" } },
  });
  await assert.rejects(service.restoreCustomHostname({ zoneId, accessDomain }, null, {
    id: customHostname.id, configuration: { custom_origin_server: undefined, ssl: {} },
  }), {
    name: "HttpError",
    statusCode: 502,
    message: "Cloudflare 自定义主机名删除结果未确认。",
  });
  assert.deepEqual(destructive, [{ type: "custom_hostname", path: customHostnamePath }]);
});

test("custom hostname rollback accepts matching or omitted deletion IDs", async (t) => {
  for (const [label, hostnameDeletePayload] of [
    ["matching ID", { success: true, result: { id: customHostname.id } }],
    ["no result", { success: true }],
    ["no ID", { success: true, result: {} }],
    ["empty response", undefined],
  ]) {
    await t.test(label, async () => {
      const { service, destructive } = fixture({ hostnameDeletePayload });
      await service.restoreCustomHostname({ zoneId, accessDomain }, null, {
        id: customHostname.id, configuration: { custom_origin_server: undefined, ssl: {} },
      });
      assert.deepEqual(destructive, [{ type: "custom_hostname", path: customHostnamePath }]);
    });
  }
});

test("speed deletion removes a known custom hostname before its managed DNS", async () => {
  const { service, destructive } = fixture({
    records: [
      managedRecord,
      { ...managedRecord, id: "c".repeat(32), comment: "User-owned DNS" },
      { ...managedRecord, id: "d".repeat(32), name: "other.alpha.example" },
    ],
  });
  const result = await service.deleteManagedDomain(zoneId, accessDomain);
  assert.deepEqual(destructive, [
    { type: "custom_hostname", path: customHostnamePath },
    { type: "dns", path: dnsRecordPath },
  ]);
  assert.deepEqual(result, {
    zoneId,
    accessDomain,
    deleted: [
      { type: "custom_hostname", id: customHostname.id, name: accessDomain },
      { type: "dns", id: managedRecord.id, name: accessDomain },
    ],
  });
});

test("confirmed absent custom hostnames allow managed DNS removal", async () => {
  for (const scenario of [
    { hostnameResult: [] },
    { hostnameResult: [{ id: "other-hostname", hostname: "other.alpha.example" }] },
    { hostnameReadError: new HttpError(404, "Custom hostname not found") },
  ]) {
    const { service, destructive } = fixture(scenario);
    const result = await service.deleteManagedDomain(zoneId, accessDomain);
    assert.deepEqual(destructive, [{ type: "dns", path: dnsRecordPath }]);
    assert.deepEqual(result.deleted, [{ type: "dns", id: managedRecord.id, name: accessDomain }]);
  }
});

test("speed deletion can remove a custom hostname after managed DNS is already absent", async () => {
  const { service, destructive } = fixture({ records: [] });
  const result = await service.deleteManagedDomain(zoneId, accessDomain);
  assert.deepEqual(destructive, [{ type: "custom_hostname", path: customHostnamePath }]);
  assert.deepEqual(result.deleted, [{ type: "custom_hostname", id: customHostname.id, name: accessDomain }]);
});

test("speed deletion reports no managed domain when both resources are absent", async () => {
  const { service, destructive } = fixture({ records: [], hostnameResult: [] });
  await assert.rejects(service.deleteManagedDomain(zoneId, accessDomain), (error) => error.statusCode === 404);
  assert.deepEqual(destructive, []);
});
