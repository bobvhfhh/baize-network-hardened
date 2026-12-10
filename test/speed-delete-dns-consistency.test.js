import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";
import { SpeedDeployService } from "../src/services/cloudflare/speed-deploy-service.js";

const zoneId = "a".repeat(32);
const recordId = "b".repeat(32);
const accessDomain = "cdn.example.com";
const originalRecord = {
  id: recordId, type: "CNAME", name: accessDomain, content: "preferred.example.net",
  ttl: 1, proxied: false, proxiable: true, comment: "一键加速优选域名", tags: ["owner:panel"],
};

function fixture({ blockEdit = false, deleteConfirmationId = recordId } = {}) {
  const hostnameDeleteEntered = Promise.withResolvers();
  const releaseHostnameDelete = Promise.withResolvers();
  const editEntered = Promise.withResolvers();
  const releaseEdit = Promise.withResolvers();
  const records = new Map([[recordId, structuredClone(originalRecord)]]);
  const writes = [];
  let hostname = { id: "hostname-1", hostname: accessDomain };
  const ok = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-speed-delete-token",
    async fetchImpl(url, options) {
      const endpoint = url.pathname.split("/").slice(3).join("/");
      const method = options.method;
      if (method === "GET" && endpoint === "dns_records") return ok([...records.values()]);
      if (method === "GET" && endpoint === "custom_hostnames") return ok(hostname ? [hostname] : []);
      if (method === "DELETE" && endpoint === "custom_hostnames/hostname-1") {
        hostnameDeleteEntered.resolve();
        await releaseHostnameDelete.promise;
        hostname = null;
        return ok({ id: "hostname-1" });
      }
      if (endpoint === `dns_records/${recordId}`) {
        writes.push(method);
        if (method === "PATCH") {
          editEntered.resolve();
          if (blockEdit) await releaseEdit.promise;
          const updated = { ...records.get(recordId), ...JSON.parse(options.body) };
          records.set(recordId, updated);
          return ok(updated);
        }
        if (method === "DELETE") {
          records.delete(recordId);
          return ok({ id: deleteConfirmationId });
        }
      }
      throw new Error(`Unexpected request: ${method} ${endpoint}`);
    },
  });
  const dns = new DnsRecordsService({ cloudflareClient: client });
  return {
    dns, service: new SpeedDeployService({ cloudflareClient: client, dnsRecordsService: dns }),
    records, writes,
    hostnameDeleteEntered: hostnameDeleteEntered.promise, releaseHostnameDelete: releaseHostnameDelete.resolve,
    editEntered: editEntered.promise, releaseEdit: releaseEdit.resolve,
  };
}

for (const edit of [
  { comment: "user-owned" },
  { name: "renamed.example.com" },
  { content: "new-origin.example.net" },
]) {
  test(`speed deletion preserves DNS edited during hostname deletion: ${Object.keys(edit)[0]}`, async () => {
    const api = fixture();
    const deletion = api.service.deleteManagedDomain(zoneId, accessDomain).catch((error) => error);
    await api.hostnameDeleteEntered;
    await api.dns.updateRecord(zoneId, recordId, { ...originalRecord, ...edit });
    api.releaseHostnameDelete();
    const result = await deletion;
    assert.equal(result.statusCode, 409, "the old snapshot cannot authorize deleting an edited record");
    assert.deepEqual(api.records.get(recordId), { ...originalRecord, ...edit });
    assert.deepEqual(api.writes, ["PATCH"]);
  });
}

test("speed deletion checks DNS after a preceding edit releases the record lock", async () => {
  const api = fixture({ blockEdit: true });
  const edit = api.dns.updateRecord(zoneId, recordId, { ...originalRecord, comment: "user-owned" });
  await api.editEntered;
  const deletion = api.service.deleteManagedDomain(zoneId, accessDomain).catch((error) => error);
  await api.hostnameDeleteEntered;
  api.releaseHostnameDelete();
  await new Promise((resolve) => setImmediate(resolve));
  api.releaseEdit();
  await edit;
  const result = await deletion;
  assert.equal(result.statusCode, 409);
  assert.equal(api.records.get(recordId)?.comment, "user-owned");
  assert.deepEqual(api.writes, ["PATCH"]);
});

test("speed deletion removes an unchanged managed record", async () => {
  const api = fixture();
  const deletion = api.service.deleteManagedDomain(zoneId, accessDomain);
  await api.hostnameDeleteEntered;
  api.releaseHostnameDelete();
  const result = await deletion;
  assert.equal(api.records.has(recordId), false);
  assert.deepEqual(result.deleted, [
    { type: "custom_hostname", id: "hostname-1", name: accessDomain },
    { type: "dns", id: recordId, name: accessDomain },
  ]);
});

test("speed deletion rejects confirmation for another DNS record", async () => {
  const api = fixture({ deleteConfirmationId: "c".repeat(32) });
  const deletion = api.service.deleteManagedDomain(zoneId, accessDomain).catch((error) => error);
  await api.hostnameDeleteEntered;
  api.releaseHostnameDelete();
  const result = await deletion;
  assert.equal(result.statusCode, 502);
  assert.match(result.message, /DNS.*未确认/);
});
