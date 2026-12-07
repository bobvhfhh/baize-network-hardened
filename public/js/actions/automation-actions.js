import {
  applyAutomationPreset,
  fetchAutomationState,
  saveAutomationDnsProxy,
  saveAutomationFirewallRule,
  saveAutomationPageRule,
  saveAutomationSettings,
  saveAutomationTieredCaching,
} from "../api.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { state } from "../state.js";

function firstZoneId() {
  return state.zones[0]?.id || "";
}

function activeAutomationZoneId() {
  return state.automationZoneId || firstZoneId();
}

function readSettingValue(key) {
  return state.automationState?.settings?.[key]?.value;
}

export function createAutomationActions({ renderApp }) {
  let loadSequence = 0;
  let zoneGeneration = 0;
  let loadedScope = null;
  let pendingWrite = null;
  let previousSecurityLevel = null;

  function captureScope() {
    return {
      ...captureAccountContext(),
      zoneId: activeAutomationZoneId(),
      zoneGeneration,
      viewGeneration: state.zoneViewGeneration,
    };
  }

  function isCurrent(scope) {
    return isAccountContextCurrent(scope) && scope.zoneId === activeAutomationZoneId() &&
      scope.zoneGeneration === zoneGeneration && scope.viewGeneration === state.zoneViewGeneration &&
      state.mainSection === "automation" && state.view === "domains";
  }

  function applyAutomationPayload(payload) {
    const securityLevel = payload?.settings?.securityLevel?.value;
    if (securityLevel && securityLevel !== "under_attack") {
      previousSecurityLevel = { scope: captureScope(), value: securityLevel };
    }
    if (securityLevel === "under_attack" && previousSecurityLevel && isCurrent(previousSecurityLevel.scope)) {
      payload = { ...payload, lastSecurityLevel: previousSecurityLevel.value };
    }
    state.automationState = payload || null;
  }

  function currentWrite() {
    return pendingWrite && isCurrent(pendingWrite.scope) ? pendingWrite : null;
  }

  function beginWrite(key, applying = false) {
    const scope = captureScope();

    if (!scope.zoneId || !isCurrent(scope) || state.automationLoading || currentWrite() ||
      !loadedScope || !isCurrent(loadedScope) || !state.automationState ||
      state.automationState.settings?.[key]?.editable === false) {
      return null;
    }

    const owner = { scope };
    pendingWrite = owner;
    loadSequence += 1;
    state.automationPendingKey = key;
    state.automationApplying = applying;
    state.automationNotice = "";
    renderApp();
    return owner;
  }

  function ownsWrite(owner) {
    return pendingWrite === owner && isCurrent(owner.scope);
  }

  function finishWrite(owner) {
    if (ownsWrite(owner)) {
      pendingWrite = null;
      state.automationPendingKey = "";
      state.automationApplying = false;
      renderApp();
    }
  }

  async function ensureAutomationLoaded() {
    if (state.mainSection !== "automation" || state.view !== "domains") {
      return;
    }

    const zoneId = activeAutomationZoneId();

    if (!zoneId) {
      loadedScope = null;
      loadSequence += 1;
      state.automationState = null;
      state.automationLoading = false;
      state.automationNotice = state.loadingZones ? "" : "当前账号暂无可优化的域名";
      renderApp();
      return;
    }

    if (state.automationZoneId !== zoneId || !state.automationState || !loadedScope || !isCurrent(loadedScope)) {
      state.automationZoneId = zoneId;
      await loadAutomationState();
    }
  }

  async function loadAutomationState() {
    const zoneId = activeAutomationZoneId();

    if (!zoneId || currentWrite()) {
      return;
    }

    state.automationZoneId = zoneId;
    const scope = captureScope();

    if (!isCurrent(scope)) {
      return;
    }

    const sequence = ++loadSequence;
    const ownsLoad = () => sequence === loadSequence && isCurrent(scope);
    loadedScope = null;
    state.automationState = null;
    state.automationLoading = true;
    state.automationNotice = "";
    renderApp();

    try {
      const payload = await fetchAutomationState(zoneId);

      if (ownsLoad()) {
        applyAutomationPayload(payload);
        loadedScope = scope;
      }
    } catch (error) {
      if (ownsLoad()) {
        state.automationNotice = error.message;
      }
    } finally {
      if (ownsLoad()) {
        state.automationLoading = false;
        renderApp();
      }
    }
  }

  async function changeAutomationZone(event) {
    const zoneId = String(event.target.value || "");

    if (!zoneId || zoneId === state.automationZoneId) {
      return;
    }

    zoneGeneration += 1;
    loadSequence += 1;
    pendingWrite = null;
    loadedScope = null;
    state.automationZoneId = zoneId;
    state.automationState = null;
    state.automationPendingKey = "";
    state.automationApplying = false;
    await loadAutomationState();
  }

  function changeAutomationPreset(event) {
    state.automationPreset = String(event.target.value || "");
    renderApp();
  }

  async function applyAutomationPresetAction() {
    const preset = state.automationPreset;

    if (!preset) {
      state.automationNotice = "请选择优化方向";
      renderApp();
      return;
    }

    const owner = beginWrite("", true);

    if (!owner) {
      return;
    }

    try {
      const payload = await applyAutomationPreset(owner.scope.zoneId, preset);

      if (!ownsWrite(owner)) {
        return;
      }

      applyAutomationPayload(payload);
      state.automationNotice =
        preset === "security"
          ? "安全优化配置已应用"
          : "速度优化配置已应用";
    } catch (error) {
      if (ownsWrite(owner)) {
        state.automationNotice = error.message;
      }
    } finally {
      finishWrite(owner);
    }
  }

  async function saveSetting(updateKey, request) {
    const owner = beginWrite(updateKey);

    if (!owner) {
      return;
    }

    try {
      const payload = await request(owner.scope.zoneId);

      if (!ownsWrite(owner)) {
        return;
      }

      applyAutomationPayload(payload);
      state.automationNotice = "设置已保存";
    } catch (error) {
      if (ownsWrite(owner)) {
        state.automationNotice = error.message;
      }
    } finally {
      finishWrite(owner);
    }
  }

  async function updateAutomationSetting(event) {
    const input = event.currentTarget;
    const key = input.dataset.automationSetting;

    if (!key) {
      return;
    }

    const value = input.type === "checkbox" ? input.checked : input.value;
    await saveSetting(key, (zoneId) => saveAutomationSettings(zoneId, { [key]: value }));
  }

  async function toggleAutomationMinify(event) {
    const input = event.currentTarget;
    const part = input.dataset.automationMinify;
    const current = readSettingValue("minify") || { html: true, css: true, js: true };

    if (!["html", "css", "js"].includes(part)) {
      return;
    }

    const next = {
      html: Boolean(current.html),
      css: Boolean(current.css),
      js: Boolean(current.js),
      [part]: !Boolean(current[part]),
    };

    await saveSetting("minify", (zoneId) => saveAutomationSettings(zoneId, { minify: next }));
  }

  async function toggleAutomationDnsProxy(event) {
    const enabled = event.currentTarget.checked;
    await saveSetting("proxy_dns_records", (zoneId) =>
      saveAutomationDnsProxy(zoneId, enabled)
    );
  }

  async function toggleAutomationFirewall(event) {
    const input = event.currentTarget;
    const key = input.dataset.automationFirewall;

    if (!key) {
      return;
    }

    await saveSetting(key, (zoneId) =>
      saveAutomationFirewallRule(zoneId, key, input.checked)
    );
  }

  async function toggleAutomationPageRule(event) {
    const input = event.currentTarget;
    const key = input.dataset.automationPageRule;

    if (!key) {
      return;
    }

    await saveSetting(key, (zoneId) => saveAutomationPageRule(zoneId, key, input.checked));
  }

  async function toggleAutomationTieredCaching(event) {
    const input = event.currentTarget;
    await saveSetting("tiered_caching", (zoneId) =>
      saveAutomationTieredCaching(zoneId, input.checked)
    );
  }

  async function toggleUnderAttackMode(event) {
    const checked = event.currentTarget.checked;
    const lastSecurityLevel =
      state.automationState?.lastSecurityLevel ||
      (readSettingValue("securityLevel") === "under_attack"
        ? "high"
        : readSettingValue("securityLevel")) ||
      "high";
    const nextValue = checked ? "under_attack" : lastSecurityLevel;

    await saveSetting("securityLevel", async (zoneId) => {
      const payload = await saveAutomationSettings(zoneId, { securityLevel: nextValue });

      if (nextValue !== "under_attack") {
        payload.lastSecurityLevel = nextValue;
      }

      return payload;
    });
  }

  function rememberCurrentSecurityLevel() {
    const value = readSettingValue("securityLevel");

    if (value && value !== "under_attack") {
      state.automationState = {
        ...state.automationState,
        lastSecurityLevel: value,
      };
    }
  }

  async function updateAutomationSecurityLevel(event) {
    rememberCurrentSecurityLevel();
    await updateAutomationSetting(event);
  }

  function resetAutomationNotice() {
    state.automationNotice = "";
    renderApp();
  }

  return {
    applyAutomationPreset: applyAutomationPresetAction,
    changeAutomationPreset,
    changeAutomationZone,
    ensureAutomationLoaded,
    loadAutomationState,
    resetAutomationNotice,
    toggleAutomationDnsProxy,
    toggleAutomationFirewall,
    toggleAutomationMinify,
    toggleAutomationPageRule,
    toggleAutomationTieredCaching,
    toggleUnderAttackMode,
    updateAutomationSecurityLevel,
    updateAutomationSetting,
  };
}
