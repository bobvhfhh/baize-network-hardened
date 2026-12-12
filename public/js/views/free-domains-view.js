import { state } from "../state.js";
import { escapeHtml as e } from "../utils.js";
import { renderShell } from "./shell-view.js";

const labels = { dnshe: "DNSHE", gname: "Gname", digitalplat: "DigitalPlat" };
function domainRows(model, account) {
  if (!model.domains.length) return `<p>${model.loading ? "正在读取域名…" : "当前连接暂无域名。"}</p>`;
  return model.domains.map((domain) => {
    const zone = state.zones.find((item) => item.name.toLowerCase() === domain.name.toLowerCase());
    return `<article class="tool-resource ${domain.name === model.domainName ? "tool-selected" : ""}"><div class="tool-toolbar"><div><h3>${e(domain.name)}</h3><p>${e(domain.status || "未知")} · 到期：${e(domain.expiresAt || "服务商未提供")}</p></div><div class="tool-buttons"><button type="button" class="ghost-button" data-provider-domain="${e(domain.name)}" ${model.saving ? "disabled" : ""}>${account.capabilities.dns ? "管理 DNS" : "查看详情"}</button>${account.capabilities.importDomains ? `<button type="button" class="ghost-button" data-provider-remove="${e(domain.name)}" ${model.saving || model.loading ? "disabled" : ""}>移出清单</button>` : ""}</div></div>
      ${domain.nameServers?.length ? `<p class="tool-small">名称服务器：${domain.nameServers.map(e).join(", ")}</p>` : ""}
      <div class="tool-buttons">${zone ? `<button class="ghost-button" type="button" data-provider-zone="${e(zone.id)}">Cloudflare DNS</button><button class="ghost-button" type="button" data-provider-nameservers="${e(zone.id)}">Cloudflare 名称服务器</button>` : `<span class="tool-small">当前 Cloudflare 账号尚无同名 Zone，可在域名管理添加。</span>`}<button type="button" class="ghost-button" data-provider-saas="${e(domain.name)}">填入 SaaS 主机名</button></div>
    </article>`;
  }).join("");
}
function recordsPanel(model, account) {
  if (!model.domainName) return "";
  if (!account.capabilities.dns) return `<section class="panel tool-panel"><h3>${e(model.domainName)}</h3><p>DigitalPlat 使用手动清单。若该域名由 Cloudflare 托管 DNS，可通过上方关联入口管理解析及查看名称服务器。</p></section>`;
  const draft = model.recordDraft, disabled = model.loading || model.saving || !model.recordsLoaded ? "disabled" : "";
  const gnameNewRecord = account.provider === "gname" && !draft.id;
  const ttlMin = gnameNewRecord && draft.type !== "MX" ? 600 : 1;
  const ttlMax = gnameNewRecord ? 600 : 86400;
  return `<section class="panel tool-panel"><div class="tool-toolbar"><h3>${e(model.domainName)} 的 DNS 记录</h3><button class="ghost-button" type="button" id="provider-records-refresh" ${model.loading || model.saving ? "disabled" : ""}>刷新记录</button></div>
    <p>记录写入所选服务商。若名称服务器已委派给 Cloudflare，请在 Cloudflare DNS 中配置生效记录。</p>
    <form id="provider-record-form" class="tool-record-form">
      <label class="tool-field"><span>类型</span><select name="type" ${disabled}>${account.capabilities.recordTypes.map((type) => `<option ${type === draft.type ? "selected" : ""}>${e(type)}</option>`).join("")}</select></label>
      <label class="tool-field"><span>主机名</span><input name="name" required value="${e(draft.name)}" placeholder="@ 或 www" ${disabled}></label>
      <label class="tool-field tool-wide"><span>记录值</span><textarea name="content" required rows="2" ${disabled}>${e(draft.content)}</textarea></label>
      <label class="tool-field"><span>TTL（秒）</span><input name="ttl" type="number" min="${ttlMin}" max="${ttlMax}" required value="${e(draft.ttl)}" ${disabled}></label>
      <label class="tool-field"><span>MX 优先级</span><input name="priority" type="number" min="${account.provider === "gname" ? "1" : "0"}" max="${account.provider === "gname" ? "50" : "65535"}" value="${e(draft.priority)}" ${disabled}></label>
      <div class="tool-buttons tool-wide"><button class="primary-button" type="submit" ${disabled}>${model.saving ? "保存中…" : draft.id ? "保存修改" : "添加记录"}</button><button class="ghost-button" type="button" id="provider-record-cancel" ${model.saving ? "disabled" : ""}>清空表单</button></div>
    </form>
    ${account.provider === "gname" ? `<p class="tool-small">Gname 新增非 MX 记录的 TTL 固定为 600 秒，新增 MX 记录为 1–600 秒；编辑记录允许 1–86400 秒。列表未提供 TTL 时，编辑表单默认使用 600 秒。</p>` : ""}
    ${model.records.map((record) => `<article class="tool-resource"><div class="tool-toolbar"><div><h3>${e(record.name)} <span class="tool-status">${e(record.type)}</span></h3><code class="tool-record-value">${e(record.content)}</code><p>TTL：${record.ttl == null ? "服务商未提供" : `${e(record.ttl)} 秒`}${record.priority == null ? "" : ` · 优先级：${e(record.priority)}`}</p></div><div class="tool-buttons"><button type="button" class="ghost-button" data-provider-record-edit="${e(record.id)}" ${disabled || !account.capabilities.recordTypes.includes(record.type) ? "disabled" : ""}>编辑</button><button type="button" class="ghost-button" data-provider-record-delete="${e(record.id)}" ${disabled}>删除</button></div></div></article>`).join("") || `<p>${model.loading ? "正在读取记录…" : "暂无 DNS 记录。"}</p>`}
  </section>`;
}

export function renderFreeDomainsView() {
  const model = state.freeDomains, account = model.accounts.find((item) => item.id === model.accountId);
  const disabled = model.saving || model.loading ? "disabled" : "";
  const provider = model.accountProvider, manual = provider === "digitalplat", imported = model.importDraft;
  renderShell(`<section class="content domain-tools-content">
    <section class="panel tool-intro"><span class="feature-badge">DigitalPlat · DNSHE · Gname</span><h2>免费域名</h2><p>管理已有域名、到期时间及 DNS 记录。DNSHE 与 Gname 使用 API 同步，DigitalPlat 使用手动清单。</p></section>
    <section class="panel tool-panel"><h3>添加服务商连接</h3><form id="provider-account-form" class="tool-record-form">
      <label class="tool-field"><span>服务商</span><select name="provider" id="provider-type" ${disabled}>${Object.entries(labels).map(([value, label]) => `<option value="${value}" ${provider === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="tool-field"><span>连接名称</span><input name="name" required maxlength="100" placeholder="我的 ${labels[provider]}" value="${e(model.accountNameDraft)}" ${disabled}></label>
      ${manual ? `<p class="tool-wide">DigitalPlat 手动清单可记录域名、到期时间与名称服务器。自动同步需要该账号后台的 API Documentation。</p>` : `<label class="tool-field"><span>${provider === "gname" ? "APPID" : "API Key"}</span><input name="apiKey" type="password" autocomplete="off" required ${disabled}></label><label class="tool-field"><span>${provider === "gname" ? "APPKEY" : "API Secret"}</span><input name="apiSecret" type="password" autocomplete="new-password" required ${disabled}></label><p class="tool-small tool-wide">凭据在服务端加密保存。DNSHE 在后台 API Keys 页面创建；Gname 在 API 管理启用接口并授权服务器出口 IP。</p>`}
      <button class="primary-button" type="submit" ${disabled}>${model.saving ? "保存中…" : "保存连接"}</button>
    </form></section>
    <section class="panel tool-panel"><div class="tool-toolbar"><label class="tool-field"><span>当前连接</span><select id="provider-account" ${model.saving ? "disabled" : ""}><option value="">选择连接</option>${model.accounts.map((item) => `<option value="${e(item.id)}" ${item.id === model.accountId ? "selected" : ""}>${e(item.name)} · ${e(labels[item.provider])}${item.mode === "manual" ? "（手动清单）" : ""}</option>`).join("")}</select></label><div class="tool-buttons"><button class="ghost-button" type="button" id="provider-refresh" ${disabled}>刷新域名</button><button class="ghost-button" type="button" id="provider-disconnect" ${disabled || !account ? "disabled" : ""}>移除连接</button></div></div>
      ${model.notice ? `<div class="notice" role="status">${e(model.notice)}</div>` : ""}
      ${account ? domainRows(model, account) : `<p>${model.loading ? "正在读取服务商连接…" : "添加连接后，可查看已有域名。"}</p>`}
    </section>
    ${account?.capabilities.importDomains ? `<section class="panel tool-panel"><h3>维护 DigitalPlat 手动清单</h3><form id="provider-import-form" class="tool-record-form"><label class="tool-field"><span>域名</span><input name="name" required placeholder="example.domain" value="${e(imported.name)}" ${disabled}></label><label class="tool-field"><span>到期日期</span><input name="expiresAt" type="date" value="${e(imported.expiresAt)}" ${disabled}></label><label class="tool-field tool-wide"><span>当前名称服务器（逗号或换行分隔，可留空）</span><textarea name="nameServers" rows="2" ${disabled}>${e(imported.nameServers)}</textarea></label><button class="primary-button" type="submit" ${disabled}>保存到清单</button></form><p class="tool-small">同名域名会更新清单中的到期时间与名称服务器。</p></section>` : ""}
    ${account ? recordsPanel(model, account) : ""}
  </section>`);
}
