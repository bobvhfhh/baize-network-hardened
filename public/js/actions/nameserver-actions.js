import { fetchZone } from "../api.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { resetNameservers, state } from "../state.js";

export function nameserverValues(zone) {
  return (Array.isArray(zone?.nameServers) ? zone.nameServers : [])
    .filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim());
}

export function createNameserverActions({ renderApp }) {
  let returnZoneId = "";
  let returnSource = "zoneNameservers";
  function openNameservers(zoneOrId, opener) {
    if (!isAccountContextCurrent(captureAccountContext())) return;
    const zone = typeof zoneOrId === "string" ? state.zones.find((item) => item.id === zoneOrId) : zoneOrId;
    if (!zone?.id) return;
    returnZoneId = typeof zoneOrId === "string" ? zoneOrId : "";
    returnSource = opener?.dataset?.providerNameservers === zone.id ? "providerNameservers" : "zoneNameservers";
    resetNameservers();
    state.nameserverZone = { ...zone, nameServers: nameserverValues(zone) };
    renderApp();
  }
  function closeNameservers() {
    resetNameservers();
    renderApp();
    const selector = returnSource === "providerNameservers" ? "[data-provider-nameservers]" : "[data-zone-nameservers]";
    const button = returnZoneId ? Array.from(document.querySelectorAll?.(selector) || [])
      .find((item) => item.dataset[returnSource] === returnZoneId) : document.querySelector("#domain-input");
    button?.focus?.();
  }
  async function refreshNameservers() {
    if (!state.nameserverZone || state.nameserverLoading) return;
    const scope = captureAccountContext(), generation = state.nameserverGeneration;
    const id = state.nameserverZone.id;
    const current = () => isAccountContextCurrent(scope) && generation === state.nameserverGeneration && state.nameserverZone?.id === id;
    state.nameserverLoading = true;
    state.nameserverNotice = "";
    renderApp();
    try {
      const zone = await fetchZone(id);
      if (current()) state.nameserverZone = { ...zone, nameServers: nameserverValues(zone) };
    } catch (error) {
      if (current()) state.nameserverNotice = error.message;
    } finally {
      if (current()) { state.nameserverLoading = false; renderApp(); }
    }
  }
  async function copyNameservers(format) {
    if (!state.nameserverZone) return;
    const values = nameserverValues(state.nameserverZone);
    const value = format === "comma" ? values.join(", ") : format === "lines" ? values.join("\n") : values[Number(format)];
    if (!value) return;
    const scope = captureAccountContext(), generation = state.nameserverGeneration;
    let notice;
    try { await navigator.clipboard.writeText(value); notice = "已复制名称服务器"; }
    catch { notice = "复制失败，请选中名称服务器文本手动复制。"; }
    if (isAccountContextCurrent(scope) && generation === state.nameserverGeneration) {
      state.nameserverNotice = notice;
      renderApp();
    }
  }
  return { openNameservers, closeNameservers, refreshNameservers, copyNameservers };
}
