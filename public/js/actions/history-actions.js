import { clearOperationHistory, fetchOperationHistory } from "../api.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { state } from "../state.js";

function historyQuery() {
  return {
    limit: state.operationHistoryLimit,
    module: state.operationHistoryModule,
    status: state.operationHistoryStatus,
  };
}

function applyHistoryPayload(payload = {}) {
  state.operationHistory = Array.isArray(payload.entries) ? payload.entries : [];
  state.operationHistoryFilters = {
    modules: Array.isArray(payload.filters?.modules) ? payload.filters.modules : [],
    statuses: Array.isArray(payload.filters?.statuses) ? payload.filters.statuses : [],
  };
}

function captureView() {
  return { ...captureAccountContext(), viewGeneration: state.zoneViewGeneration };
}

function isCurrentView(context) {
  return isAccountContextCurrent(context) && context.viewGeneration === state.zoneViewGeneration;
}

export function createHistoryActions({ renderApp }) {
  let pendingOperation = null;

  function isCurrent(context) {
    return pendingOperation === context && isCurrentView(context);
  }

  function isWriting() {
    return pendingOperation?.write && isCurrent(pendingOperation);
  }

  function beginOperation(write = false) {
    const context = { ...captureView(), query: historyQuery(), write };
    pendingOperation = context;
    state.operationHistoryLoading = true;
    state.operationHistoryNotice = "";
    renderApp();
    return context;
  }

  function finishOperation(context) {
    if (isCurrent(context)) {
      pendingOperation = null;
      state.operationHistoryLoading = false;
      renderApp();
    }
  }

  async function loadOperationHistory() {
    if (isWriting() || state.selectingCloudflareAccount) return;
    const context = beginOperation();

    try {
      const payload = await fetchOperationHistory(context.query);
      if (isCurrent(context)) applyHistoryPayload(payload);
    } catch (error) {
      if (isCurrent(context)) state.operationHistoryNotice = error.message;
    } finally {
      finishOperation(context);
    }
  }

  async function ensureOperationHistoryLoaded() {
    if (state.view !== "domains" || state.mainSection !== "history") {
      return;
    }

    await loadOperationHistory();
  }

  async function changeOperationHistoryFilter(event) {
    if (isWriting() || state.selectingCloudflareAccount) return;
    const field = event.target.dataset.historyFilter;
    const value = String(event.target.value || "");

    if (field === "module") {
      state.operationHistoryModule = value;
    } else if (field === "status") {
      state.operationHistoryStatus = value;
    } else if (field === "limit") {
      state.operationHistoryLimit = value;
    }

    await loadOperationHistory();
  }

  async function clearOperationHistoryAction() {
    if ((pendingOperation && isCurrent(pendingOperation)) || state.selectingCloudflareAccount) return;
    const context = beginOperation(true);

    try {
      const result = await clearOperationHistory();
      if (!isCurrent(context)) return;
      applyHistoryPayload();
      state.operationHistoryNotice = `已清空 ${result.deleted || 0} 条操作记录`;
      const payload = await fetchOperationHistory(context.query);
      if (isCurrent(context)) applyHistoryPayload(payload);
    } catch (error) {
      if (isCurrent(context)) state.operationHistoryNotice = error.message;
    } finally {
      finishOperation(context);
    }
  }

  return {
    changeOperationHistoryFilter,
    clearOperationHistory: clearOperationHistoryAction,
    ensureOperationHistoryLoaded,
    loadOperationHistory,
  };
}
