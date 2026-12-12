import { HttpError } from "../lib/http-error.js";
import { readJsonBody } from "../lib/request-body.js";
import { domainName, identifier } from "../services/domain-providers/contracts.js";

function path(params, key) {
  let value;
  try { value = decodeURIComponent(params?.[key] ?? ""); } catch { throw new HttpError(400, "路径参数编码无效"); }
  return key === "domain" ? domainName(value) : identifier(value);
}
const response = (body, statusCode = 200) => ({ statusCode, body });

export class FreeDomainsController {
  constructor({ freeDomainsService }) {
    this.freeDomainsService = freeDomainsService;
  }
  listAccounts = async () => response({ accounts: this.freeDomainsService.listAccounts() });
  createAccount = async ({ request }) => response({ account: this.freeDomainsService.createAccount(await readJsonBody(request)) }, 201);
  deleteAccount = async ({ params }) => response(this.freeDomainsService.deleteAccount(path(params, "accountId")));
  listDomains = async ({ params }) => response({ domains: await this.freeDomainsService.listDomains(path(params, "accountId")) });
  importDomain = async ({ params, request }) => response({ domain: this.freeDomainsService.importDomain(path(params, "accountId"), await readJsonBody(request)) }, 201);
  removeImportedDomain = async ({ params }) => response(this.freeDomainsService.removeImportedDomain(path(params, "accountId"), path(params, "domain")));
  listRecords = async ({ params }) => response({ records: await this.freeDomainsService.listRecords(path(params, "accountId"), path(params, "domain")) });
  createRecord = async ({ params, request }) => response({ record: await this.freeDomainsService.saveRecord(path(params, "accountId"), path(params, "domain"), await readJsonBody(request)) }, 201);
  updateRecord = async ({ params, request }) => response({ record: await this.freeDomainsService.saveRecord(path(params, "accountId"), path(params, "domain"), await readJsonBody(request), path(params, "recordId")) });
  deleteRecord = async ({ params }) => response(await this.freeDomainsService.deleteRecord(path(params, "accountId"), path(params, "domain"), path(params, "recordId")));
}
