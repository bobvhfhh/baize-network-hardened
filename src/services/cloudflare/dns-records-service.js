import { isDeepStrictEqual } from "node:util";

import { HttpError } from "../../lib/http-error.js";
import { normalizeDnsRecord } from "./dns-record-normalizer.js";
import { assertListPageLimit } from "./pagination.js";

const supportedRecordTypes = new Set(["A", "AAAA", "CNAME", "TXT", "MX", "NS"]);
const proxiableRecordTypes = new Set(["A", "AAAA", "CNAME"]);
const zoneIdPattern = /^[a-z0-9]{32}$/i;
const recordIdPattern = /^[a-z0-9]{32}$/i;
const maxBulkRecords = 100;
export const speedDeployManagedComment = "一键加速优选域名";

function assertCloudflareId(value, label, pattern = zoneIdPattern) {
  if (!pattern.test(String(value || ""))) {
    throw new HttpError(400, `${label} 无效`);
  }
}

function normalizeRecordInput(input, { partial = false } = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "DNS 记录必须是有效的记录对象");
  }

  for (const field of ["type", "currentType", "name", "content", "comment", "ttl", "priority"]) {
    if (input[field] !== null && typeof input[field] === "object") {
      throw new HttpError(400, `DNS 记录字段 ${field} 不能是对象或数组`);
    }
  }

  if (input.proxied !== undefined && typeof input.proxied !== "boolean") {
    throw new HttpError(400, "DNS 记录字段 proxied 必须是布尔值");
  }

  const record = {};
  const type = String(input.type || "").trim().toUpperCase();

  if (!partial || type) {
    if (!supportedRecordTypes.has(type)) {
      throw new HttpError(400, "DNS 记录类型暂不支持");
    }

    record.type = type;
  }

  if (!partial || input.name !== undefined) {
    const name = String(input.name || "").trim();

    if (!name || name.length > 255) {
      throw new HttpError(400, "DNS 记录名称不能为空，且长度不能超过 255");
    }

    record.name = name;
  }

  if (!partial || input.content !== undefined) {
    const content = String(input.content || "").trim();

    if (!content || content.length > 4096) {
      throw new HttpError(400, "DNS 记录内容不能为空，且长度不能超过 4096");
    }

    record.content = content;
  }

  if (!partial || input.ttl !== undefined) {
    const ttl = Number(input.ttl ?? 1);

    if (!Number.isInteger(ttl) || (ttl !== 1 && (ttl < 30 || ttl > 86400))) {
      throw new HttpError(400, "TTL 必须为 1（自动）或 30 到 86400 秒（非 Enterprise 最低 60 秒）");
    }

    record.ttl = ttl;
  }

  const effectiveType = record.type || String(input.currentType || "").trim().toUpperCase();

  if (input.priority !== undefined && input.priority !== "") {
    const priority = Number(input.priority);

    if (!Number.isInteger(priority) || priority < 0 || priority > 65535) {
      throw new HttpError(400, "优先级必须是 0 到 65535 的整数");
    }

    record.priority = priority;
  } else if (!partial && effectiveType === "MX") {
    record.priority = 10;
  }

  if (input.proxied !== undefined && proxiableRecordTypes.has(effectiveType)) {
    record.proxied = input.proxied;
  }

  if (input.comment !== undefined) {
    const comment = String(input.comment || "").trim();

    if (comment.length > 500) {
      throw new HttpError(400, "备注长度不能超过 500");
    }

    record.comment = comment;
  }

  return record;
}

function sameDnsValue(left, right) {
  return String(left ?? "").trim().toLowerCase() === String(right ?? "").trim().toLowerCase();
}

function matchesExpectedRecord(current, expected) {
  return Object.entries(expected || {}).every(([key, value]) =>
    ["type", "name", "content"].includes(key)
      ? sameDnsValue(current[key], value)
      : isDeepStrictEqual(current[key], value)
  );
}

function matchesCnameTarget(record, expected) {
  return record?.type === expected.type &&
    sameDnsValue(record.name, expected.name) &&
    sameDnsValue(record.content, expected.content) &&
    record.ttl === expected.ttl &&
    record.proxied === expected.proxied &&
    sameDnsValue(record.comment, expected.comment);
}

function sameDnsRecord(left, right) {
  return left?.id === right?.id &&
    sameDnsValue(left?.type, right?.type) &&
    sameDnsValue(left?.name, right?.name) &&
    sameDnsValue(left?.content, right?.content) &&
    left?.ttl === right?.ttl &&
    left?.priority === right?.priority &&
    left?.proxied === right?.proxied &&
    sameDnsValue(left?.comment, right?.comment) &&
    isDeepStrictEqual(left?.tags, right?.tags);
}

function possibleCnameWriteError(name, writeError, readError) {
  const detail = readError ? ` Read-back failed: ${readError.message}` : "";
  return new HttpError(502,
    `Cloudflare DNS write for ${name} could not be confirmed; the record may have been written. ` +
    `Check its current value before retrying. Original error: ${writeError.message}${detail}`);
}

export class DnsRecordsService {
  constructor({ cloudflareClient, perPage = 100 }) {
    this.cloudflareClient = cloudflareClient;
    this.perPage = perPage;
    this.mutationLocks = new Map();
  }

  async withRecordMutation(zoneId, recordId, operation) {
    const key = `${String(zoneId).toLowerCase()}:${String(recordId).toLowerCase()}`;
    const previous = this.mutationLocks.get(key);
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.mutationLocks.set(key, current);
    if (previous) await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.mutationLocks.get(key) === current) this.mutationLocks.delete(key);
    }
  }

  async confirmCnameWrite(zoneId, recordBody, previousRecord, writeError) {
    let records;
    try {
      records = (await this.listRecords(zoneId))
        .filter((record) => sameDnsValue(record.name, recordBody.name));
    } catch (readError) {
      throw possibleCnameWriteError(recordBody.name, writeError, readError);
    }

    const confirmed = records.find((record) =>
      (!previousRecord || record.id === previousRecord.id) && matchesCnameTarget(record, recordBody)
    );
    if (confirmed) return confirmed;

    const unchanged = previousRecord
      ? records.some((record) => sameDnsRecord(record, previousRecord))
      : records.length === 0;
    if (unchanged) throw writeError;

    throw possibleCnameWriteError(recordBody.name, writeError);
  }

  async listRecords(zoneId) {
    assertCloudflareId(zoneId, "区域 ID");

    const records = [];
    let page = 1;
    let totalPages = 1;

    do {
      assertListPageLimit(page);
      const payload = await this.cloudflareClient.get(`zones/${zoneId}/dns_records`, {
        page,
        per_page: this.perPage,
        order: "type",
        direction: "asc",
      });

      if (!Array.isArray(payload.result)) {
        throw new HttpError(502, "Cloudflare API 返回格式异常，请稍后重试。");
      }

      records.push(...payload.result.map(normalizeDnsRecord));

      const reportedTotalPages = Number(payload.result_info?.total_pages);
      totalPages =
        Number.isFinite(reportedTotalPages) && reportedTotalPages >= page
          ? reportedTotalPages
          : page;
      page += 1;
    } while (page <= totalPages);

    return records;
  }

  async createRecord(zoneId, input) {
    assertCloudflareId(zoneId, "区域 ID");
    const payload = await this.cloudflareClient.post(
      `zones/${zoneId}/dns_records`,
      normalizeRecordInput(input)
    );

    return normalizeDnsRecord(payload.result);
  }

  async createRecords(zoneId, inputs = []) {
    assertCloudflareId(zoneId, "区域 ID");

    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new HttpError(400, "请至少提供一条 DNS 记录");
    }

    if (inputs.length > maxBulkRecords) {
      throw new HttpError(400, `单次最多批量添加 ${maxBulkRecords} 条 DNS 记录`);
    }

    const normalizedInputs = inputs.map((input) => normalizeRecordInput(input));
    const records = [];

    for (const input of normalizedInputs) {
      const payload = await this.cloudflareClient.post(`zones/${zoneId}/dns_records`, input);
      records.push(normalizeDnsRecord(payload.result));
    }

    return records;
  }

  async upsertCnameRecord(zoneId, input = {}) {
    assertCloudflareId(zoneId, "区域 ID");
    const recordBody = normalizeRecordInput({
      ttl: 1,
      proxied: false,
      ...input,
      type: "CNAME",
    });
    const records = await this.listRecords(zoneId);
    const existingRecords = records.filter((record) => record.name === recordBody.name);
    const blockingRecords = existingRecords.filter((record) => record.type !== "CNAME");

    if (blockingRecords.length > 0) {
      const types = [...new Set(blockingRecords.map((record) => record.type).filter(Boolean))]
        .join("、");

      throw new HttpError(
        409,
        `${recordBody.name} 已存在 ${types || "其它"} 解析，请先清理后再添加 Worker 优选`
      );
    }

    if (existingRecords.length > 1) {
      throw new HttpError(
        409,
        `${recordBody.name} 存在多条 CNAME 解析，请先保留一条后再添加 Worker 优选`
      );
    }

    if (existingRecords.length === 1) {
      const [record] = existingRecords;
      return this.withRecordMutation(zoneId, record.id, async () => {
        const current = (await this.listRecords(zoneId)).find((item) => item.id === record.id);
        if (!current || current.type !== "CNAME" || !sameDnsValue(current.name, recordBody.name)) {
          throw new HttpError(409, "DNS 记录已发生变化，请重新读取后重试。");
        }
        if (current.comment === speedDeployManagedComment) {
          throw new HttpError(409, `${current.name} 正由一键加速管理，请先删除对应加速部署后再添加 Worker 优选`);
        }
        if (
          sameDnsValue(current.content, recordBody.content) &&
          current.ttl === recordBody.ttl &&
          current.proxied === false &&
          sameDnsValue(current.comment, recordBody.comment)
        ) {
          return current;
        }
        let writeError;
        try {
          const payload = await this.cloudflareClient.patch(
            `zones/${zoneId}/dns_records/${record.id}`,
            recordBody
          );
          const written = normalizeDnsRecord(payload?.result);
          if (written.id === record.id && matchesCnameTarget(written, recordBody)) return written;
          writeError = new HttpError(502, "Cloudflare DNS CNAME update response did not match the requested value");
        } catch (error) {
          writeError = error;
        }
        return this.confirmCnameWrite(zoneId, recordBody, current, writeError);
      });
    }

    let writeError;
    try {
      const payload = await this.cloudflareClient.post(`zones/${zoneId}/dns_records`, recordBody);
      const written = normalizeDnsRecord(payload?.result);
      if (matchesCnameTarget(written, recordBody)) return written;
      writeError = new HttpError(502, "Cloudflare DNS CNAME create response did not match the requested value");
    } catch (error) {
      writeError = error;
    }
    return this.confirmCnameWrite(zoneId, recordBody, null, writeError);
  }

  async updateRecord(zoneId, recordId, input, { expectedRecord, unchangedRecord } = {}) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareId(recordId, "DNS 记录 ID", recordIdPattern);
    const body = normalizeRecordInput(input);
    return this.withRecordMutation(zoneId, recordId, async () => {
      if (expectedRecord || unchangedRecord) {
        const current = (await this.listRecords(zoneId)).find((record) => record.id === recordId);
        if (!current) {
          throw new HttpError(409, "DNS 记录已发生变化，无法安全恢复。");
        }
        if (unchangedRecord && matchesExpectedRecord(current, unchangedRecord)) {
          return current;
        }
        if (expectedRecord && !matchesExpectedRecord(current, expectedRecord)) {
          throw new HttpError(409, "DNS 记录已发生变化，无法安全恢复。");
        }
      }
      const payload = await this.cloudflareClient.patch(
        `zones/${zoneId}/dns_records/${recordId}`,
        body
      );

      return normalizeDnsRecord(payload.result);
    });
  }

  async deleteRecord(zoneId, recordId, { expectedRecord } = {}) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareId(recordId, "DNS 记录 ID", recordIdPattern);
    return this.withRecordMutation(zoneId, recordId, async () => {
      if (expectedRecord) {
        const current = (await this.listRecords(zoneId)).find((record) => record.id === recordId);
        if (!current) return { id: recordId };
        if (!matchesExpectedRecord(current, expectedRecord)) {
          throw new HttpError(409, "DNS 记录已发生变化，无法安全清理。");
        }
      }
      const payload = await this.cloudflareClient.delete(
        `zones/${zoneId}/dns_records/${recordId}`
      );

      if (payload.result && Object.hasOwn(payload.result, "id") && payload.result.id !== recordId) {
        throw new HttpError(502, "Cloudflare DNS 记录删除结果未确认。");
      }
      return { id: recordId };
    });
  }

  async deleteRecords(zoneId, recordIds = []) {
    assertCloudflareId(zoneId, "区域 ID");

    if (!Array.isArray(recordIds) || recordIds.length === 0) {
      throw new HttpError(400, "请选择要删除的 DNS 记录");
    }

    if (recordIds.length > maxBulkRecords) {
      throw new HttpError(400, `单次最多批量删除 ${maxBulkRecords} 条 DNS 记录`);
    }

    if (recordIds.some((recordId) => typeof recordId !== "string")) {
      throw new HttpError(400, "DNS 记录 ID 必须是字符串");
    }

    const uniqueRecordIds = [...new Set(recordIds.map((recordId) => recordId.trim()))];

    for (const recordId of uniqueRecordIds) {
      assertCloudflareId(recordId, "DNS 记录 ID", recordIdPattern);
    }

    const deleted = [];

    for (const recordId of uniqueRecordIds) {
      deleted.push(await this.deleteRecord(zoneId, recordId));
    }

    return deleted;
  }
}
