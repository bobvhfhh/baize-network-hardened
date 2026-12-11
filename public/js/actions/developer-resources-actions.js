import {
  createDeveloperResource,
  createWorker,
  fetchDeveloperResourceDetail,
  fetchDeveloperResources,
  fetchKvValue,
  fetchTunnelToken,
  putKvValue,
  putR2Object,
  queryD1Database,
  removeKvValue,
  removeR2Object,
  removeDeveloperResource,
  savePagesBuildConfig,
  saveTunnelConfiguration,
} from "../api.js";
import { loadedPagesBuildConfig, pagesBuildFields } from "../pages-build-config.js";
import { parseResourceKey } from "../resource-key.js";
import { parseResourceValue } from "../resource-value.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { resetDeveloperResourceDetail, resetDeveloperResourceModal as resetResourceModal, state } from "../state.js";
import { loadedTunnelConfiguration, tunnelConfigurationNotice } from "../tunnel-config.js";

const cloudflareResourceTypes = new Set(["pages", "d1", "r2", "kv", "tunnels"]);
const templatesStorageKey = "cloudflare-panel-worker-templates";

const builtinTemplateIds = new Set(["hello-world", "json-api", "cache-proxy"]);

function activeType() {
  return state.mainSection;
}

function activeAccountId() {
  return state.developerResourceAccountId || state.developerResourceAccounts[0]?.id || "";
}

function readForm(formId) {
  const form = document.querySelector(formId);
  return form ? new FormData(form) : new FormData();
}

function applyResourcePayload(payload = {}) {
  state.developerResourceType = payload.type || activeType();
  state.developerResourceAccountId = payload.accountId || state.developerResourceAccountId;
  state.developerResourceAccounts = payload.accounts || state.developerResourceAccounts;
  state.developerResourceItems = payload.items || [];
  state.developerResourceLoadedType = payload.type || activeType();
}

function clearResourceDetail() {
  resetDeveloperResourceDetail();
}

function loadTemplatesFromStorage() {
  try {
    const parsed = JSON.parse(localStorage.getItem(templatesStorageKey) || "[]");
    state.workerTemplates = Array.isArray(parsed) ? parsed : [];
  } catch {
    state.workerTemplates = [];
  }
}

function saveTemplatesToStorage() {
  localStorage.setItem(templatesStorageKey, JSON.stringify(state.workerTemplates));
}

function allTemplates() {
  return [
    {
      id: "hello-world",
      name: "Hello World",
      script: `addEventListener('fetch', event => {
  event.respondWith(new Response('Hello World!'));
});`,
    },
    {
      id: "json-api",
      name: "JSON API",
      script: `export default {
  async fetch() {
    return Response.json({ ok: true, message: 'Hello from Worker' });
  },
};`,
    },
    {
      id: "cache-proxy",
      name: "缓存反代",
      script: `export default {
  async fetch(request) {
    const response = await fetch(request, {
      cf: { cacheEverything: true, cacheTtl: 300 },
    });
    return new Response(response.body, response);
  },
};`,
    },
    ...state.workerTemplates,
  ];
}

export function createDeveloperResourcesActions({ renderApp }) {
  let listRequestId = 0;
  let detailRequestId = 0;
  let detailActionId = 0;
  let pendingDetailRead = null;
  let modalRequestId = 0;
  let pendingListRefresh = null;
  let templateCreation = null;
  const kvCursorHistory = new WeakMap();

  function captureScope() {
    return {
      type: activeType(),
      accountId: activeAccountId(),
      panelAccountId: state.activeCloudflareAccountId,
      sessionToken: state.csrfToken,
      generation: state.cloudflareDataGeneration,
    };
  }

  function isCurrentScope(scope) {
    return activeType() === scope.type && activeAccountId() === scope.accountId &&
      state.activeCloudflareAccountId === scope.panelAccountId &&
      state.csrfToken === scope.sessionToken && state.cloudflareDataGeneration === scope.generation;
  }

  function captureDetail() {
    return { ...captureScope(), requestId: detailRequestId, resourceId: state.developerResourceActiveId,
      viewGeneration: state.zoneViewGeneration };
  }

  function isCurrentDetail(context) {
    return context.requestId === detailRequestId && isCurrentScope(context) &&
      context.viewGeneration === state.zoneViewGeneration &&
      state.developerResourceActiveId === context.resourceId &&
      (context.actionId === undefined || context.actionId === detailActionId);
  }

  function captureModal() {
    return { ...captureScope(), requestId: modalRequestId, modal: state.developerResourceModal,
      viewGeneration: state.zoneViewGeneration };
  }

  function isCurrentModal(context) {
    return context.requestId === modalRequestId && isCurrentScope(context) &&
      context.viewGeneration === state.zoneViewGeneration &&
      state.developerResourceModal === context.modal;
  }

  async function refreshInvalidatedResources() {
    if (pendingListRefresh && isCurrentScope(pendingListRefresh) &&
        state.view === "domains" && cloudflareResourceTypes.has(activeType()) &&
        state.developerResourceLoadedType !== activeType() &&
        !state.developerResourceModal && !state.developerResourceActiveId) {
      await loadDeveloperResources({ preserveNotice: true });
    }
  }

  async function refreshAfterAbandonedMutation(context) {
    if (context.accountId !== activeAccountId() ||
        !isAccountContextCurrent({ csrfToken: context.sessionToken,
          credentialId: context.panelAccountId, generation: context.generation })) {
      return;
    }

    if (state.developerResourceType === context.type) {
      state.developerResourceLoadedType = "";
    }
    pendingListRefresh = context;
    if (isCurrentScope(context) && state.view === "domains") {
      await refreshInvalidatedResources();
    }
  }

  function canStartDetailOperation(type, readOnly) {
    if (activeType() !== type || !state.developerResourceActiveId || state.developerResourceLoading ||
        (state.developerResourceDetailLoading && !(readOnly && pendingDetailRead &&
          isCurrentDetail(pendingDetailRead)))) {
      return false;
    }

    return true;
  }

  async function runDetailOperation(type, invoke, { apply, onError, notice, refresh = false, readOnly = false } = {}) {
    if (!canStartDetailOperation(type, readOnly)) {
      return;
    }

    const context = { ...captureDetail(), actionId: ++detailActionId };
    pendingDetailRead = readOnly ? context : null;
    state.developerResourceDetailLoading = true;
    state.developerResourceDetailNotice = "";
    renderApp();

    try {
      const result = await invoke(context);

      if (!isCurrentDetail(context)) {
        return;
      }

      apply?.(result);

      if (refresh) {
        await openDeveloperResourceDetail(context.resourceId, { preserveDraft: true, notice });
      } else {
        state.developerResourceDetailNotice = notice || "";
      }
    } catch (error) {
      if (isCurrentDetail(context)) {
        onError?.(error);
        state.developerResourceDetailNotice = error.message;
      }
    } finally {
      if (isCurrentDetail(context)) {
        pendingDetailRead = null;
        state.developerResourceDetailLoading = false;
        renderApp();
      }
    }
  }

  async function ensureDeveloperResourcesLoaded() {
    const type = activeType();

    if (state.view !== "domains") {
      return;
    }

    if (type === "templates") {
      loadTemplatesFromStorage();
      renderApp();
      return;
    }

    if (!cloudflareResourceTypes.has(type)) {
      return;
    }

    if (state.developerResourceLoadedType !== type || state.developerResourceType !== type) {
      await loadDeveloperResources();
    }
  }

  async function loadDeveloperResources({ preserveModal = false, preserveNotice = false } = {}) {
    const type = activeType();

    if (!cloudflareResourceTypes.has(type)) {
      return;
    }

    const requestId = ++listRequestId;
    const scope = captureScope();
    if (pendingListRefresh && isCurrentScope(pendingListRefresh)) {
      pendingListRefresh = null;
    }
    const current = () => requestId === listRequestId && isCurrentScope(scope);
    detailRequestId += 1;
    clearResourceDetail();
    if (!preserveModal) {
      modalRequestId += 1;
      resetResourceModal();
    }
    state.developerResourceType = type;
    state.developerResourceItems = [];
    state.developerResourceLoadedType = "";
    state.developerResourceLoading = true;
    if (!preserveNotice) {
      state.developerResourceNotice = "";
    }
    renderApp();

    try {
      const payload = await fetchDeveloperResources(type, scope.accountId);

      if (current()) {
        applyResourcePayload(payload);
        scope.accountId = activeAccountId();
      }
    } catch (error) {
      if (current()) {
        state.developerResourceNotice = error.message;
      }
    } finally {
      if (current()) {
        state.developerResourceLoading = false;
        renderApp();
      }
    }
  }

  async function changeDeveloperResourceAccount(event) {
    state.developerResourceAccountId = String(event.target.value || "");
    state.developerResourceLoadedType = "";
    resetResourceModal();
    await loadDeveloperResources();
  }

  function openDeveloperResourceCreateModal() {
    if (state.developerResourceLoading) {
      return;
    }

    modalRequestId += 1;
    resetResourceModal();
    state.developerResourceModal = "create";
    state.developerResourceNotice = "";
    renderApp();
  }

  async function closeDeveloperResourceModal() {
    modalRequestId += 1;
    resetResourceModal();
    renderApp();
    await refreshInvalidatedResources();
  }

  async function openDeveloperResourceDetail(resourceId, { preserveDraft = false, notice = "" } = {}) {
    const type = activeType();

    if (!resourceId || !cloudflareResourceTypes.has(type) || state.developerResourceLoading) {
      return;
    }

    detailRequestId += 1;
    if (!preserveDraft) {
      clearResourceDetail();
    }
    state.developerResourceActiveId = resourceId;
    const context = captureDetail();
    state.developerResourceDetail = null;
    state.developerResourceDetailLoading = true;
    state.developerResourceDetailNotice = notice;
    state.developerResourceTunnelToken = null;
    renderApp();

    try {
      const detail = await fetchDeveloperResourceDetail(
        type,
        resourceId,
        context.accountId
      );

      if (isCurrentDetail(context)) {
        state.developerResourceDetail = detail;
        kvCursorHistory.set(detail, new Set());
      }
    } catch (error) {
      if (isCurrentDetail(context)) {
        state.developerResourceDetailNotice = error.message;
      }
    } finally {
      if (isCurrentDetail(context)) {
        state.developerResourceDetailLoading = false;
        renderApp();
      }
    }
  }

  async function closeDeveloperResourceDetail() {
    detailRequestId += 1;
    clearResourceDetail();
    renderApp();
    await refreshInvalidatedResources();
  }

  async function loadMoreKvKeys() {
    const detail = state.developerResourceDetail;
    const cursor = detail?.extras?.keysCursor;

    if (activeType() !== "kv" || !cursor || detail.extras.keysLoading ||
        detail.extras.keysPaginationStopped || state.developerResourceDetailLoading) {
      return;
    }

    const context = captureDetail();
    const current = () => isCurrentDetail(context) &&
      state.developerResourceDetail === detail;
    const seen = kvCursorHistory.get(detail) || new Set();
    kvCursorHistory.set(detail, seen);
    detail.extras.keysLoading = true;
    state.developerResourceDetailNotice = "";
    renderApp();

    try {
      const page = await fetchDeveloperResourceDetail("kv", context.resourceId, context.accountId, { cursor });

      if (!current()) {
        return;
      }

      const nextCursor = page.extras?.keysCursor ?? "";
      const keys = page.extras?.keys;

      if (typeof nextCursor !== "string" || !Array.isArray(keys)) {
        throw new Error("Cloudflare KV Key 分页返回格式异常");
      }

      if (nextCursor && (nextCursor === cursor || seen.has(nextCursor))) {
        detail.extras.keysPaginationStopped = true;
        throw new Error("Cloudflare KV 返回重复 cursor，已停止加载");
      }

      const combined = new Map((detail.extras.keys || []).map((key) => [key.name, key]));

      for (const key of keys) {
        if (!combined.has(key.name)) {
          combined.set(key.name, key);
        }
      }

      seen.add(cursor);
      detail.extras.keys = [...combined.values()];
      detail.extras.keysCursor = nextCursor;
    } catch (error) {
      if (current()) {
        state.developerResourceDetailNotice = error.message;
      }
    } finally {
      if (current()) {
        detail.extras.keysLoading = false;
        renderApp();
      }
    }
  }

  async function submitPagesBuildConfig(event) {
    event.preventDefault();
    if (!canStartDetailOperation("pages", false)) {
      return;
    }

    const formData = readForm("#pages-build-form");
    const snapshot = loadedPagesBuildConfig(state.developerResourceDetail);
    const changes = {};

    try {
      if (!snapshot) {
        throw new Error("构建配置尚未成功读取，请刷新后编辑");
      }

      for (const [key, label] of pagesBuildFields) {
        if (snapshot[key] === null) {
          continue;
        }

        const value = parseResourceValue(formData.get(key), formData.get(`${key}Encoding`), label);

        if (key === "productionBranch" && !value.trim()) {
          throw new Error("生产分支不能为空");
        }

        if (value !== snapshot[key]) {
          changes[key] = value;
        }
      }

      if (Object.keys(changes).length === 0) {
        state.developerResourceDetailNotice = "构建配置没有变更";
        renderApp();
        return;
      }
    } catch (error) {
      state.developerResourceDetailNotice = error.message;
      renderApp();
      return;
    }

    await runDetailOperation("pages", ({ resourceId, accountId }) =>
      savePagesBuildConfig(resourceId, { accountId, ...changes }),
      { notice: "Pages 构建配置已保存", refresh: true });
  }

  async function submitD1Query(event) {
    event.preventDefault();
    const formData = readForm("#d1-query-form");
    state.developerResourceSqlDraft = String(formData.get("sql") || "").trim();
    const sql = state.developerResourceSqlDraft;
    await runDetailOperation("d1", ({ resourceId, accountId }) =>
      queryD1Database(resourceId, { accountId, sql }), {
      notice: "D1 查询已执行",
      apply(result) {
        state.developerResourceDetail = {
          ...state.developerResourceDetail,
          extras: { ...(state.developerResourceDetail?.extras || {}), queryResults: result.results },
        };
      },
    });
  }

  async function submitR2Object(event) {
    event.preventDefault();
    const formData = readForm("#r2-object-form");
    const key = String(formData.get("key") ?? "");
    const content = String(formData.get("content") || "");
    await runDetailOperation("r2", ({ resourceId, accountId }) =>
      putR2Object(resourceId, {
        accountId,
        key,
        content,
        contentType: "text/plain; charset=utf-8",
      }), { notice: "R2 对象已上传", refresh: true });
  }

  async function deleteR2Object(key) {
    if (!key || !window.confirm("确定删除这个 R2 对象吗？")) {
      return;
    }

    await runDetailOperation("r2", ({ resourceId, accountId }) =>
      removeR2Object(resourceId, key, accountId), { notice: "R2 对象已删除", refresh: true });
  }

  async function readKvValue(key) {
    if (!key) {
      return;
    }

    if (!canStartDetailOperation("kv", true)) {
      return;
    }

    state.developerResourceKvDraft = null;
    state.developerResourceKvKey = key;
    state.developerResourceKvValue = "";
    await runDetailOperation("kv", ({ resourceId, accountId }) =>
      fetchKvValue(resourceId, key, accountId), {
      readOnly: true,
      notice: "KV Value 已读取",
      apply(value) { state.developerResourceKvValue = value.value || ""; },
      onError() { state.developerResourceKvKey = ""; },
    });
  }

  async function submitKvValue(event) {
    event.preventDefault();
    if (!canStartDetailOperation("kv", false)) {
      return;
    }

    const formData = readForm("#kv-value-form");
    const rawKey = String(formData.get("key") ?? "");
    const rawValue = String(formData.get("value") ?? "");
    const keyEncoding = String(formData.get("keyEncoding") ?? "");
    const valueEncoding = String(formData.get("valueEncoding") ?? "");
    state.developerResourceKvDraft = { keyText: rawKey, keyEncoding, valueText: rawValue, valueEncoding };

    let key;
    let value;
    await runDetailOperation("kv", ({ resourceId, accountId }) => {
      key = parseResourceKey(formData.get("key"), formData.get("keyEncoding"));
      if (!key) {
        throw new Error("KV Key 不能为空");
      }
      value = parseResourceValue(formData.get("value"), formData.get("valueEncoding"));
      return putKvValue(resourceId, { accountId, key, value });
    }, {
      notice: "KV Value 已保存", refresh: true,
      apply() {
        state.developerResourceKvKey = key;
        state.developerResourceKvValue = value;
        state.developerResourceKvDraft = null;
      },
    });
  }

  async function deleteKvValue(key) {
    if (!key || !window.confirm("确定删除这个 KV Key 吗？")) {
      return;
    }

    await runDetailOperation("kv", ({ resourceId, accountId }) =>
      removeKvValue(resourceId, key, accountId), {
      notice: "KV Key 已删除", refresh: true,
      apply() {
        const draft = state.developerResourceKvDraft;

        if (draft) {
          try {
            if (parseResourceKey(draft.keyText, draft.keyEncoding) === key) {
              state.developerResourceKvDraft = null;
            }
          } catch {
            // Keep an invalid draft unless its intended key can be confirmed.
          }
        }

        if (state.developerResourceKvKey === key) {
          state.developerResourceKvKey = "";
          state.developerResourceKvValue = "";
        }
      },
    });
  }

  async function submitTunnelConfiguration(event) {
    event.preventDefault();
    if (!canStartDetailOperation("tunnels", false)) {
      return;
    }

    if (!loadedTunnelConfiguration(state.developerResourceDetail)) {
      state.developerResourceDetailNotice = tunnelConfigurationNotice(state.developerResourceDetail);
      renderApp();
      return;
    }

    const formData = readForm("#tunnel-config-form");

    await runDetailOperation("tunnels", ({ resourceId, accountId }) => {
      const config = JSON.parse(String(formData.get("config") || "{}"));
      return saveTunnelConfiguration(resourceId, { accountId, config });
    }, { notice: "Tunnel 配置已保存", refresh: true });
  }

  async function loadTunnelToken() {
    await runDetailOperation("tunnels", ({ resourceId, accountId }) =>
      fetchTunnelToken(resourceId, accountId), {
      readOnly: true,
      notice: "Tunnel Token 已读取",
      apply(token) { state.developerResourceTunnelToken = token; },
    });
  }

  async function submitDeveloperResource(event) {
    event.preventDefault();
    if (state.developerResourceSaving) {
      return;
    }

    const type = activeType();
    const context = captureModal();
    const formData = readForm("#devres-create-form");
    const request = {
      accountId: context.accountId,
      name: String(formData.get("name") || "").trim(),
      productionBranch: String(formData.get("productionBranch") || "").trim(),
      jurisdiction: String(formData.get("jurisdiction") || "").trim(),
      configSrc: String(formData.get("configSrc") || "").trim(),
    };

    if (!request.name) {
      state.developerResourceNotice = "请输入资源名称";
      renderApp();
      return;
    }

    state.developerResourceSaving = true;
    renderApp();

    try {
      await createDeveloperResource(type, request);
      if (!isCurrentModal(context)) {
        await refreshAfterAbandonedMutation(context);
        return;
      }
      resetResourceModal();
      context.modal = "";
      await loadDeveloperResources({ preserveModal: true });
      if (isCurrentModal(context)) {
        state.developerResourceNotice = "资源已创建";
      }
    } catch (error) {
      if (isCurrentModal(context)) {
        state.developerResourceNotice = error.message;
      }
    } finally {
      if (isCurrentModal(context)) {
        state.developerResourceSaving = false;
        renderApp();
      }
    }
  }

  function requestDeleteDeveloperResource(resourceId, resourceName) {
    if (state.developerResourceLoading) {
      return;
    }

    modalRequestId += 1;
    resetResourceModal();
    state.developerResourceModal = "delete";
    state.developerResourceDeleteId = resourceId || "";
    state.developerResourceDeleteName = resourceName || resourceId || "";
    state.developerResourceDeleteConfirm = "";
    state.developerResourceNotice = "";
    renderApp();
  }

  function updateDeveloperResourceDeleteConfirm(event) {
    state.developerResourceDeleteConfirm = String(event.target.value || "");
    const button = document.querySelector("#devres-delete-confirm");

    if (button) {
      button.disabled =
        state.developerResourceDeleteConfirm !== state.developerResourceDeleteName ||
        state.developerResourceSaving;
    }
  }

  async function confirmDeleteDeveloperResource() {
    if (state.developerResourceLoading || state.developerResourceSaving || !state.developerResourceDeleteId ||
        state.developerResourceDeleteConfirm !== state.developerResourceDeleteName) {
      return;
    }

    const type = activeType();
    const context = captureModal();
    const resourceId = state.developerResourceDeleteId;
    state.developerResourceSaving = true;
    renderApp();

    try {
      await removeDeveloperResource(
        type,
        resourceId,
        context.accountId
      );
      if (!isCurrentModal(context)) {
        await refreshAfterAbandonedMutation(context);
        return;
      }
      resetResourceModal();
      context.modal = "";
      await loadDeveloperResources({ preserveModal: true });
      if (isCurrentModal(context)) {
        state.developerResourceNotice = "资源已删除";
      }
    } catch (error) {
      if (isCurrentModal(context)) {
        state.developerResourceNotice = error.message;
      }
    } finally {
      if (isCurrentModal(context)) {
        state.developerResourceSaving = false;
        renderApp();
      }
    }
  }

  function reloadWorkerTemplates() {
    loadTemplatesFromStorage();
    state.workerTemplateNotice = "模板库已重载";
    renderApp();
  }

  function openWorkerTemplateModal() {
    state.workerTemplateModal = "create";
    state.workerTemplateNotice = "";
    renderApp();
  }

  function closeWorkerTemplateModal() {
    state.workerTemplateModal = "";
    renderApp();
  }

  function submitWorkerTemplate(event) {
    event.preventDefault();
    const formData = readForm("#template-create-form");
    const name = String(formData.get("name") || "").trim();
    const script = String(formData.get("script") || "").trimEnd();

    if (!name || !script.trim()) {
      state.workerTemplateNotice = "模板名称和脚本内容不能为空";
      renderApp();
      return;
    }

    state.workerTemplates = [
      {
        id: `custom-${Date.now()}`,
        name,
        category: String(formData.get("category") || "自定义").trim() || "自定义",
        description: String(formData.get("description") || "").trim(),
        script,
        custom: true,
      },
      ...state.workerTemplates,
    ];
    saveTemplatesToStorage();
    state.workerTemplateModal = "";
    state.workerTemplateNotice = "模板已保存";
    renderApp();
  }

  function deleteWorkerTemplate(templateId) {
    if (!templateId || builtinTemplateIds.has(templateId)) {
      return;
    }

    if (!window.confirm("确定要删除这个模板吗？")) {
      return;
    }

    state.workerTemplates = state.workerTemplates.filter(
      (template) => template.id !== templateId
    );
    saveTemplatesToStorage();
    state.workerTemplateNotice = "模板已删除";
    renderApp();
  }

  async function useWorkerTemplate(templateId) {
    const template = allTemplates().find((item) => item.id === templateId);

    if (!template) {
      state.workerTemplateNotice = "模板不存在";
      renderApp();
      return;
    }

    state.mainSection = "workers";
    state.view = "domains";
    state.workersModal = "create";
    state.workersCreateName = "";
    state.workersScriptDraft = null;
    state.workersScript = template.script;
    state.workersNotice = `已载入模板：${template.name}`;
    renderApp();
  }

  async function createWorkerFromTemplate(templateId) {
    if (state.selectingCloudflareAccount ||
        (templateCreation && isAccountContextCurrent(templateCreation))) return;

    const template = allTemplates().find((item) => item.id === templateId);

    if (!template) {
      state.workerTemplateNotice = "模板不存在";
      renderApp();
      return;
    }

    const name = window.prompt("请输入 Worker 名称（小写字母、数字和连字符）");

    if (!name) {
      return;
    }

    const context = {
      ...captureAccountContext(),
      viewGeneration: state.zoneViewGeneration,
      section: activeType(),
    };
    templateCreation = context;
    const isCurrent = () => templateCreation === context && isAccountContextCurrent(context) &&
      context.viewGeneration === state.zoneViewGeneration && context.section === activeType();
    state.workerTemplateNotice = "正在创建 Worker...";
    renderApp();

    try {
      await createWorker({ name: name.trim().toLowerCase(), script: template.script });
      if (!isCurrent()) return;
      state.workerTemplateNotice = `Worker "${name}" 已创建`;
    } catch (error) {
      if (isCurrent()) state.workerTemplateNotice = error.message;
    } finally {
      if (isCurrent()) renderApp();
      if (templateCreation === context) templateCreation = null;
    }
  }

  return {
    changeDeveloperResourceAccount,
    closeDeveloperResourceModal,
    closeDeveloperResourceDetail,
    closeWorkerTemplateModal,
    confirmDeleteDeveloperResource,
    createWorkerFromTemplate,
    deleteKvValue,
    deleteR2Object,
    deleteWorkerTemplate,
    ensureDeveloperResourcesLoaded,
    loadDeveloperResources,
    loadMoreKvKeys,
    openDeveloperResourceCreateModal,
    openDeveloperResourceDetail,
    openWorkerTemplateModal,
    loadTunnelToken,
    readKvValue,
    reloadWorkerTemplates,
    requestDeleteDeveloperResource,
    submitDeveloperResource,
    submitD1Query,
    submitKvValue,
    submitPagesBuildConfig,
    submitR2Object,
    submitTunnelConfiguration,
    submitWorkerTemplate,
    updateDeveloperResourceDeleteConfirm,
    useWorkerTemplate,
  };
}
