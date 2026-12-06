export const officialCloudflareApi = "https://api.cloudflare.com/client/v4";

export function resolveCloudflareEndpoint(base = officialCloudflareApi, mode = "official") {
  if (!["official", "custom-https", "loopback-http"].includes(mode)) {
    throw new Error("CLOUDFLARE_API_ENDPOINT_MODE 必须为 official、custom-https 或 loopback-http。");
  }

  // Check the original spelling before URL normalizes dot segments, backslashes and IP aliases.
  const match = typeof base === "string" && !/[\s\u0000-\u001f\u007f]/u.test(base) &&
    /^(https?):\/\/(\[[a-f\d:]+\]|[a-z\d.-]+)(?::\d+)?((?:\/[a-z\d._~-]+)*\/?)$/i.exec(base);
  const invalid = () => new Error("CLOUDFLARE_API_BASE_URL 必须是无用户信息、查询参数或片段的 HTTP(S) 地址，且路径只能包含普通路径段。");
  if (!match || match[3].split("/").some((segment) => segment === "." || segment === "..")) throw invalid();

  let url;
  try { url = new URL(base); } catch { throw invalid(); }
  const canonical = url.href.replace(/\/$/, "");
  if (mode === "official" && canonical === officialCloudflareApi) return canonical;
  if (mode === "custom-https" && url.protocol === "https:") return canonical;
  if (mode === "loopback-http" && url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(match[2])) return canonical;
  throw new Error("Cloudflare API 地址与 CLOUDFLARE_API_ENDPOINT_MODE 不匹配。默认只允许官方 HTTPS；本机 HTTP 仅接受 127.0.0.1 或 [::1]。");
}
