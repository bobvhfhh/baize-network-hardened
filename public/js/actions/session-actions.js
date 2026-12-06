import {
  ApiUnavailableError,
  createCloudflareAccount,
  createSetupAdmin,
  createSetupCloudflareAccounts,
  fetchSetupSecret,
  fetchSessionStatus,
  loginPanel,
  logoutCloudflareAccount,
  setCloudflareAccountId,
  setCsrfToken,
  switchCloudflareAccount,
} from "../api.js";
import { createCloudflareAccountDraft, resetCloudflareAccountData, resetSessionState, state } from "../state.js";

function readConnectForm() {
  const form = document.querySelector("#cloudflare-connect-form");

  if (!form) {
    return { auth: "", password: "", user: "" };
  }

  const formData = new FormData(form);

  return {
    auth: String(formData.get("auth") || "").trim(),
    cloudflareAccountId: String(formData.get("cloudflareAccountId") || "").trim(),
    password: String(formData.get("password") || ""),
    user: String(formData.get("user") || "").trim(),
  };
}

function readSetupLoginForm() {
  const form = document.querySelector("#setup-session-login-form");

  if (!form) {
    return { auth: "", password: "", user: "" };
  }

  const formData = new FormData(form);

  return {
    auth: String(formData.get("auth") || "").trim(),
    password: String(formData.get("password") || ""),
    user: String(formData.get("user") || "").trim(),
  };
}

function readCloudflareAccountForm() {
  const form = document.querySelector("#cloudflare-account-create-form");

  if (!form) {
    return createCloudflareAccountDraft("");
  }

  const formData = new FormData(form);
  const cfApiKey = String(formData.get("cfApiKey") || "").trim();
  const cfEmail = String(formData.get("cfEmail") || "").trim();

  return {
    apiToken: String(formData.get("apiToken") || "").trim(),
    authType: String(formData.get("authType") || (cfApiKey || cfEmail ? "global_api_key" : "api_token")),
    cfApiKey,
    cfEmail,
    cloudflareName: String(formData.get("cloudflareName") || "").trim(),
  };
}

function restoreCloudflareAccountForm(account = {}) {
  const form = document.querySelector("#cloudflare-account-create-form");

  if (!form) {
    return;
  }

  const values = {
    apiToken: account.apiToken || "",
    authType: account.authType || "api_token",
    cfApiKey: account.cfApiKey || "",
    cfEmail: account.cfEmail || "",
    cloudflareName: account.cloudflareName || "",
  };

  for (const [name, value] of Object.entries(values)) {
    const field = form.querySelector(`[name="${name}"]`);

    if (field) {
      field.value = value;
    }
  }

  syncCredentialFields(form);
}

function syncCredentialFields(scope, { clearInactive = true } = {}) {
  const authType = scope.querySelector('[name="authType"]')?.value || "api_token";

  for (const group of scope.querySelectorAll?.("[data-cf-mode]") || []) {
    const active = group.dataset.cfMode === authType;
    group.hidden = !active;

    for (const input of group.querySelectorAll("input")) {
      input.disabled = !active || state.cloudflareAccountSaving || state.setupSubmitting;

      if (!active && clearInactive) {
        input.value = "";
      }
    }
  }
}

function isCompleteCloudflareAccount(account) {
  return account.authType === "api_token"
    ? Boolean(account.apiToken && !account.cfApiKey)
    : account.authType === "global_api_key" && Boolean(account.cfEmail && account.cfApiKey && !account.apiToken);
}

function readAdminSetupForm() {
  const form = document.querySelector("#panel-setup-form");

  if (!form) {
    return {
      cfApiKey: "",
      cfEmail: "",
      cloudflareName: "",
      confirmPassword: "",
      password: "",
      setupToken: state.setupToken,
      totpCode: "",
      totpSecret: state.setupSecret,
      username: "",
    };
  }

  const formData = new FormData(form);

  return {
    confirmPassword: String(formData.get("confirmPassword") || ""),
    password: String(formData.get("password") || ""),
    setupToken: String(formData.get("setupToken") || state.setupToken || "").trim(),
    totpCode: String(formData.get("totpCode") || "").trim(),
    totpSecret: String(formData.get("totpSecret") || state.setupSecret || "").trim(),
    username: String(formData.get("username") || "").trim(),
  };
}

function restoreAdminSetupForm(setup = {}) {
  const form = document.querySelector("#panel-setup-form");

  if (!form) {
    return;
  }

  const values = {
    confirmPassword: setup.confirmPassword || "",
    password: setup.password || "",
    setupToken: setup.setupToken || state.setupToken || "",
    username: setup.username || "",
  };

  for (const [name, value] of Object.entries(values)) {
    const field = form.querySelector(`[name="${name}"]`);

    if (field) {
      field.value = value;
    }
  }
}

function readCloudflareAccountsForm() {
  const rows = [...document.querySelectorAll("[data-cf-account-row]")];

  return rows
    .map((row) => ({
      apiToken: String(row.querySelector('[name="apiToken"]')?.value || "").trim(),
      authType: String(row.querySelector('[name="authType"]')?.value || "api_token"),
      cfApiKey: String(row.querySelector('[name="cfApiKey"]')?.value || "").trim(),
      cfEmail: String(row.querySelector('[name="cfEmail"]')?.value || "").trim(),
      cloudflareName: String(row.querySelector('[name="cloudflareName"]')?.value || "").trim(),
    }))
    .filter((account) => account.apiToken || account.cfApiKey || account.cfEmail);
}

function readAllCloudflareAccountRows() {
  const rows = [...document.querySelectorAll("[data-cf-account-row]")];

  return rows.map((row) => ({
    apiToken: String(row.querySelector('[name="apiToken"]')?.value || "").trim(),
    authType: String(row.querySelector('[name="authType"]')?.value || "api_token"),
    cfApiKey: String(row.querySelector('[name="cfApiKey"]')?.value || "").trim(),
    cfEmail: String(row.querySelector('[name="cfEmail"]')?.value || "").trim(),
    cloudflareName: String(row.querySelector('[name="cloudflareName"]')?.value || "").trim(),
  }));
}

function applySession(session) {
  const accountId = session.authenticated ? session.activeCloudflareAccount?.id || "" : "";
  const nextCsrfToken = session.csrfToken || "";

  if (!session.authenticated || accountId !== state.activeCloudflareAccountId || nextCsrfToken !== state.csrfToken) {
    resetCloudflareAccountData();
  }

  state.sessionAuthenticated = Boolean(session.authenticated);
  state.sessionHasServerCredentials = Boolean(session.hasCredentials);
  state.loginRequired = Boolean(session.loginRequired);
  state.setupRequired = Boolean(session.setupRequired);
  state.cloudflareAccounts = Array.isArray(session.accounts) ? session.accounts : [];
  state.activeCloudflareAccount = session.authenticated ? session.activeCloudflareAccount || null : null;
  state.activeCloudflareAccountId = accountId;
  state.sessionEmail = session.email || session.activeCloudflareAccount?.email || "";
  state.sessionExpiresAt = session.expiresAt || "";
  state.sessionSource = session.source || "";
  state.csrfToken = nextCsrfToken;
  setCsrfToken(state.csrfToken);
  setCloudflareAccountId(accountId);
  state.setupStep = session.setupState?.panelUserRequired ? "admin" : "cloudflare";
}

async function ensureSetupSecret({ force = false, isCurrent = () => true } = {}) {
  if (
    !state.setupRequired ||
    state.setupStep !== "admin" ||
    (state.setupSecret && !force) ||
    state.setupLoadingSecret ||
    !state.setupToken
  ) {
    return;
  }

  state.setupLoadingSecret = true;
  state.sessionError = "";
  renderAppRef?.();

  try {
    const secret = await fetchSetupSecret(state.setupToken);
    if (!isCurrent()) return;
    state.setupSecret = secret.secret || "";
    state.setupOtpAuthUrl = secret.otpauthUrl || "";
  } catch (error) {
    if (!isCurrent()) return;
    state.sessionError = error.message;
  } finally {
    if (isCurrent()) {
      state.setupLoadingSecret = false;
      renderAppRef?.();
    }
  }
}

let renderAppRef = null;

export function createSessionActions({ loadZones, renderApp }) {
  renderAppRef = renderApp;
  let sessionRequestId = 0;
  let loggingOut = false;

  function mutationPending() {
    return loggingOut || state.connectingSession || state.selectingCloudflareAccount ||
      state.cloudflareAccountSaving || state.setupSubmitting || state.setupLoginSubmitting || state.setupLoadingSecret;
  }

  function beginSessionRequest() {
    state.checkingSession = false;
    state.setupLoadingSecret = false;
    return ++sessionRequestId;
  }

  function isCurrent(requestId) {
    return requestId === sessionRequestId && !loggingOut;
  }

  async function checkSession() {
    if (mutationPending()) return;
    const requestId = beginSessionRequest();
    state.checkingSession = true;
    state.sessionError = "";
    renderApp();

    try {
      const session = await fetchSessionStatus();
      if (!isCurrent(requestId)) return;
      applySession(session);

      if (session.setupRequired) {
        state.connected = false;
        state.setupStep = session.setupState?.panelUserRequired ? "admin" : "cloudflare";
        await ensureSetupSecret({ isCurrent: () => isCurrent(requestId) });
        return;
      }

      if (session.authenticated || (session.hasCredentials && !session.loginRequired)) {
        state.connected = true;
        await loadZones({ throwOnError: false });
      } else {
        state.connected = false;
      }
    } catch (error) {
      if (!isCurrent(requestId)) return;
      if (!(error instanceof ApiUnavailableError)) {
        state.sessionError = error.message;
      }
    } finally {
      if (isCurrent(requestId)) {
        state.checkingSession = false;
        renderApp();
      }
    }
  }

  async function connectSession(event) {
    event?.preventDefault();
    if (mutationPending()) return;

    const credentials = readConnectForm();

    if (!credentials.user || !credentials.password || !credentials.auth) {
      state.sessionError = "请输入用户名、密码和 2FA 验证码。";
      renderApp();
      return;
    }

    const requestId = beginSessionRequest();
    state.connectingSession = true;
    state.sessionError = "";
    renderApp();

    try {
      await loginPanel(credentials);
      if (!isCurrent(requestId)) return;
      const session = await fetchSessionStatus();
      if (!isCurrent(requestId)) return;

      if (!session.authenticated) {
        throw new Error("浏览器未能保存登录 Cookie，请允许本站 Cookie 后重新登录。");
      }

      state.connected = true;
      applySession(session);
      state.mainSection = "domain";
      await loadZones({ throwOnError: true });
    } catch (error) {
      if (!isCurrent(requestId)) return;
      state.connected = false;
      state.zoneError = "";
      state.sessionError = error.message;
    } finally {
      if (isCurrent(requestId)) {
        state.connectingSession = false;
        renderApp();
      }
    }
  }

  async function refreshSetupSecret() {
    if (mutationPending() || state.setupLoadingSecret) return;
    const setup = readAdminSetupForm();
    state.setupToken = setup.setupToken;

    if (!state.setupToken) {
      state.sessionError = "请输入容器启动日志中的初始化口令后再生成 2FA 登录密钥。";
      renderApp();
      return;
    }

    const requestId = beginSessionRequest();
    state.setupSecret = "";
    state.setupOtpAuthUrl = "";
    await ensureSetupSecret({ force: true, isCurrent: () => isCurrent(requestId) });
    if (isCurrent(requestId)) restoreAdminSetupForm(setup);
  }

  async function completeSetup(event) {
    event?.preventDefault();
    if (mutationPending()) return;

    const setup = readAdminSetupForm();
    state.setupToken = setup.setupToken;

    if (!setup.setupToken) {
      state.sessionError = "请输入容器启动日志中的初始化口令。";
      renderApp();
      return;
    }

    if (!setup.username || !setup.password || !setup.confirmPassword) {
      state.sessionError = "请输入管理员用户名和两次密码。";
      renderApp();
      return;
    }

    if (setup.password !== setup.confirmPassword) {
      state.sessionError = "两次输入的管理员密码不一致。";
      renderApp();
      return;
    }

    if (!setup.totpSecret || !/^\d{6}$/.test(setup.totpCode)) {
      state.sessionError = "请先创建 2FA 登录密钥，并输入当前 6 位验证码。";
      renderApp();
      return;
    }

    const requestId = beginSessionRequest();
    state.setupSubmitting = true;
    state.sessionError = "";
    renderApp();

    try {
      await createSetupAdmin({
        password: setup.password,
        setupToken: setup.setupToken,
        totpCode: setup.totpCode,
        totpSecret: setup.totpSecret,
        username: setup.username,
      });
      if (!isCurrent(requestId)) return;

      const persistedSession = await fetchSessionStatus();
      if (!isCurrent(requestId)) return;

      applySession(persistedSession);
      if (!persistedSession.authenticated) {
        state.setupRequired = true;
        state.setupStep = "cloudflare";
        state.setupSecret = "";
        state.setupOtpAuthUrl = "";
        throw new Error("管理员已创建，但浏览器未能保存登录 Cookie，请在第二步恢复管理员会话。");
      }

      state.setupRequired = true;
      state.setupStep = "cloudflare";
      state.setupSecret = "";
      state.setupOtpAuthUrl = "";
      state.connected = false;
    } catch (error) {
      if (!isCurrent(requestId)) return;
      state.connected = false;
      state.zoneError = "";
      state.sessionError = error.message;
    } finally {
      if (isCurrent(requestId)) {
        state.setupSubmitting = false;
        renderApp();
      }
    }
  }

  async function completeCloudflareSetup(event) {
    event?.preventDefault();
    if (mutationPending()) return;

    const accounts = readCloudflareAccountsForm();
    state.setupCloudflareAccounts = readAllCloudflareAccountRows();

    if (!accounts.length) {
      state.sessionError = "请至少添加一个 Cloudflare 账号。";
      renderApp();
      return;
    }

    const hasIncompleteAccount = accounts.some((account) => !isCompleteCloudflareAccount(account));

    if (hasIncompleteAccount) {
      state.sessionError = "Token 账号需填写 API Token；Global API Key 账号需填写邮箱和 Key。两种凭据不能同时提交。";
      renderApp();
      return;
    }

    if (!state.sessionAuthenticated) {
      state.sessionError = "请先恢复管理员会话后再保存 Cloudflare 账号。";
      renderApp();
      return;
    }

    const requestId = beginSessionRequest();
    state.setupSubmitting = true;
    state.sessionError = "";
    renderApp();

    try {
      const session = await createSetupCloudflareAccounts({ accounts });
      if (!isCurrent(requestId)) return;

      applySession(session);
      state.setupCloudflareAccounts = [createCloudflareAccountDraft()];
      state.setupRequired = false;
      state.setupStep = "done";
      state.connected = true;
      state.mainSection = "domain";
      await loadZones({ throwOnError: true });
    } catch (error) {
      if (!isCurrent(requestId)) return;
      state.connected = false;
      state.zoneError = "";
      state.sessionError = error.message;
    } finally {
      if (isCurrent(requestId)) {
        state.setupSubmitting = false;
        renderApp();
      }
    }
  }

  async function recoverSetupSession(event) {
    event?.preventDefault();
    if (mutationPending()) return;

    const credentials = readSetupLoginForm();

    if (!credentials.user || !credentials.password || !credentials.auth) {
      state.sessionError = "请输入管理员用户名、密码和 2FA 验证码。";
      renderApp();
      return;
    }

    const requestId = beginSessionRequest();
    state.setupLoginSubmitting = true;
    state.sessionError = "";
    renderApp();

    try {
      await loginPanel(credentials);
      if (!isCurrent(requestId)) return;
      const session = await fetchSessionStatus();
      if (!isCurrent(requestId)) return;

      if (!session.authenticated) {
        throw new Error("浏览器未能保存登录 Cookie，请确认使用当前访问地址并允许本站 Cookie。");
      }

      applySession(session);
      state.connected = false;
      state.setupRequired = true;
      state.setupStep = "cloudflare";
    } catch (error) {
      if (!isCurrent(requestId)) return;
      state.connected = false;
      state.zoneError = "";
      state.sessionError = error.message;
    } finally {
      if (isCurrent(requestId)) {
        state.setupLoginSubmitting = false;
        renderApp();
      }
    }
  }

  function addSetupCloudflareAccount() {
    if (state.setupCloudflareAccounts.length >= 10) {
      state.sessionError = "首次初始化最多一次添加 10 个 Cloudflare 账号。";
      renderApp();
      return;
    }

    const currentRows = readAllCloudflareAccountRows();
    state.setupCloudflareAccounts = [
      ...(currentRows.length ? currentRows : state.setupCloudflareAccounts),
      createCloudflareAccountDraft(`账号 ${(currentRows.length || state.setupCloudflareAccounts.length) + 1}`),
    ];
    state.sessionError = "";
    renderApp();
  }

  function removeSetupCloudflareAccount(index) {
    if (state.setupCloudflareAccounts.length <= 1) {
      return;
    }

    const currentRows = readAllCloudflareAccountRows();
    state.setupCloudflareAccounts = (currentRows.length ? currentRows : state.setupCloudflareAccounts).filter(
      (_, itemIndex) => itemIndex !== index
    );
    renderApp();
  }

  function changeCloudflareCredentialType(event) {
    const scope = event?.target?.closest("[data-cf-credentials]");

    if (scope) {
      syncCredentialFields(scope);
    }
  }

  async function changeCloudflareAccount(event) {
    const accountId = String(event?.target?.value || "").trim();

    if (mutationPending() || !accountId || accountId === state.activeCloudflareAccountId) {
      return;
    }

    const requestId = beginSessionRequest();
    resetCloudflareAccountData();
    state.selectingCloudflareAccount = true;
    state.sessionError = "";
    renderApp();

    try {
      const session = await switchCloudflareAccount(accountId);
      if (!isCurrent(requestId)) return;
      applySession(session);
      resetCloudflareAccountData();
      state.connected = true;
      state.selectingCloudflareAccount = false;
      await loadZones({ throwOnError: true });
    } catch (error) {
      if (!isCurrent(requestId)) return;
      state.loadingZones = false;
      state.sessionError = error.message;
    } finally {
      if (isCurrent(requestId)) {
        state.selectingCloudflareAccount = false;
        renderApp();
      }
    }
  }

  function openCloudflareAccountDialog() {
    if (mutationPending()) return;
    state.cloudflareAccountDialogOpen = true;
    state.cloudflareAccountError = "";
    renderApp();
  }

  function closeCloudflareAccountDialog() {
    if (state.cloudflareAccountSaving) {
      return;
    }

    state.cloudflareAccountDialogOpen = false;
    state.cloudflareAccountError = "";
    renderApp();
  }

  async function submitCloudflareAccount(event) {
    event?.preventDefault();
    if (mutationPending()) return;

    const account = readCloudflareAccountForm();

    if (!isCompleteCloudflareAccount(account)) {
      state.cloudflareAccountError = "Token 账号需填写 API Token；Global API Key 账号需填写邮箱和 Key。两种凭据不能同时提交。";
      renderApp();
      restoreCloudflareAccountForm(account);
      return;
    }

    const requestId = beginSessionRequest();
    resetCloudflareAccountData();
    state.selectingCloudflareAccount = true;
    state.cloudflareAccountSaving = true;
    state.cloudflareAccountError = "";
    renderApp();
    restoreCloudflareAccountForm(account);

    try {
      const session = await createCloudflareAccount(account);
      if (!isCurrent(requestId)) return;

      applySession(session);
      state.cloudflareAccountDialogOpen = false;
      state.cloudflareAccountError = "";
      state.connected = true;
      resetCloudflareAccountData();
      state.selectingCloudflareAccount = false;
      await loadZones({ throwOnError: false });
    } catch (error) {
      if (!isCurrent(requestId)) return;
      state.loadingZones = false;
      state.cloudflareAccountError = error.message;
      renderApp();
      restoreCloudflareAccountForm(account);
    } finally {
      if (isCurrent(requestId)) {
        state.selectingCloudflareAccount = false;
        state.cloudflareAccountSaving = false;
        renderApp();

        if (state.cloudflareAccountDialogOpen && state.cloudflareAccountError) {
          restoreCloudflareAccountForm(account);
        }
      }
    }
  }

  async function logoutSession() {
    if (loggingOut) return;
    ++sessionRequestId;
    loggingOut = true;
    const pendingLogout = logoutCloudflareAccount();
    resetSessionState();
    history.replaceState(null, "", location.pathname);
    renderApp();

    try {
      await pendingLogout;
    } catch {
      // Local state should still be cleared if the network request fails.
    } finally {
      loggingOut = false;
    }
  }

  return {
    changeCloudflareAccount,
    changeCloudflareCredentialType,
    checkSession,
    addSetupCloudflareAccount,
    closeCloudflareAccountDialog,
    completeCloudflareSetup,
    completeSetup,
    connectSession,
    logoutSession,
    openCloudflareAccountDialog,
    removeSetupCloudflareAccount,
    recoverSetupSession,
    refreshSetupSecret,
    submitCloudflareAccount,
  };
}
