import { readJsonBody } from "../lib/request-body.js";

export class SaasController {
  constructor({ saasService }) { this.service = saasService; }
  get = async ({ params }) => ({ statusCode: 200, body: { saas: await this.service.getOverview(params.zoneId) } });
  setFallback = async ({ request, params }) => ({ statusCode: 200, body: { fallback: await this.service.setFallbackOrigin(params.zoneId, await readJsonBody(request)) } });
  createTarget = async ({ request, params }) => ({ statusCode: 201, body: { record: await this.service.createCnameTarget(params.zoneId, await readJsonBody(request)) } });
  createHostname = async ({ request, params }) => ({ statusCode: 201, body: { hostname: await this.service.createHostname(params.zoneId, await readJsonBody(request)) } });
  deleteHostname = async ({ params }) => ({ statusCode: 200, body: await this.service.deleteHostname(params.zoneId, params.hostnameId) });
}
