import { HttpError } from "../../lib/http-error.js";

export function normalizeDnsRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
    ["id", "type", "name"].some((key) => typeof record[key] !== "string" || !record[key]) ||
    typeof record.content !== "string") {
    throw new HttpError(502, "Cloudflare DNS 记录返回格式异常，请稍后重试。");
  }

  return {
    id: record.id,
    type: record.type,
    name: record.name,
    content: record.content,
    ttl: record.ttl,
    priority: record.priority ?? null,
    proxied: Boolean(record.proxied),
    proxiable: Boolean(record.proxiable),
    comment: record.comment ?? "",
    tags: Array.isArray(record.tags) ? record.tags : [],
    createdOn: record.created_on,
    modifiedOn: record.modified_on,
  };
}
