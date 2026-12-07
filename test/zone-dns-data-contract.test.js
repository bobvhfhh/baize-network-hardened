import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";
import { ZonesService } from "../src/services/cloudflare/zones-service.js";

const zoneId = "a".repeat(32);
const recordId = "b".repeat(32);
const recordInput = { type: "CNAME", name: "www.example.test", content: "target.example.test", ttl: 300 };
const operations = [
  ["zone list entries", (client) => new ZonesService({ cloudflareClient: client }).listZones(), true],
  ["zone creation result", (client) => new ZonesService({ cloudflareClient: client }).createZone({ name: "example.test", accountId: "account-a" }), false],
  ["DNS list entries", (client) => new DnsRecordsService({ cloudflareClient: client }).listRecords(zoneId), true],
  ["DNS creation result", (client) => new DnsRecordsService({ cloudflareClient: client }).createRecord(zoneId, recordInput), false],
  ["DNS update result", (client) => new DnsRecordsService({ cloudflareClient: client }).updateRecord(zoneId, recordId, recordInput), false],
];

function clientWithResult(result) {
  return new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: "synthetic-zone-dns-contract-token",
    authType: "api_token",
    fetchImpl: async () => Response.json({ success: true, result }),
  });
}

for (const [name, operation, list] of operations) {
  test(`${name} reject missing or malformed resource data as an upstream error`, async () => {
    for (const result of [null, {}, [], "invalid"]) {
      await assert.rejects(
        operation(clientWithResult(list ? [result] : result)),
        (error) => error.statusCode === 502,
        JSON.stringify(result)
      );
    }
  });
}

test("empty zone and DNS lists remain valid and unsupported DNS types remain readable", async () => {
  assert.deepEqual(await new ZonesService({ cloudflareClient: clientWithResult([]) }).listZones(), []);
  assert.deepEqual(await new DnsRecordsService({ cloudflareClient: clientWithResult([]) }).listRecords(zoneId), []);
  const records = await new DnsRecordsService({ cloudflareClient: clientWithResult([
    { id: recordId, type: "SRV", name: "_sip._tcp.example.test", content: "1 10 5060 target.example.test", ttl: 300 },
  ]) }).listRecords(zoneId);
  assert.equal(records[0].type, "SRV");
  assert.equal(records[0].content, "1 10 5060 target.example.test");
});
