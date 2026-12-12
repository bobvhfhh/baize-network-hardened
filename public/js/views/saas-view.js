import { state } from "../state.js";
import { escapeHtml as e } from "../utils.js";
import { renderShell } from "./shell-view.js";

function verification(title, value) {
  if (!value || (Array.isArray(value) && !value.length)) return "";
  return `<div class="tool-verification"><strong>${title}</strong><pre>${e(JSON.stringify(value, null, 2))}</pre></div>`;
}
function hostCard(host, disabled) {
  return `<article class="tool-resource"><div class="tool-toolbar"><div><h3>${e(host.hostname)}</h3><p>主机名：<span class="tool-status">${e(host.status)}</span> · SSL：<span class="tool-status">${e(host.ssl.status)}</span></p></div><button type="button" class="ghost-button" data-saas-delete="${e(host.id)}" ${disabled}>删除</button></div>
    ${verification("域名所有权 TXT 验证", host.ownershipVerification)}
    ${verification("域名所有权 HTTP 验证", host.ownershipVerificationHttp)}
    ${verification("证书验证记录", host.ssl.validationRecords)}
    ${verification("域名验证反馈", host.verificationErrors)}
    ${verification("证书验证反馈", host.ssl.validationErrors)}
    ${!host.ssl.validationRecords.length && host.ssl.status !== "active" ? `<p>验证记录可能稍后生成，请刷新状态。主机名与 SSL 均为 active 后才完成接入。</p>` : ""}
  </article>`;
}

export function renderSaasView() {
  const model = state.saas, data = model.overview, disabled = model.saving || model.loading ? "disabled" : "";
  const writeDisabled = !model.loaded || disabled ? "disabled" : "";
  const pendingDelete = data?.hostnames.find((item) => item.id === model.deleteId);
  renderShell(`<section class="content domain-tools-content">
    <section class="panel tool-intro"><span class="feature-badge">Cloudflare for SaaS</span><h2>SaaS 优选</h2><p>配置自有回退源与 CNAME 接入入口，管理访问域名及证书验证。</p></section>
    <section class="panel tool-panel"><div class="tool-toolbar"><label class="tool-field"><span>SaaS 域名</span><select id="saas-zone" ${model.saving ? "disabled" : ""}><option value="">选择域名</option>${state.zones.map((zone) => `<option value="${e(zone.id)}" ${zone.id === model.zoneId ? "selected" : ""}>${e(zone.name)}</option>`).join("")}</select></label><button id="saas-refresh" type="button" class="ghost-button" ${disabled || !model.zoneId ? "disabled" : ""}>${model.loading ? "正在读取…" : "刷新状态"}</button></div>
      ${!state.zones.length ? `<p>请先在域名管理中添加 SaaS 域名。API Token 需要该域名的 DNS 编辑及 SSL 和证书权限。</p>` : ""}
      ${model.notice ? `<div class="notice" role="status">${e(model.notice)}</div>` : ""}
      ${model.loading ? `<p class="tool-loading">正在读取回退源、自定义主机名和 DNS 记录…</p>` : ""}
    </section>
    <div class="tool-grid">
      <section class="panel tool-panel"><h3>1. 配置回退源</h3><p>先在此域名下创建开启代理的 A、AAAA 或 CNAME 记录，再将其设为回退源。</p>
        ${data ? `<p>当前回退源：<code>${e(data.fallback.origin || "尚未配置")}</code> <span class="tool-status">${e(data.fallback.status)}</span></p>` : ""}
        <form id="saas-fallback-form" class="tool-form"><label class="tool-field"><span>回退源主机名</span><input name="origin" required placeholder="origin.example.com" value="${e(model.fallbackDraft || "")}" ${writeDisabled}></label><button class="primary-button" type="submit" ${writeDisabled}>保存回退源</button></form>
      </section>
      <section class="panel tool-panel"><h3>2. 创建 CNAME 入口</h3><p>创建开启代理的 CNAME，指向当前回退源。客户域名可在 DNS 托管商设置 CNAME 指向该入口。</p>
        <form id="saas-target-form" class="tool-form"><label class="tool-field"><span>入口主机名</span><input name="cname" required placeholder="edge.example.com" value="${e(model.cnameDraft)}" ${writeDisabled}></label><button class="primary-button" type="submit" ${writeDisabled}>创建 CNAME 入口</button></form>
        ${(data?.cnameTargets || []).map((record) => `<div class="tool-copy-row"><code>${e(record.name)}</code><button class="ghost-button" type="button" data-saas-copy="${e(record.name)}">复制接入目标</button></div>`).join("")}
      </section>
    </div>
    <section class="panel tool-panel"><h3>3. 添加自定义主机名</h3><p>填写客户实际访问的子域名。域名所有权验证与 SSL 证书验证分别展示；根域接入需另行满足 Cloudflare Apex Proxying 条件。</p>
      <form id="saas-hostname-form" class="tool-inline-form"><label class="tool-field"><span>访问主机名</span><input name="hostname" required placeholder="www.customer.com" value="${e(model.hostnameDraft)}" ${writeDisabled}></label><label class="tool-field"><span>证书验证方式</span><select name="method" ${writeDisabled}><option value="http" ${model.methodDraft === "http" ? "selected" : ""}>HTTP</option><option value="txt" ${model.methodDraft === "txt" ? "selected" : ""}>TXT</option></select></label><button class="primary-button" type="submit" ${writeDisabled}>添加主机名</button></form>
    </section>
    <section class="panel tool-panel"><h3>自定义主机名与验证</h3>
      ${pendingDelete ? `<div class="tool-confirm" role="alert"><strong>确认删除 ${e(pendingDelete.hostname)}？</strong><p>删除后该主机名将不再由此 SaaS 配置提供服务。</p><div class="tool-buttons"><button id="saas-delete-confirm" type="button" class="primary-button" ${disabled}>确认删除</button><button id="saas-delete-cancel" type="button" class="ghost-button" ${disabled}>取消</button></div></div>` : ""}
      ${data?.hostnames.length ? data.hostnames.map((host) => hostCard(host, writeDisabled)).join("") : `<p>${model.loading ? "正在读取…" : "暂无自定义主机名。"}</p>`}
    </section>
  </section>`);
}
