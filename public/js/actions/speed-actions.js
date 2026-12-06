import {
  deploySpeedAcceleration,
  fetchSpeedAcceleratedDomains,
  removeSpeedAcceleratedDomain,
} from "../api.js";
import { defaultSpeedForm } from "../constants.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { state } from "../state.js";

const progressStages = [
  { delay: 160, value: 18 },
  { delay: 420, value: 36 },
  { delay: 720, value: 58 },
  { delay: 980, value: 78 },
];

function readSpeedForm() {
  const form = document.querySelector("#speed-form");

  if (!form) {
    return { ...defaultSpeedForm };
  }

  const formData = new FormData(form);
  const optimizedDomain = String(formData.get("optimizedDomain") || "")
    .trim()
    .toLowerCase();

  return {
    accessDomain: String(formData.get("accessDomain") || "").trim().toLowerCase(),
    targetDomain: String(formData.get("targetDomain") || "").trim().toLowerCase(),
    fallbackOrigin: String(formData.get("fallbackOrigin") || "").trim().toLowerCase(),
    cacheTtl: String(formData.get("cacheTtl") || defaultSpeedForm.cacheTtl).trim(),
    optimizedDomain,
  };
}

function cacheTtlLabel(cacheTtl) {
  return cacheTtl === "0" ? "不开启缓存" : `${cacheTtl} 秒`;
}

function workerNameFromDomain(domain) {
  return domain.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "speed-worker";
}

function validateSpeedForm(form) {
  if (!form.targetDomain) {
    return "请输入源站域名";
  }

  if (!form.accessDomain) {
    return "请输入访问域名";
  }

  if (!/^\d+$/.test(form.cacheTtl) || Number(form.cacheTtl) < 0) {
    return "缓存时间必须是非负整数";
  }

  if (!form.optimizedDomain) {
    return "请输入自己信任的优选域名";
  }

  if (!form.fallbackOrigin) {
    return "请输入自有回退源域名";
  }

  return "";
}

function findZoneForAccessDomain(accessDomain) {
  const normalizedDomain = String(accessDomain || "").toLowerCase();

  return state.zones
    .filter(
      (zone) =>
        normalizedDomain === zone.name ||
        normalizedDomain.endsWith(`.${String(zone.name || "").toLowerCase()}`)
    )
    .sort((left, right) => right.name.length - left.name.length)[0];
}

function makeAcceleratedDomain(form, deployment) {
  return {
    id: `${form.accessDomain}-${Date.now()}`,
    accessDomain: form.accessDomain,
    accessRecord: deployment?.accessRecord || null,
    fallbackOrigin: deployment?.fallbackOrigin?.origin || "",
    targetDomain: form.targetDomain,
    optimizedDomain: form.optimizedDomain,
    cacheTtl: form.cacheTtl,
    cacheTtlLabel: cacheTtlLabel(form.cacheTtl),
    workerName: workerNameFromDomain(form.accessDomain),
    status: deployment?.customHostname?.status || "运行中",
    createdAt: new Date().toISOString(),
  };
}

function speedDomainIdentity(domain) {
  return String(domain?.id || domain?.accessDomain || domain?.domain || "");
}

function zoneForSpeedDomain(domain) {
  return findZoneForAccessDomain(domain.accessDomain || domain.domain || "");
}

function captureView() {
  return { ...captureAccountContext(), viewGeneration: state.zoneViewGeneration };
}

function isCurrentView(context) {
  return isAccountContextCurrent(context) && context.viewGeneration === state.zoneViewGeneration;
}

export function createSpeedActions({ renderApp }) {
  let activeDeployRun = 0;
  let activeDeployment = null;
  let deployTimers = [];
  let dialogGeneration = 0;
  let pendingDialogOperation = null;
  let noticeId = 0;
  let noticeTimer = null;
  const pendingDeploys = new Map();
  const pendingDeletes = new Set();

  function writeIdentity(context, zoneId, domain) {
    return JSON.stringify([context.csrfToken, context.credentialId, zoneId, domain]);
  }

  function clearDeployTimers() {
    deployTimers.forEach((timerId) => window.clearTimeout(timerId));
    deployTimers = [];
  }

  function cancelDeploy() {
    activeDeployRun += 1;
    activeDeployment = null;
    clearDeployTimers();
    state.speedDeploying = false;
    state.speedProgress = 0;
  }

  function clearNoticeTimer() {
    noticeId += 1;
    if (noticeTimer !== null) window.clearTimeout(noticeTimer);
    noticeTimer = null;
  }

  function isCurrentDialog(context) {
    return isCurrentView(context) && state.speedDomainsOpen &&
      context.dialogGeneration === dialogGeneration;
  }

  function isCurrentDialogOperation(context) {
    return context === pendingDialogOperation && isCurrentDialog(context);
  }

  function showSpeedNotice(message, context = captureView(), inDialog = false) {
    const isCurrent = () => inDialog ? isCurrentDialog(context) : isCurrentView(context);
    if (!isCurrent()) return;
    clearNoticeTimer();
    const currentNotice = noticeId;
    state.speedNotice = message;
    renderApp();

    noticeTimer = window.setTimeout(() => {
      if (currentNotice === noticeId && isCurrent() && state.speedNotice === message) {
        state.speedNotice = "";
        noticeTimer = null;
        renderApp();
      }
    }, 1800);
  }

  function submitSpeedConfig(event) {
    event.preventDefault();
    if (state.selectingCloudflareAccount ||
      (state.speedDeploying && activeDeployment && isCurrentView(activeDeployment))) return;
    const form = readSpeedForm();
    const error = validateSpeedForm(form);

    if (error) {
      showSpeedNotice(error);
      return;
    }

    state.speedForm = form;
    state.speedProgress = 0;
    state.speedNotice = "";
    state.speedStep = "deploy";
    renderApp();
  }

  function backToSpeedConfig() {
    cancelDeploy();
    clearNoticeTimer();
    state.speedStep = "domains";
    renderApp();
  }

  async function startSpeedDeploy() {
    if (state.selectingCloudflareAccount ||
      (state.speedDeploying && activeDeployment && isCurrentView(activeDeployment))) return;
    const form = { ...state.speedForm };
    const error = validateSpeedForm(form);

    if (error) {
      showSpeedNotice(error);
      state.speedStep = "domains";
      renderApp();
      return;
    }

    const selectedZone = findZoneForAccessDomain(form.accessDomain);

    if (!selectedZone) {
      showSpeedNotice("访问域名不在当前 Cloudflare 账号域名列表中");
      return;
    }

    const zone = { id: selectedZone.id, name: selectedZone.name };
    const fallbackOrigin = form.fallbackOrigin;
    if (
      fallbackOrigin !== zone.name &&
      !fallbackOrigin.endsWith(`.${String(zone.name || "").toLowerCase()}`)
    ) {
      showSpeedNotice(`自有回退源域名必须属于 ${zone.name}`);
      return;
    }

    if (fallbackOrigin === form.accessDomain) {
      showSpeedNotice("自有回退源域名必须与访问域名不同");
      return;
    }

    const account = captureView();
    const target = writeIdentity(account, zone.id, form.accessDomain);
    if (pendingDeploys.has(target) || pendingDeletes.has(target)) {
      showSpeedNotice("此域名的操作仍在进行中，请等待完成后再试", account);
      return;
    }

    cancelDeploy();
    clearNoticeTimer();
    const context = { ...account, run: ++activeDeployRun };
    const isCurrent = () => activeDeployment === context &&
      context.run === activeDeployRun && isCurrentView(context);
    activeDeployment = context;
    pendingDeploys.set(target, context);
    state.speedDeploying = true;
    state.speedProgress = 0;
    state.speedNotice = "";
    renderApp();

    progressStages.forEach((stage) => {
      const timerId = window.setTimeout(() => {
        if (!isCurrent() || !state.speedDeploying) {
          return;
        }

        state.speedProgress = stage.value;
        renderApp();
      }, stage.delay);
      deployTimers.push(timerId);
    });

    try {
      const deployment = await deploySpeedAcceleration(zone.id, {
        ...form,
        zoneName: zone.name,
      });

      if (!isCurrent()) {
        return;
      }

      const nextDomain = makeAcceleratedDomain(form, deployment);
      const existingIndex = state.speedAcceleratedDomains.findIndex(
        (domain) => domain.accessDomain === nextDomain.accessDomain
      );

      if (existingIndex >= 0) {
        state.speedAcceleratedDomains[existingIndex] = nextDomain;
      } else {
        state.speedAcceleratedDomains = [nextDomain, ...state.speedAcceleratedDomains];
      }

      state.speedDeploying = false;
      state.speedForm = form;
      state.speedProgress = 100;
      state.speedStep = "complete";
      renderApp();
    } catch (deployError) {
      if (!isCurrent()) {
        return;
      }

      clearDeployTimers();
      state.speedDeploying = false;
      state.speedProgress = 0;
      showSpeedNotice(deployError.message || "部署一键加速失败", context);
    } finally {
      pendingDeploys.delete(target);
      if (activeDeployment === context) {
        clearDeployTimers();
        activeDeployment = null;
      }
    }
  }

  function deployNextSpeedDomain() {
    cancelDeploy();
    clearNoticeTimer();
    state.speedStep = "domains";
    state.speedForm = { ...defaultSpeedForm };
    state.speedNotice = "";
    renderApp();
  }

  function openSpeedDomainsDialog() {
    dialogGeneration += 1;
    pendingDialogOperation = null;
    state.speedDomainDeleteId = "";
    state.speedAcceleratedDomains = [];
    state.speedDomainsLoading = false;
    state.speedDomainsOpen = true;
    return refreshSpeedDomainsDialog();
  }

  function closeSpeedDomainsDialog() {
    dialogGeneration += 1;
    pendingDialogOperation = null;
    clearNoticeTimer();
    state.speedDomainsOpen = false;
    state.speedDomainDeleteId = "";
    state.speedDomainsLoading = false;
    renderApp();
  }

  function beginDialogOperation(write = false) {
    const context = {
      ...captureView(), dialogGeneration, write,
      zones: state.zones.map((zone) => ({ id: zone.id, name: zone.name })),
    };
    pendingDialogOperation = context;
    clearNoticeTimer();
    state.speedDomainsLoading = true;
    state.speedNotice = "";
    return context;
  }

  function finishDialogOperation(context) {
    if (isCurrentDialogOperation(context)) {
      pendingDialogOperation = null;
      state.speedDomainsLoading = false;
      renderApp();
    }
  }

  async function readDomainInventory(context) {
    const results = await Promise.allSettled(
      context.zones.map((zone) => fetchSpeedAcceleratedDomains(zone.id).then((payload) =>
        (payload.domains || []).map((domain) => ({ ...domain, zoneId: zone.id, zoneName: zone.name }))
      ))
    );
    if (!isCurrentDialogOperation(context)) return;
    state.speedAcceleratedDomains = results.flatMap((result) =>
      result.status === "fulfilled" ? result.value : []
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw new Error(`加速域名列表读取失败：${failure.reason.message}`);
  }

  async function refreshSpeedDomainsDialog() {
    if (!state.speedDomainsOpen || state.selectingCloudflareAccount ||
      (pendingDialogOperation?.write && isCurrentDialogOperation(pendingDialogOperation))) return;
    const context = beginDialogOperation();
    state.speedAcceleratedDomains = [];
    state.speedDomainDeleteId = "";
    renderApp();

    try {
      await readDomainInventory(context);
    } catch (error) {
      if (isCurrentDialogOperation(context)) showSpeedNotice(error.message, context, true);
    } finally {
      finishDialogOperation(context);
    }
  }

  function requestDeleteSpeedDomain(domainId) {
    if (!state.speedDomainsOpen || state.speedDomainsLoading || state.selectingCloudflareAccount ||
      !state.speedAcceleratedDomains.some((domain) => speedDomainIdentity(domain) === String(domainId))) return;
    state.speedDomainDeleteId = domainId;
    renderApp();
  }

  function cancelDeleteSpeedDomain() {
    if (pendingDialogOperation?.write && isCurrentDialogOperation(pendingDialogOperation)) return;
    state.speedDomainDeleteId = "";
    renderApp();
  }

  async function confirmDeleteSpeedDomain() {
    if (!state.speedDomainsOpen || state.speedDomainsLoading || state.selectingCloudflareAccount) return;
    const deleteId = String(state.speedDomainDeleteId || "");

    if (!deleteId) {
      return;
    }

    const domain = state.speedAcceleratedDomains.find(
      (item) => speedDomainIdentity(item) === deleteId
    );
    const zone = domain?.zoneId ? { id: domain.zoneId } : zoneForSpeedDomain(domain || {});

    if (!domain || !zone?.id) {
      showSpeedNotice("未找到加速域名所属 Zone");
      return;
    }

    const account = captureView();
    const accessDomain = domain.accessDomain || domain.domain;
    const target = writeIdentity(account, zone.id, accessDomain);
    if (pendingDeletes.has(target) || pendingDeploys.has(target)) {
      showSpeedNotice("此域名的操作仍在进行中，请等待完成后再试", account);
      return;
    }
    const context = beginDialogOperation(true);
    pendingDeletes.add(target);
    let deleted = false;
    renderApp();

    try {
      await removeSpeedAcceleratedDomain(zone.id, accessDomain);
      if (!isCurrentDialogOperation(context)) return;
      deleted = true;
      state.speedDomainDeleteId = "";
      state.speedAcceleratedDomains = state.speedAcceleratedDomains.filter((item) =>
        speedDomainIdentity(item) !== deleteId
      );
      await readDomainInventory(context);
      if (isCurrentDialogOperation(context)) showSpeedNotice("加速域名已删除", context, true);
    } catch (error) {
      if (isCurrentDialogOperation(context)) {
        showSpeedNotice(deleted ? `加速域名已删除，${error.message}` : error.message, context, true);
      }
    } finally {
      pendingDeletes.delete(target);
      finishDialogOperation(context);
    }
  }

  return {
    backToSpeedConfig,
    cancelDeleteSpeedDomain,
    closeSpeedDomainsDialog,
    confirmDeleteSpeedDomain,
    deployNextSpeedDomain,
    openSpeedDomainsDialog,
    refreshSpeedDomainsDialog,
    requestDeleteSpeedDomain,
    startSpeedDeploy,
    submitSpeedConfig,
  };
}
