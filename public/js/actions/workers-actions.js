import {
  createWorker,
  createWorkerDomain,
  createWorkerPreferredRoute,
  createWorkerRoute,
  fetchWorker,
  createWorkerTail,
  fetchWorkerRoutes,
  fetchWorkers,
  removeWorkerSecret,
  removeWorker,
  removeWorkerDomain,
  removeWorkerRoute,
  saveWorkerScript,
  saveWorkerSecret,
  saveWorkerSettings,
  saveWorkerSchedules,
  saveWorkerSubdomain,
} from "../api.js";
import { state } from "../state.js";
import { parseResourceValue } from "../resource-value.js";

const defaultWorkerScript = `addEventListener('fetch', event => {
  event.respondWith(new Response('Hello World!'));
});`;

function firstZoneId() {
  return state.zones[0]?.id || "";
}

function zoneName(zoneId) {
  return state.zones.find((zone) => zone.id === zoneId)?.name || "";
}

function activeAccountId() {
  return state.workersAccountId || state.workersAccounts[0]?.id || "";
}

function activeWorkerName() {
  return state.workersActiveName || state.workersActiveDetail?.worker?.name || "";
}

function readForm(formId) {
  const form = document.querySelector(formId);
  return form ? new FormData(form) : new FormData();
}

function captureWorkerScriptDraft() {
  const form = document.querySelector("#worker-editor-form");
  if (form) {
    state.workersScriptDraft = String(new FormData(form).get("script") ?? "");
  }
}

function applyWorkersPayload(payload = {}) {
  state.workersAccountId = payload.accountId || state.workersAccountId;
  state.workersAccounts = payload.accounts || state.workersAccounts;
  state.workersList = payload.workers || [];
  state.workersDomains = payload.domains || [];
  state.workersWarnings = payload.warnings || [];
  state.workersLoaded = true;
}

function setNotice(message) {
  state.workersNotice = message;
}

function selectedRouteZoneId() {
  return state.workersRouteZoneId || firstZoneId();
}

function selectedDomainZoneId() {
  return state.workersDomainZoneId || firstZoneId();
}

function selectedPreferredZoneId() {
  return state.workersPreferredZoneId || selectedRouteZoneId();
}

function normalizePreferredPattern(value) {
  let pattern = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, "")
    .split(/[?#]/)[0]
    .replace(/^\/+/, "");

  if (!pattern) {
    return "";
  }

  if (!pattern.includes("/")) {
    pattern = `${pattern}/*`;
  } else if (pattern.endsWith("/")) {
    pattern = `${pattern}*`;
  }

  return pattern;
}

function resetModalState() {
  state.workersModal = "";
  state.workersActiveName = "";
  state.workersActiveTab = "code";
  state.workersActiveDetail = null;
  state.workersCreateName = "";
  state.workersScriptDraft = null;
  state.workersScript = "";
  state.workersLoadingDetail = false;
  state.workersSaving = false;
  state.workersPendingKey = "";
  state.workersRoutes = [];
  state.workersRoutesLoading = false;
  state.workersTailInfo = null;
  state.workersDeleteName = "";
  state.workersDeleteConfirm = "";
  state.workersPreferredZoneId = "";
  state.workersPreferredPattern = "";
  state.workersPreferredHostname = "";
}

function validateWorkerName(name) {
  if (!name) {
    return "请输入 Worker 名称";
  }

  if (!/^[a-z0-9-]+$/.test(name) || name.startsWith("-") || name.endsWith("-")) {
    return "Worker 名称只能包含小写字母、数字和连字符，且不能以连字符开头或结尾";
  }

  return "";
}

export function createWorkersActions({ renderApp }) {
  let listGeneration = 0;
  let modalGeneration = 0;
  let routesGeneration = 0;
  let savingOwner = null;
  let pendingOwner = null;
  const operationOwners = new Map();

  function captureAccountIdentity() {
    return {
      accountId: activeAccountId(),
      cloudflareDataGeneration: state.cloudflareDataGeneration,
      activeCloudflareAccountId: state.activeCloudflareAccountId,
      csrfToken: state.csrfToken,
    };
  }

  function isSessionCurrent(identity) {
    return identity.cloudflareDataGeneration === state.cloudflareDataGeneration &&
      identity.activeCloudflareAccountId === state.activeCloudflareAccountId &&
      identity.csrfToken === state.csrfToken;
  }

  function captureModalIdentity() {
    return {
      ...captureAccountIdentity(),
      modalGeneration,
      modal: state.workersModal,
      workerName: state.workersModal === "delete" ? state.workersDeleteName : activeWorkerName(),
    };
  }

  function isModalCurrent(identity) {
    const workerName = state.workersModal === "delete" ? state.workersDeleteName : activeWorkerName();
    return isSessionCurrent(identity) && identity.accountId === activeAccountId() &&
      identity.modalGeneration === modalGeneration && identity.modal === state.workersModal &&
      identity.workerName === workerName;
  }

  function resetWorkerModal() {
    modalGeneration += 1;
    routesGeneration += 1;
    savingOwner = null;
    pendingOwner = null;
    operationOwners.clear();
    resetModalState();
  }

  async function updateWorker({ key, saving = false, requestKey = key || "script", perform, apply, selectionCurrent = () => true }) {
    const identity = captureModalIdentity();
    const owner = Symbol("worker operation");
    operationOwners.set(requestKey, owner);
    const isOperationCurrent = () => isModalCurrent(identity) && operationOwners.get(requestKey) === owner;
    const isCurrent = () => isOperationCurrent() && selectionCurrent();
    if (saving) {
      savingOwner = owner;
      state.workersSaving = true;
    } else {
      pendingOwner = owner;
      state.workersPendingKey = key;
    }
    renderApp();

    try {
      const payload = await perform(identity);
      if (isCurrent()) {
        await apply(payload, identity, isCurrent);
      }
    } catch (error) {
      if (isCurrent()) {
        if (saving && state.workersActiveTab === "code") {
          captureWorkerScriptDraft();
        }
        setNotice(error.message);
      }
    } finally {
      if (isOperationCurrent()) {
        if (saving && savingOwner === owner) {
          savingOwner = null;
          state.workersSaving = false;
        } else if (!saving && pendingOwner === owner) {
          pendingOwner = null;
          state.workersPendingKey = "";
        }
        if (!saving && state.workersActiveTab === "code") {
          captureWorkerScriptDraft();
        }
        renderApp();
      }
    }
  }

  async function ensureWorkersLoaded() {
    if (state.mainSection !== "workers" || state.view !== "domains") {
      return;
    }

    if (!state.workersLoaded && !state.workersLoading) {
      await loadWorkers();
    }
  }

  async function loadWorkers({ noticeIdentity = null, noticeCurrent = () => true, preserveScriptDraft = true } = {}) {
    const identity = captureAccountIdentity();
    const noticeOwner = noticeIdentity || captureModalIdentity();
    const generation = ++listGeneration;
    let selectionAccountId = identity.accountId;
    const isCurrent = () => generation === listGeneration && isSessionCurrent(identity) &&
      selectionAccountId === activeAccountId();
    const canSetNotice = () => isModalCurrent(noticeOwner) && noticeCurrent();
    const canPreserveScriptDraft = () => state.workersModal === "edit" && state.workersActiveTab === "code" &&
      (preserveScriptDraft || !isModalCurrent(noticeOwner));
    state.workersLoading = true;
    if (canSetNotice()) {
      state.workersNotice = "";
    }
    if (canPreserveScriptDraft()) {
      captureWorkerScriptDraft();
    }
    renderApp();

    try {
      const payload = await fetchWorkers(identity.accountId);
      if (isCurrent()) {
        applyWorkersPayload(payload);
        selectionAccountId = activeAccountId();
      }
    } catch (error) {
      if (isCurrent() && canSetNotice()) {
        setNotice(error.message);
      }
    } finally {
      if (isCurrent()) {
        state.workersLoading = false;
        if (state.workersModal === "edit" && state.workersActiveTab === "code") {
          captureWorkerScriptDraft();
          // 保存后的列表刷新只保留新输入，未继续编辑时维持草稿已清空状态。
          if (!preserveScriptDraft && isModalCurrent(noticeOwner) && state.workersScriptDraft === state.workersScript) {
            state.workersScriptDraft = null;
          }
        }
        renderApp();
      }
    }
  }

  async function changeWorkersAccount(event) {
    state.workersAccountId = String(event.target.value || "");
    state.workersList = [];
    state.workersDomains = [];
    state.workersWarnings = [];
    state.workersLoaded = false;
    resetWorkerModal();
    await loadWorkers();
  }

  function openCreateWorkerModal() {
    resetWorkerModal();
    state.workersModal = "create";
    state.workersActiveName = "";
    state.workersActiveDetail = null;
    state.workersScript = defaultWorkerScript;
    state.workersNotice = "";
    renderApp();
  }

  function closeWorkersModal() {
    resetWorkerModal();
    renderApp();
  }

  async function submitCreateWorker(event) {
    event.preventDefault();
    const formData = readForm("#worker-create-form");
    state.workersCreateName = String(formData.get("name") || "");
    state.workersScriptDraft = String(formData.get("script") || "");
    const name = state.workersCreateName.trim().toLowerCase();
    const script = state.workersScriptDraft.trimEnd();
    const nameError = validateWorkerName(name);

    if (nameError) {
      setNotice(nameError);
      renderApp();
      return;
    }

    if (!script.trim()) {
      setNotice("Worker 脚本代码不能为空");
      renderApp();
      return;
    }

    let identity = captureModalIdentity();
    const owner = Symbol("create worker");
    savingOwner = owner;
    state.workersSaving = true;
    renderApp();

    try {
      await createWorker({ accountId: identity.accountId, name, script });
      if (!isModalCurrent(identity)) {
        return;
      }
      resetWorkerModal();
      identity = captureModalIdentity();
      await loadWorkers({ noticeIdentity: identity });
      if (isModalCurrent(identity)) {
        setNotice(`Worker "${name}" 创建成功。若 Cloudflare 显示“非活动”，表示未绑定到域，但已可通过 workers.dev 访问。`);
      }
    } catch (error) {
      if (isModalCurrent(identity)) {
        setNotice(error.message);
      }
    } finally {
      if (isModalCurrent(identity)) {
        if (savingOwner === owner) {
          savingOwner = null;
          state.workersSaving = false;
        }
        renderApp();
      }
    }
  }

  async function openEditWorker(workerName, tab = "code") {
    if (!workerName) {
      return;
    }

    resetWorkerModal();
    state.workersModal = "edit";
    state.workersActiveName = workerName;
    state.workersActiveTab = tab;
    state.workersActiveDetail = null;
    state.workersScript = "";
    state.workersLoadingDetail = true;
    state.workersRoutes = [];
    state.workersRouteZoneId = state.workersRouteZoneId || firstZoneId();
    state.workersDomainZoneId = state.workersDomainZoneId || firstZoneId();
    state.workersPreferredZoneId = state.workersPreferredZoneId || state.workersRouteZoneId;
    state.workersNotice = "";
    const identity = captureModalIdentity();
    renderApp();

    try {
      const detail = await fetchWorker(identity.workerName, identity.accountId);
      if (!isModalCurrent(identity)) {
        return;
      }
      state.workersActiveDetail = detail;
      state.workersScript = detail.script || "";
      if (state.workersActiveTab === "domain") {
        await loadWorkerRoutes({ render: false });
      }
    } catch (error) {
      if (isModalCurrent(identity)) {
        setNotice(error.message);
      }
    } finally {
      if (isModalCurrent(identity)) {
        state.workersLoadingDetail = false;
        renderApp();
      }
    }
  }

  async function changeWorkerTab(event) {
    const tab = String(event.currentTarget.dataset.workerTab || "code");
    if (state.workersActiveTab === "code" && tab !== "code") {
      captureWorkerScriptDraft();
    }
    state.workersActiveTab = tab;
    renderApp();

    if (tab === "domain" && activeWorkerName() && state.workersRoutes.length === 0) {
      await loadWorkerRoutes();
    }
  }

  async function submitWorkerScript(event) {
    event.preventDefault();
    state.workersScriptDraft = String(readForm("#worker-editor-form").get("script") || "");
    const script = state.workersScriptDraft.trimEnd();

    if (!script.trim()) {
      setNotice("Worker 脚本代码不能为空");
      renderApp();
      return;
    }

    await updateWorker({
      saving: true,
      perform: (identity) => saveWorkerScript(identity.workerName, {
        accountId: identity.accountId,
        script,
      }),
      async apply(payload, identity, isCurrent) {
        state.workersScriptDraft = null;
        state.workersScript = script;
        await loadWorkers({ noticeIdentity: identity, noticeCurrent: isCurrent, preserveScriptDraft: false });
        if (isCurrent()) {
          setNotice(`Worker "${payload.worker?.name || identity.workerName}" 已保存并部署`);
        }
      },
    });
  }

  async function toggleWorkerSubdomain(event) {
    const enabled = event.currentTarget.checked;

    await updateWorker({
      key: "subdomain",
      perform: (identity) => saveWorkerSubdomain(identity.workerName, {
        accountId: identity.accountId,
        enabled,
        previewsEnabled: enabled,
      }),
      apply(payload) {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          subdomain: payload.subdomain,
        };
        setNotice(enabled ? "workers.dev 子域已启用" : "workers.dev 子域已禁用");
      },
    });
  }

  async function loadWorkerRoutes({ render = true } = {}) {
    const identity = captureModalIdentity();
    const generation = ++routesGeneration;
    const zoneId = selectedRouteZoneId();
    const isCurrent = () => generation === routesGeneration && isModalCurrent(identity) &&
      zoneId === selectedRouteZoneId();

    if (!identity.workerName || !zoneId) {
      state.workersRoutes = [];
      state.workersRoutesLoading = false;
      return;
    }

    state.workersRoutes = [];
    state.workersRoutesLoading = true;
    if (render) {
      renderApp();
    }

    try {
      const routes = await fetchWorkerRoutes(identity.workerName, zoneId);
      if (isCurrent()) {
        state.workersRoutes = routes;
      }
    } catch (error) {
      if (isCurrent()) {
        setNotice(error.message);
      }
    } finally {
      if (isCurrent()) {
        state.workersRoutesLoading = false;
        if (render) {
          if (state.workersActiveTab === "code") {
            captureWorkerScriptDraft();
          }
          renderApp();
        }
      }
    }
  }

  async function changeWorkerRouteZone(event) {
    state.workersRouteZoneId = String(event.target.value || "");
    await loadWorkerRoutes();
  }

  function changeWorkerDomainZone(event) {
    state.workersDomainZoneId = String(event.target.value || "");
    renderApp();
  }

  async function changeWorkerPreferredZone(event) {
    const zoneId = String(event.target.value || "");
    state.workersPreferredZoneId = zoneId;
    state.workersRouteZoneId = zoneId || state.workersRouteZoneId;
    await loadWorkerRoutes();
  }

  function changeWorkerPreferredDraft(event) {
    const field = String(event.target.name || "");

    if (field === "pattern") {
      state.workersPreferredPattern = event.target.value || "";
    } else if (field === "preferredHostname") {
      state.workersPreferredHostname = event.target.value || "";
    }
  }

  async function submitWorkerBinding(event) {
    event.preventDefault();
    const formData = readForm("#worker-binding-form");
    const type = String(formData.get("type") || "plain_text");
    const name = String(formData.get("name") ?? "");
    const value = String(formData.get("value") ?? "");
    const resourceValue = value.trim();
    const binding = {
      type,
      name,
      text: value,
      namespaceId: resourceValue,
      databaseId: resourceValue,
      bucketName: resourceValue,
      queueName: resourceValue,
      service: resourceValue,
    };

    await updateWorker({
      key: "binding",
      perform: (identity) => saveWorkerSettings(identity.workerName, {
        accountId: identity.accountId,
        binding,
      }),
      apply(payload) {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          settings: payload.settings,
        };
        setNotice("Worker 绑定已保存");
      },
    });
  }

  async function submitWorkerSecret(event) {
    event.preventDefault();
    const formData = readForm("#worker-secret-form");
    const name = String(formData.get("name") ?? "");
    const encodedValue = String(formData.get("value") ?? "");
    const encoding = String(formData.get("valueEncoding") ?? "");

    await updateWorker({
      key: "secret",
      requestKey: `secret:${name}`,
      perform: (identity) => {
        if (!["", "json"].includes(encoding)) {
          throw new Error("Secret 输入格式无效");
        }

        const value = parseResourceValue(encodedValue, encoding, "Secret");
        return saveWorkerSecret(identity.workerName, {
          accountId: identity.accountId,
          name,
          value,
        });
      },
      apply(secret) {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          secrets: [secret, ...(state.workersActiveDetail?.secrets || []).filter((item) => item.name !== name)],
        };
        setNotice("Worker Secret 已保存");
      },
    });
  }

  async function deleteWorkerSecret(secretName) {
    if (!secretName || !window.confirm("确定删除这个 Secret 吗？")) {
      return;
    }

    await updateWorker({
      key: "secret",
      requestKey: `secret:${secretName}`,
      perform: (identity) => removeWorkerSecret(identity.workerName, secretName, identity.accountId),
      apply() {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          secrets: (state.workersActiveDetail?.secrets || []).filter(
            (secret) => secret.name !== secretName
          ),
        };
        setNotice("Worker Secret 已删除");
      },
    });
  }

  async function submitWorkerSchedules(event) {
    event.preventDefault();
    if (!Array.isArray(state.workersActiveDetail?.schedules)) {
      setNotice("Cron Triggers 尚未成功读取，请重新打开 Worker 后编辑。");
      renderApp();
      return;
    }

    const formData = readForm("#worker-cron-form");
    const schedules = String(formData.get("schedules") || "")
      .split(/\n+/)
      .map((cron) => cron.trim())
      .filter(Boolean);

    await updateWorker({
      key: "cron",
      perform: (identity) => saveWorkerSchedules(identity.workerName, {
        accountId: identity.accountId,
        schedules,
      }),
      apply(payload) {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          schedules: payload.schedules,
        };
        setNotice("Cron Triggers 已保存");
      },
    });
  }

  async function openWorkerTail() {
    await updateWorker({
      key: "tail",
      perform: (identity) => createWorkerTail(identity.workerName, identity.accountId),
      apply(payload) {
        state.workersTailInfo = payload;
        setNotice("Worker Tail 会话已创建");
      },
    });
  }

  async function submitWorkerRoute(event) {
    event.preventDefault();
    const formData = readForm("#worker-route-form");
    const zoneId = String(formData.get("zoneId") || selectedRouteZoneId());
    const pattern = String(formData.get("pattern") || "").trim();

    if (!pattern) {
      setNotice("路由模式不能为空");
      renderApp();
      return;
    }

    await updateWorker({
      key: "route",
      selectionCurrent: () => selectedRouteZoneId() === zoneId,
      perform: (identity) => createWorkerRoute(identity.workerName, {
        zoneId,
        zoneName: zoneName(zoneId),
        pattern,
      }),
      async apply() {
        setNotice("路由已添加");
        await loadWorkerRoutes({ render: false });
      },
    });
  }

  async function submitWorkerPreferredRoute(event) {
    event.preventDefault();
    const formData = readForm("#worker-preferred-route-form");
    const zoneId = String(formData.get("zoneId") || selectedPreferredZoneId());
    const rawPattern = String(formData.get("pattern") || "");
    const rawPreferredHostname = String(formData.get("preferredHostname") || "");
    const pattern = normalizePreferredPattern(rawPattern);
    const preferredHostname = rawPreferredHostname.trim().toLowerCase();

    state.workersPreferredPattern = rawPattern;
    state.workersPreferredHostname = rawPreferredHostname;

    if (!pattern) {
      setNotice("访问域名不能为空");
      renderApp();
      return;
    }

    if (!preferredHostname) {
      setNotice("优选域名不能为空");
      renderApp();
      return;
    }

    const routeZoneId = selectedRouteZoneId();
    await updateWorker({
      key: "preferred-route",
      selectionCurrent: () => selectedPreferredZoneId() === zoneId && selectedRouteZoneId() === routeZoneId,
      perform: (identity) => createWorkerPreferredRoute(identity.workerName, {
        zoneId,
        zoneName: zoneName(zoneId),
        pattern,
        preferredHostname,
      }),
      async apply(deployment) {
        state.workersRouteZoneId = zoneId;
        state.workersPreferredZoneId = zoneId;
        state.workersPreferredPattern = "";
        state.workersPreferredHostname = deployment.preferredHostname || preferredHostname;
        setNotice(`Worker 优选已添加：${deployment.routePattern}，CNAME 指向 ${deployment.preferredHostname}`);
        await loadWorkerRoutes({ render: false });
      },
    });
  }

  async function deleteWorkerRoute(routeId) {
    if (!routeId || !window.confirm("确定要删除这个路由吗？")) {
      return;
    }

    const zoneId = selectedRouteZoneId();
    await updateWorker({
      key: "route",
      requestKey: `route:${zoneId}:${routeId}`,
      selectionCurrent: () => selectedRouteZoneId() === zoneId,
      perform: (identity) => removeWorkerRoute(identity.workerName, routeId, zoneId),
      apply() {
        state.workersRoutes = state.workersRoutes.filter((route) => route.id !== routeId);
        setNotice("路由已删除");
      },
    });
  }

  async function submitWorkerDomain(event) {
    event.preventDefault();
    const formData = readForm("#worker-domain-form");
    const zoneId = String(formData.get("zoneId") || selectedDomainZoneId());
    const hostname = String(formData.get("hostname") || "").trim();

    if (!hostname) {
      setNotice("自定义域不能为空");
      renderApp();
      return;
    }

    await updateWorker({
      key: "domain",
      requestKey: `domain:${hostname}`,
      selectionCurrent: () => selectedDomainZoneId() === zoneId,
      perform: (identity) => createWorkerDomain(identity.workerName, {
        accountId: identity.accountId,
        zoneId,
        zoneName: zoneName(zoneId),
        hostname,
      }),
      async apply(domain, identity, isCurrent) {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          domains: [domain, ...(state.workersActiveDetail?.domains || [])],
        };
        await loadWorkers({ noticeIdentity: identity, noticeCurrent: isCurrent });
        if (isCurrent()) {
          setNotice("自定义域已添加");
        }
      },
    });
  }

  async function deleteWorkerDomain(domainId) {
    if (!domainId || !window.confirm("确定要删除这个自定义域吗？")) {
      return;
    }

    await updateWorker({
      key: "domain",
      requestKey: `domain:${domainId}`,
      perform: (identity) => removeWorkerDomain(identity.workerName, domainId, identity.accountId),
      async apply(_payload, identity, isCurrent) {
        state.workersActiveDetail = {
          ...state.workersActiveDetail,
          domains: (state.workersActiveDetail?.domains || []).filter(
            (domain) => domain.id !== domainId
          ),
        };
        await loadWorkers({ noticeIdentity: identity, noticeCurrent: isCurrent });
        if (isCurrent()) {
          setNotice("自定义域已删除");
        }
      },
    });
  }

  function requestDeleteWorker(workerName) {
    resetWorkerModal();
    state.workersModal = "delete";
    state.workersDeleteName = workerName;
    state.workersDeleteConfirm = "";
    state.workersNotice = "";
    renderApp();
  }

  function updateWorkerDeleteConfirm(event) {
    state.workersDeleteConfirm = String(event.target.value || "");
    const button = document.querySelector("#worker-delete-confirm");

    if (button) {
      button.disabled =
        state.workersDeleteConfirm !== state.workersDeleteName || state.workersSaving;
    }
  }

  async function confirmDeleteWorker() {
    if (state.workersDeleteConfirm !== state.workersDeleteName) {
      return;
    }

    let identity = captureModalIdentity();
    const deletedName = identity.workerName;
    const owner = Symbol("delete worker");
    savingOwner = owner;
    state.workersSaving = true;
    renderApp();

    try {
      await removeWorker(deletedName, identity.accountId);
      if (!isModalCurrent(identity)) {
        return;
      }
      resetWorkerModal();
      identity = captureModalIdentity();
      await loadWorkers({ noticeIdentity: identity });
      if (isModalCurrent(identity)) {
        setNotice(`Worker "${deletedName}" 已删除`);
      }
    } catch (error) {
      if (isModalCurrent(identity)) {
        setNotice(error.message);
      }
    } finally {
      if (isModalCurrent(identity)) {
        if (savingOwner === owner) {
          savingOwner = null;
          state.workersSaving = false;
        }
        renderApp();
      }
    }
  }

  return {
    changeWorkerDomainZone,
    changeWorkerPreferredDraft,
    changeWorkerPreferredZone,
    changeWorkerRouteZone,
    changeWorkersAccount,
    changeWorkerTab,
    closeWorkersModal,
    confirmDeleteWorker,
    deleteWorkerSecret,
    deleteWorkerDomain,
    deleteWorkerRoute,
    ensureWorkersLoaded,
    loadWorkerRoutes,
    loadWorkers,
    openCreateWorkerModal,
    openEditWorker,
    requestDeleteWorker,
    submitCreateWorker,
    submitWorkerDomain,
    submitWorkerBinding,
    submitWorkerSecret,
    submitWorkerSchedules,
    submitWorkerPreferredRoute,
    submitWorkerRoute,
    submitWorkerScript,
    openWorkerTail,
    toggleWorkerSubdomain,
    updateWorkerDeleteConfirm,
  };
}
