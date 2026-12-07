import {
  createFirewallRule,
  createPageRule,
  createOriginCertificate,
  createRulesetRule,
  fetchCacheSettings,
  fetchCertificates,
  fetchFirewallRules,
  fetchPageRules,
  fetchSslSettings,
  purgeCache,
  removeCustomCertificate,
  removeFirewallRule,
  removeOriginCertificate,
  removePageRule,
  removeRulesetRule,
  saveSslSettings,
  saveCacheSettings,
  updateFirewallRule,
  updatePageRule,
  uploadCustomCertificate,
} from "../api.js";
import { defaultFirewallForm, defaultPageRuleForm } from "../constants.js";
import { findFirewallExample } from "../firewall-examples.js";
import { resetFirewallForm, resetPageRuleForm, state } from "../state.js";
import { captureZoneContext, isZoneContextCurrent } from "../request-context.js";

function readFirewallForm() {
  const form = document.querySelector("#firewall-rule-form");

  if (!form) {
    return { ...state.firewallForm };
  }

  const formData = new FormData(form);

  return {
    type: String(formData.get("type") || defaultFirewallForm.type),
    action: String(formData.get("action") || defaultFirewallForm.action),
    target: String(formData.get("target") || "").trim(),
    description: String(formData.get("description") || "").trim(),
  };
}

function readRulesetForm() {
  const form = document.querySelector("#ruleset-rule-form");

  if (!form) {
    return {};
  }

  const formData = new FormData(form);
  const phase = String(formData.get("phase") || "http_request_firewall_custom");

  return {
    phase,
    action: String(formData.get("action") || "block"),
    expression: String(formData.get("expression") || "").trim(),
    description: String(formData.get("description") || "").trim(),
    requestsPerPeriod: Number(formData.get("requestsPerPeriod") || 60),
    period: Number(formData.get("period") || 60),
    mitigationTimeout: Number(formData.get("mitigationTimeout") || 600),
  };
}

function readCertificateUploadForm() {
  const form = document.querySelector("#certificate-upload-form");

  if (!form) {
    return {};
  }

  const formData = new FormData(form);

  return {
    certificate: String(formData.get("certificate") || "").trim(),
    privateKey: String(formData.get("privateKey") || "").trim(),
    certificateChain: String(formData.get("certificateChain") || "").trim(),
    priority: String(formData.get("priority") || "").trim(),
    bundleMethod: String(formData.get("bundleMethod") || "ubiquitous"),
  };
}

function readOriginCertificateForm() {
  const form = document.querySelector("#origin-certificate-form");

  if (!form) {
    return {};
  }

  const formData = new FormData(form);

  return {
    hostnames: String(formData.get("hostnames") || "").trim(),
    requestedValidity: Number(formData.get("requestedValidity") || 5475),
    requestType: String(formData.get("requestType") || "origin-rsa"),
    csr: String(formData.get("csr") || "").trim(),
  };
}

function readPageRuleForm() {
  const form = document.querySelector("#page-rule-form");

  if (!form) {
    return { ...state.pageRuleForm };
  }

  const formData = new FormData(form);

  return {
    urlPattern: String(formData.get("urlPattern") || "").trim(),
    cacheLevel: String(formData.get("cacheLevel") || ""),
    browserCacheTtl: String(formData.get("browserCacheTtl") || ""),
    securityLevel: String(formData.get("securityLevel") || ""),
    ssl: String(formData.get("ssl") || ""),
    alwaysUseHttps: String(formData.get("alwaysUseHttps") || ""),
    forwardingType: String(formData.get("forwardingType") || ""),
    forwardingUrl: String(formData.get("forwardingUrl") || "").trim(),
    status: String(formData.get("status") || defaultPageRuleForm.status),
  };
}

function applyCachePayload(payload) {
  state.cacheSettings = payload.settings || null;
  state.cacheWarnings = Array.isArray(payload.warnings) ? payload.warnings : [];
}

function applySslPayload(payload) {
  state.sslSettings = payload?.settings || null;
  state.sslWarnings = Array.isArray(payload?.warnings) ? payload.warnings : [];
}

function readFirewallRuleForm(rule) {
  const expression = String(rule.expression || "").trim();
  const ipMatch = expression.match(/^ip\.src eq ([^\s]+)$/);
  const countryMatch = expression.match(/^ip\.geoip\.country eq "([A-Za-z]{2})"$/);
  const asnMatch = expression.match(/^ip\.geoip\.asnum eq (\d+)$/);

  if (ipMatch) {
    return {
      type: "ip",
      action: rule.action || defaultFirewallForm.action,
      target: ipMatch[1],
      description: rule.description || "",
    };
  }

  if (countryMatch) {
    return {
      type: "country",
      action: rule.action || defaultFirewallForm.action,
      target: countryMatch[1].toUpperCase(),
      description: rule.description || "",
    };
  }

  if (asnMatch) {
    return {
      type: "asn",
      action: rule.action || defaultFirewallForm.action,
      target: asnMatch[1],
      description: rule.description || "",
    };
  }

  return {
    type: "custom",
    action: rule.action || defaultFirewallForm.action,
    target: expression,
    description: rule.description || "",
  };
}

function buildFirewallUpdatePayload(rule, overrides = {}) {
  return {
    type: "custom",
    action: rule.action || defaultFirewallForm.action,
    target: rule.expression || "",
    description: rule.description || "",
    filterId: rule.filterId || "",
    paused: Boolean(rule.paused),
    ...overrides,
  };
}

function readPageRulePayload(rule, overrides = {}) {
  return {
    urlPattern: rule.urlPattern || "",
    cacheLevel: rule.cacheLevel || "",
    browserCacheTtl: rule.browserCacheTtl || "",
    securityLevel: rule.securityLevel || "",
    ssl: rule.ssl || "",
    alwaysUseHttps: rule.alwaysUseHttps || "",
    forwardingType: rule.forwardingType || "",
    forwardingUrl: rule.forwardingUrl || "",
    status: rule.status || "active",
    ...overrides,
  };
}

function applyCertificatePayload(payload) {
  state.customCertificates = Array.isArray(payload.certificates)
    ? payload.certificates
    : [];
  state.originCertificates = Array.isArray(payload.originCertificates)
    ? payload.originCertificates
    : [];
  state.universalSsl = payload.universalSsl || null;
  state.certificateWarnings = Array.isArray(payload.warnings) ? payload.warnings : [];
}

function applyFirewallPayload(payload) {
  state.firewallRules = Array.isArray(payload?.rules) ? payload.rules : [];
  state.firewallRulesets = payload?.rulesets || null;
  state.firewallLegacyAvailable = payload?.legacyAvailable !== false;
  state.firewallWarnings = Array.isArray(payload?.warnings) ? payload.warnings : [];
}

export function createZoneSettingsActions({ renderApp }) {
  const reads = new Map();
  const writes = new Map();
  const loaded = new Map();
  const sections = {
    cache: { loading: "loadingCacheSettings", error: "cacheError", clear: () => applyCachePayload({}) },
    ssl: { loading: "loadingSslSettings", error: "sslError", clear: () => applySslPayload(null) },
    firewall: { loading: "loadingFirewallRules", error: "firewallError", clear() { applyFirewallPayload(null); resetFirewallForm(); } },
    rules: { loading: "loadingPageRules", error: "pageRulesError", clear() { state.pageRules = []; resetPageRuleForm(); } },
    certificates: { loading: "loadingCertificates", error: "certificateError", clear: () => applyCertificatePayload({}) },
  };

  function readable(section) {
    return isZoneContextCurrent(loaded.get(section)) &&
      !state[sections[section].loading] &&
      !isZoneContextCurrent(writes.get(section)?.context);
  }

  async function loadResource(section, request, apply, { writeOwner } = {}) {
    const context = captureZoneContext();
    const writing = writes.get(section);
    if (!context.zoneId || !isZoneContextCurrent(context) ||
      (isZoneContextCurrent(writing?.context) && writing !== writeOwner)) return;

    const owner = { context };
    reads.set(section, owner);
    loaded.delete(section);
    const config = sections[section];
    config.clear();
    state[config.loading] = true;
    state[config.error] = "";
    renderApp();
    const current = () => reads.get(section) === owner && isZoneContextCurrent(context);
    try {
      const payload = await request(context.zoneId);
      if (!current()) return;
      apply(payload);
      loaded.set(section, context);
    } catch (error) {
      if (current()) state[config.error] = error.message;
    } finally {
      if (current()) {
        state[config.loading] = false;
        renderApp();
      }
      if (reads.get(section) === owner) reads.delete(section);
    }
  }

  async function mutate(section, flag, operation, { value = true, message, refresh, apply } = {}) {
    if (!readable(section)) return;
    const context = captureZoneContext();
    const owner = { context };
    writes.set(section, owner);
    state[flag] = value;
    state.notice = "";
    renderApp();
    const current = () => writes.get(section) === owner && isZoneContextCurrent(context);
    try {
      const result = await operation(context.zoneId);
      if (!current()) return;
      apply?.(result);
      if (refresh) await refresh({ writeOwner: owner });
      if (!current()) return;
      state.notice = typeof message === "function" ? message(result) : message || "";
    } catch (error) {
      if (current()) state.notice = error.message;
    } finally {
      if (current()) {
        state[flag] = typeof value === "string" ? "" : false;
        renderApp();
      }
      if (writes.get(section) === owner) writes.delete(section);
    }
  }

  async function loadCacheSettings(options) {
    await loadResource("cache", fetchCacheSettings, applyCachePayload, options);
  }

  async function loadFirewallRules(options) {
    await loadResource("firewall", fetchFirewallRules, applyFirewallPayload, options);
  }

  async function loadPageRules(options) {
    await loadResource("rules", fetchPageRules, (rules) => { state.pageRules = rules; }, options);
  }

  async function loadCertificates(options) {
    await loadResource("certificates", fetchCertificates, applyCertificatePayload, options);
  }

  async function loadSslSettings(options) {
    await loadResource("ssl", fetchSslSettings, applySslPayload, options);
  }

  async function refreshZoneSettings() {
    if (state.zoneSection === "cache") {
      await loadCacheSettings();
      return;
    }

    if (state.zoneSection === "ssl") {
      await loadSslSettings();
      return;
    }

    if (state.zoneSection === "firewall") {
      await loadFirewallRules();
      return;
    }

    if (state.zoneSection === "rules") {
      await loadPageRules();
      return;
    }

    if (state.zoneSection === "certificates") {
      await loadCertificates();
    }
  }

  async function updateCacheSetting(key, value) {
    if (!Object.hasOwn(state.cacheSettings || {}, key) || state.cacheSettings[key]?.editable === false) return;
    await mutate("cache", "savingCacheSettings", (zoneId) => saveCacheSettings(zoneId, { [key]: value }), {
      apply: applyCachePayload, message: "缓存设置已保存",
    });
  }

  async function updateSslSetting(key, value) {
    if (!Object.hasOwn(state.sslSettings || {}, key) || state.sslSettings[key]?.editable === false) return;
    await mutate("ssl", "savingSslSettings", (zoneId) => saveSslSettings(zoneId, { [key]: value }), {
      apply: applySslPayload, message: "SSL/TLS 设置已保存",
    });
  }

  async function saveCacheLevel(button) {
    await updateCacheSetting("cacheLevel", button.dataset.cacheLevel);
  }

  async function saveBrowserCacheTtl(event) {
    await updateCacheSetting("browserCacheTtl", Number(event.target.value));
  }

  async function toggleCacheSetting(input) {
    await updateCacheSetting(input.dataset.cacheToggle, input.checked);
  }

  async function purgeAllCache() {
    if (!readable("cache") || !window.confirm("确定清除当前域名的所有 Cloudflare 缓存吗？")) return;
    await mutate("cache", "purgingCache", (zoneId) => purgeCache(zoneId, { mode: "everything" }), {
      message: "已提交清除所有缓存请求",
    });
  }

  async function purgeCacheByUrl(event) {
    event.preventDefault();
    const input = document.querySelector("#cache-purge-url");
    const url = input?.value.trim() || "";
    await mutate("cache", "purgingCache", (zoneId) => purgeCache(zoneId, { mode: "url", url }), {
      apply() { if (input) input.value = ""; }, message: "已提交 URL 清除请求",
    });
  }

  function syncFirewallRuleType(event) {
    state.firewallForm = {
      ...readFirewallForm(),
      type: event.target.value,
      target: "",
    };
    state.notice = "";
    renderApp();
  }

  function toggleFirewallExamples() {
    state.firewallForm = readFirewallForm();
    state.showFirewallExamples = !state.showFirewallExamples;
    renderApp();
  }

  function useFirewallExample(exampleId) {
    const example = findFirewallExample(exampleId);

    if (!example) {
      return;
    }

    state.firewallForm = {
      ...readFirewallForm(),
      type: "custom",
      action: example.action,
      target: example.expression,
      description: example.description,
    };
    state.showFirewallExamples = true;
    state.notice = "";
    renderApp();
  }

  function editFirewallRule(ruleId) {
    if (!readable("firewall")) return;
    const rule = state.firewallRules.find((item) => item.id === ruleId);

    if (!rule) {
      return;
    }

    state.firewallForm = readFirewallRuleForm(rule);
    state.editingFirewallRuleId = ruleId;
    state.showFirewallExamples = state.firewallForm.type === "custom";
    state.notice = "";
    renderApp();
    document.querySelector("#firewall-rule-form")?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  function resetFirewallRuleForm() {
    resetFirewallForm();
    state.notice = "";
    renderApp();
  }

  async function saveFirewallRule(event) {
    event.preventDefault();
    if (!readable("firewall") || !state.firewallLegacyAvailable) return;
    const form = readFirewallForm();
    const editingId = state.editingFirewallRuleId;
    const editingRule = state.firewallRules.find((rule) => rule.id === editingId);
    if (editingId && !editingRule) return;
    state.firewallForm = form;
    await mutate("firewall", "savingFirewallRule", (zoneId) => editingRule
      ? updateFirewallRule(zoneId, editingRule.id, buildFirewallUpdatePayload(editingRule, {
        ...form, filterId: editingRule.filterId || "", paused: Boolean(editingRule.paused),
      }))
      : createFirewallRule(zoneId, form), {
      apply: resetFirewallForm, refresh: loadFirewallRules,
      message: editingRule ? "防火墙规则已更新" : "防火墙规则已创建",
    });
  }

  async function saveRulesetRule(event) {
    event.preventDefault();
    const form = readRulesetForm();
    await mutate("firewall", "savingRulesetRule", (zoneId) => createRulesetRule(zoneId, form), {
      refresh: loadFirewallRules, message: "新版防火墙规则已创建",
    });
  }

  async function deleteRulesetRule(ruleId, rulesetId) {
    if (!readable("firewall") || !ruleId || !rulesetId ||
      !window.confirm("确定删除这条新版防火墙规则吗？")) return;
    await mutate("firewall", "deletingFirewallRuleId", (zoneId) => removeRulesetRule(zoneId, rulesetId, ruleId), {
      value: ruleId, refresh: loadFirewallRules, message: "新版防火墙规则已删除",
    });
  }

  async function deleteFirewallRule(ruleId) {
    const rule = state.firewallRules.find((item) => item.id === ruleId);
    if (!readable("firewall") || !rule ||
      !window.confirm(`确定删除防火墙规则 ${rule.description || rule.id} 吗？`)) return;
    await mutate("firewall", "deletingFirewallRuleId", (zoneId) => removeFirewallRule(zoneId, ruleId), {
      value: ruleId, refresh: loadFirewallRules, message: "防火墙规则已删除",
    });
  }

  async function toggleFirewallRule(ruleId) {
    const rule = state.firewallRules.find((item) => item.id === ruleId);
    if (!readable("firewall") || !rule) return;
    const nextPaused = !rule.paused;
    await mutate("firewall", "updatingFirewallRuleId", (zoneId) => updateFirewallRule(
      zoneId, ruleId, buildFirewallUpdatePayload(rule, { paused: nextPaused })
    ), {
      value: ruleId, refresh: loadFirewallRules,
      message: nextPaused ? "防火墙规则已暂停" : "防火墙规则已启用",
    });
  }

  function syncPageRuleExclusiveFields(event) {
    const form = {
      ...readPageRuleForm(),
      [event.target.name]: event.target.value,
    };

    if (form.forwardingType) {
      state.pageRuleForm = {
        ...form,
        cacheLevel: "",
        browserCacheTtl: "",
        securityLevel: "",
        ssl: "",
        alwaysUseHttps: "",
      };
    } else if (form.alwaysUseHttps === "on") {
      state.pageRuleForm = {
        ...form,
        cacheLevel: "",
        browserCacheTtl: "",
        securityLevel: "",
        ssl: "",
        forwardingType: "",
        forwardingUrl: "",
      };
    } else {
      state.pageRuleForm = form;
    }

    state.notice = "";
    renderApp();
  }

  function editPageRule(ruleId) {
    if (!readable("rules")) return;
    const rule = state.pageRules.find((item) => item.id === ruleId);

    if (!rule) {
      return;
    }

    state.pageRuleForm = readPageRulePayload(rule);
    state.editingPageRuleId = ruleId;
    state.notice = "编辑模式：表单已填充数据";
    renderApp();
    document.querySelector("#page-rule-form")?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  function resetPageRuleFormAction() {
    resetPageRuleForm();
    state.notice = "";
    renderApp();
  }

  async function savePageRule(event) {
    event.preventDefault();
    if (!readable("rules")) return;
    const form = readPageRuleForm();
    const editingId = state.editingPageRuleId;
    const original = state.pageRules.find((rule) => rule.id === editingId);
    if (editingId && !original) return;
    const originalForm = original ? readPageRulePayload(original) : null;
    const changes = originalForm
      ? Object.fromEntries(Object.entries(form).filter(([key, value]) => value !== originalForm[key]))
      : form;
    if (editingId && Object.keys(changes).length === 0) {
      state.notice = "页面规则没有变更";
      renderApp();
      return;
    }
    state.pageRuleForm = form;
    await mutate("rules", "savingPageRule", (zoneId) => editingId
      ? updatePageRule(zoneId, editingId, changes) : createPageRule(zoneId, form), {
      apply: resetPageRuleForm, refresh: loadPageRules,
      message: editingId ? "页面规则已更新" : "页面规则已创建",
    });
  }

  async function togglePageRule(ruleId) {
    const rule = state.pageRules.find((item) => item.id === ruleId);
    if (!readable("rules") || !rule) return;
    const nextStatus = rule.status === "active" ? "disabled" : "active";
    await mutate("rules", "updatingPageRuleId", (zoneId) => updatePageRule(zoneId, ruleId, { status: nextStatus }), {
      value: ruleId, refresh: loadPageRules,
      message: nextStatus === "active" ? "页面规则已启用" : "页面规则已禁用",
    });
  }

  async function deletePageRule(ruleId) {
    const rule = state.pageRules.find((item) => item.id === ruleId);
    if (!readable("rules") || !rule ||
      !window.confirm(`确定删除这条页面规则吗？\n${rule.urlPattern || rule.id}`)) return;
    await mutate("rules", "deletingPageRuleId", (zoneId) => removePageRule(zoneId, ruleId), {
      value: ruleId, refresh: loadPageRules, message: "页面规则已删除",
    });
  }

  async function deleteCustomCertificate(certificateId) {
    const certificate = state.customCertificates.find((item) => item.id === certificateId);
    if (!readable("certificates") || !certificate ||
      !window.confirm(`确定要删除此证书吗？\n${certificate.hosts?.join(", ") || certificate.id}`)) return;
    await mutate("certificates", "deletingCertificateId", (zoneId) => removeCustomCertificate(zoneId, certificateId), {
      value: certificateId, refresh: loadCertificates, message: "证书已删除",
    });
  }

  async function submitCustomCertificate(event) {
    event.preventDefault();
    const form = readCertificateUploadForm();
    await mutate("certificates", "savingCertificate", (zoneId) => uploadCustomCertificate(zoneId, form), {
      refresh: loadCertificates, message: "自定义证书已上传",
    });
  }

  async function submitOriginCertificate(event) {
    event.preventDefault();
    const form = readOriginCertificateForm();
    await mutate("certificates", "savingCertificate", (zoneId) => createOriginCertificate(zoneId, form), {
      apply(certificate) { state.originCertificateCreated = certificate; },
      refresh: loadCertificates,
      message: (certificate) => certificate.certificate
        ? "Origin CA 证书已创建，请立即复制证书内容并妥善保存" : "Origin CA 证书已创建",
    });
  }

  async function deleteOriginCertificate(certificateId) {
    if (!readable("certificates") || !certificateId ||
      !state.originCertificates.some((certificate) => certificate.id === certificateId) ||
      !window.confirm("确定删除这个 Origin CA 证书吗？")) return;
    await mutate("certificates", "deletingCertificateId", (zoneId) => removeOriginCertificate(zoneId, certificateId), {
      value: certificateId, refresh: loadCertificates, message: "Origin CA 证书已删除",
    });
  }

  return {
    deleteCustomCertificate,
    deleteFirewallRule,
    deleteOriginCertificate,
    deletePageRule,
    deleteRulesetRule,
    editFirewallRule,
    editPageRule,
    loadCertificates,
    loadCacheSettings,
    loadFirewallRules,
    loadPageRules,
    loadSslSettings,
    purgeAllCache,
    purgeCacheByUrl,
    refreshZoneSettings,
    saveBrowserCacheTtl,
    saveCacheLevel,
    saveFirewallRule,
    savePageRule,
    saveRulesetRule,
    submitCustomCertificate,
    submitOriginCertificate,
    resetPageRuleForm: resetPageRuleFormAction,
    resetFirewallRuleForm,
    syncPageRuleExclusiveFields,
    syncFirewallRuleType,
    toggleCacheSetting,
    updateSslSetting,
    toggleFirewallExamples,
    toggleFirewallRule,
    togglePageRule,
    useFirewallExample,
  };
}
