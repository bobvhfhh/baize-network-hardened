import { escapeHtml } from "../utils.js";

export function renderCloudflareCredentialFields(account = {}, { disabled = false, fieldClass = "connect-field" } = {}) {
  const isGlobalKey = account.authType === "global_api_key";

  return `
    <div data-cf-credentials>
      <label class="${fieldClass}">
        <span>凭据类型</span>
        <select name="authType" data-cf-auth-type ${disabled ? "disabled" : ""}>
          <option value="api_token" ${isGlobalKey ? "" : "selected"}>API Token（推荐，限定权限）</option>
          <option value="global_api_key" ${isGlobalKey ? "selected" : ""}>Global API Key（兼容旧账号）</option>
        </select>
      </label>
      <label class="${fieldClass}" data-cf-mode="api_token" ${isGlobalKey ? "hidden" : ""}>
        <span>Cloudflare API Token</span>
        <input name="apiToken" type="password" autocomplete="off" placeholder="仅授予所需权限的 Token" value="${escapeHtml(account.apiToken || "")}" ${disabled || isGlobalKey ? "disabled" : ""} />
      </label>
      <label class="${fieldClass}" data-cf-mode="global_api_key" ${isGlobalKey ? "" : "hidden"}>
        <span>Cloudflare 登录邮箱</span>
        <input name="cfEmail" type="email" autocomplete="email" placeholder="name@example.com" value="${escapeHtml(account.cfEmail || "")}" ${disabled || !isGlobalKey ? "disabled" : ""} />
      </label>
      <label class="${fieldClass}" data-cf-mode="global_api_key" ${isGlobalKey ? "" : "hidden"}>
        <span>Cloudflare Global API Key</span>
        <input name="cfApiKey" type="password" autocomplete="off" placeholder="拥有整个账号的 API 权限" value="${escapeHtml(account.cfApiKey || "")}" ${disabled || !isGlobalKey ? "disabled" : ""} />
      </label>
      <p class="setup-note">仅管理 DNS 时，选择 Zone / Zone / Read 与 Zone / DNS / Edit，并将 Zone Resources 限定到指定域名。Workers、缓存、证书等功能需对应权限；面板不会自动扩展 Token 权限。</p>
    </div>
  `;
}
