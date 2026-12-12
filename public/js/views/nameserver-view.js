import { state } from "../state.js";
import { escapeHtml, statusLabel } from "../utils.js";
import { nameserverValues } from "../actions/nameserver-actions.js";

export function renderNameserverDialog() {
  const zone = state.nameserverZone;
  if (!zone) return "";
  const values = nameserverValues(zone);
  const originals = (zone.originalNameServers || []).filter((value) => typeof value === "string");
  return `<div class="nameserver-backdrop">
    <section class="nameserver-dialog" role="dialog" aria-modal="true" aria-labelledby="nameserver-title" tabindex="-1">
      <div class="nameserver-heading"><h2 id="nameserver-title">修改名称服务器</h2><button id="nameserver-close" class="ghost-button" type="button" aria-label="关闭名称服务器弹窗">关闭</button></div>
      <p class="nameserver-domain">${escapeHtml(zone.name)}</p>
      <p>Cloudflare 接入状态：<strong>${escapeHtml(statusLabel(zone.status) || zone.status || "未知")}</strong></p>
      <p>前往域名注册商，将原名称服务器替换为以下全部名称服务器。接入状态以 Cloudflare 检测结果为准。</p>
      ${values.length ? `<ol class="nameserver-list">${values.map((value, index) => `<li><code>${escapeHtml(value)}</code><button class="ghost-button" type="button" data-nameserver-copy="${index}">复制</button></li>`).join("")}</ol>
        <div class="nameserver-buttons"><button class="ghost-button" type="button" data-nameserver-copy="comma">复制全部（逗号分隔）</button><button class="ghost-button" type="button" data-nameserver-copy="lines">复制全部（每行一个）</button></div>` : `<div class="notice">Cloudflare 暂未返回名称服务器，请重新获取。</div>`}
      ${originals.length ? `<details><summary>原名称服务器</summary><p class="nameserver-original">${originals.map(escapeHtml).join("<br>")}</p></details>` : ""}
      <p class="nameserver-feedback" role="status">${escapeHtml(state.nameserverNotice)}</p>
      <button id="nameserver-refresh" class="primary-button" type="button" ${state.nameserverLoading ? "disabled" : ""}>${state.nameserverLoading ? "正在获取…" : "重新获取状态与名称服务器"}</button>
    </section></div>`;
}
