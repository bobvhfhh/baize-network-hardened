import { HttpError } from "../../lib/http-error.js";

const maxListPages = 1000;

export function assertListPageLimit(page) {
  if (page > maxListPages) {
    throw new HttpError(502, `Cloudflare 列表超过 ${maxListPages} 页，已停止加载。`);
  }
}
