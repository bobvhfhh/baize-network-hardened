import { isDeepStrictEqual } from "node:util";

import { HttpError } from "../../lib/http-error.js";

export function assertZoneSettingWrite(result, settingId, value) {
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      !Object.hasOwn(result, "value") || !isDeepStrictEqual(result.value, value) ||
      (Object.hasOwn(result, "id") && result.id !== settingId)) {
    throw new HttpError(502, "Cloudflare 设置写入结果未确认，请重新读取后重试。");
  }
}
