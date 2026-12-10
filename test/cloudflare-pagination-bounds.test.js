import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CertificatesService } from "../src/services/cloudflare/certificates-service.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";
import { FirewallRulesService } from "../src/services/cloudflare/firewall-rules-service.js";
import { PageRulesService } from "../src/services/cloudflare/page-rules-service.js";
import { SpeedDeployService } from "../src/services/cloudflare/speed-deploy-service.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";
import { ZonesService } from "../src/services/cloudflare/zones-service.js";

const zoneId = "a".repeat(32);
const cases = [
  [ZonesService, "listZones"], [DeveloperResourcesService, "listAccounts"],
  [DnsRecordsService, "listRecords"], [SpeedDeployService, "listCustomHostnames"],
  [WorkersService, "listAccounts"], [CertificatesService, "listCustomCertificates"],
  [CertificatesService, "listOriginCertificates"], [PageRulesService, "listRules"],
  [FirewallRulesService, "listRules"], [AutomationService, "listRawDnsRecords"],
  [AutomationService, "listFirewallRules"], [AutomationService, "listPageRules"],
];

for (const [Service, method] of cases) {
  test(`${Service.name}.${method} stops growing upstream pagination at 1000 requests`, async () => {
    let count = 0;
    const service = new Service({ cloudflareClient: {
      async get(_path, query) {
        count += 1;
        assert.ok(count <= 1000, "must stop before another upstream request");
        return { result: [], result_info: { total_pages: query.page + 1,
          total_count: (query.page + 1) * query.per_page } };
      },
    } });
    await assert.rejects(service[method](zoneId), (error) => error.statusCode === 502);
    assert.equal(count, 1000);
  });

  test(`${Service.name}.${method} retains valid three-page traversal`, async () => {
    const pages = [];
    const service = new Service({ cloudflareClient: {
      async get(_path, query) {
        pages.push(query.page);
        return { result: [], result_info: { total_pages: 3, total_count: 3 * query.per_page } };
      },
    } });
    assert.deepEqual(await service[method](zoneId), []);
    assert.deepEqual(pages, [1, 2, 3]);
  });
}
