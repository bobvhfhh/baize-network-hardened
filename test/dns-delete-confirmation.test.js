import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";

const zoneId = "a".repeat(32);
const recordId = "b".repeat(32);

function serviceWithConfirmation(result) {
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-dns-delete-token",
    async fetchImpl(url, options) {
      assert.equal(url.pathname, `/zones/${zoneId}/dns_records/${recordId}`);
      assert.equal(options.method, "DELETE");
      return result === "no-content"
        ? new Response(null, { status: 204 })
        : Response.json({ success: true, result });
    },
  });
  return new DnsRecordsService({ cloudflareClient: client });
}

test("DNS deletion rejects a mismatched or invalid returned record ID", async () => {
  for (const id of ["c".repeat(32), "", null, 42, {}]) {
    await assert.rejects(
      serviceWithConfirmation({ id }).deleteRecord(zoneId, recordId),
      { statusCode: 502 },
      `invalid deletion ID: ${JSON.stringify(id)}`
    );
  }
});

test("DNS deletion accepts the requested ID and successful responses without an ID", async () => {
  for (const result of [{ id: recordId }, {}, null, "no-content"]) {
    assert.deepEqual(await serviceWithConfirmation(result).deleteRecord(zoneId, recordId), { id: recordId });
  }
});
