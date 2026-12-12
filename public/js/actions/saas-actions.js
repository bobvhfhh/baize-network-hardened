import { createSaasHostname, createSaasTarget, deleteSaasHostname, fetchSaas, setSaasFallback } from "../api.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { state } from "../state.js";

export function createSaasActions({ renderApp }) {
  let sequence = 0;
  const active = () => state.mainSection === "saas" && state.view === "domains" && !state.selectingCloudflareAccount;
  function context() {
    const scope = captureAccountContext(), model = state.saas, generation = state.zoneViewGeneration, zoneId = model.zoneId;
    return { model, zoneId, current: () => active() && isAccountContextCurrent(scope) && model === state.saas && model.zoneId === zoneId && generation === state.zoneViewGeneration };
  }
  async function loadSaas() {
    if (!active() || state.saas.saving) return;
    const ctx = context();
    if (!ctx.zoneId) return;
    const seq = ++sequence, current = () => seq === sequence && ctx.current();
    ctx.model.loading = true; ctx.model.loaded = false; ctx.model.overview = null;
    renderApp();
    try {
      const overview = await fetchSaas(ctx.zoneId);
      if (!current()) return;
      ctx.model.overview = overview; ctx.model.loaded = true;
      if (ctx.model.fallbackDraft === null) ctx.model.fallbackDraft = overview.fallback.origin;
    } catch (error) { if (current()) ctx.model.notice = error.message; }
    finally { if (current()) { ctx.model.loading = false; renderApp(); } }
  }
  async function ensureSaasLoaded() {
    if (!active() || state.saas.loaded || state.saas.loading) return;
    if (!state.saas.zoneId || !state.zones.some((zone) => zone.id === state.saas.zoneId)) state.saas.zoneId = state.zones[0]?.id || "";
    await loadSaas();
  }
  async function changeSaasZone(event) {
    if (!active() || state.saas.saving) return;
    Object.assign(state.saas, { zoneId: event.target.value, overview: null, loaded: false, loading: false, notice: "", fallbackDraft: null, cnameDraft: "", hostnameDraft: "", deleteId: "" });
    await loadSaas();
  }
  const canWrite = () => active() && state.saas.loaded && !state.saas.loading && !state.saas.saving;
  async function write(operation, success, apply = () => {}) {
    if (!canWrite()) return;
    const ctx = context();
    ctx.model.saving = true; ctx.model.notice = ""; renderApp();
    try {
      await operation(ctx.zoneId);
      if (!ctx.current()) return;
      apply(); ctx.model.notice = success; ctx.model.saving = false;
      await loadSaas();
    } catch (error) { if (ctx.current()) ctx.model.notice = error.message; }
    finally { if (ctx.current()) { ctx.model.saving = false; renderApp(); } }
  }
  function draftSaasForm(event) {
    const { name, value } = event.target;
    const keys = { origin: "fallbackDraft", cname: "cnameDraft", hostname: "hostnameDraft", method: "methodDraft" };
    if (keys[name] && active() && !state.saas.saving) state.saas[keys[name]] = value;
  }
  async function submitSaasFallback(event) {
    event.preventDefault(); if (!canWrite()) return;
    const origin = String(new FormData(document.querySelector("#saas-fallback-form")).get("origin") || "").trim();
    state.saas.fallbackDraft = origin;
    await write((id) => setSaasFallback(id, { origin }), "回退源已提交，请查看 Cloudflare 状态。");
  }
  async function submitSaasTarget(event) {
    event.preventDefault(); if (!canWrite()) return;
    const hostname = String(new FormData(document.querySelector("#saas-target-form")).get("cname") || "").trim();
    state.saas.cnameDraft = hostname;
    await write((id) => createSaasTarget(id, { hostname }), "CNAME 入口已创建。", () => { state.saas.cnameDraft = ""; });
  }
  async function submitSaasHostname(event) {
    event.preventDefault(); if (!canWrite()) return;
    const form = new FormData(document.querySelector("#saas-hostname-form"));
    const hostname = String(form.get("hostname") || "").trim(), method = String(form.get("method") || "http");
    Object.assign(state.saas, { hostnameDraft: hostname, methodDraft: method });
    await write((id) => createSaasHostname(id, { hostname, method }), "自定义主机名已创建，请完成下方验证并刷新状态。", () => { state.saas.hostnameDraft = ""; });
  }
  function requestDeleteSaasHostname(id) {
    if (!canWrite() || !state.saas.overview.hostnames.some((host) => host.id === id)) return;
    state.saas.deleteId = id; renderApp();
  }
  function cancelDeleteSaasHostname() { if (!state.saas.saving) { state.saas.deleteId = ""; renderApp(); } }
  async function confirmDeleteSaasHostname() {
    const id = state.saas.deleteId;
    if (!id || !canWrite()) return;
    await write((zoneId) => deleteSaasHostname(zoneId, id), "自定义主机名已删除。", () => { state.saas.deleteId = ""; });
  }
  async function copySaasTarget(value) {
    const ctx = context();
    let notice;
    try { await navigator.clipboard.writeText(value); notice = "已复制 CNAME 接入目标。"; }
    catch { notice = "复制失败，请手动选择并复制目标。"; }
    if (ctx.current()) { ctx.model.notice = notice; renderApp(); }
  }
  return { loadSaas, ensureSaasLoaded, changeSaasZone, draftSaasForm, submitSaasFallback, submitSaasTarget, submitSaasHostname, requestDeleteSaasHostname, cancelDeleteSaasHostname, confirmDeleteSaasHostname, copySaasTarget };
}
