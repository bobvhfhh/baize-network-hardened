import { AsyncLocalStorage } from "node:async_hooks";

import { HttpError } from "../../lib/http-error.js";
import { hasCloudflareCredentials, normalizeCloudflareCredentials } from "../cloudflare-credentials.js";

const missingCredentialMessage =
  "缺少 Cloudflare 凭据。请在面板中保存限定权限的 API Token，或兼容的 Global API Key 账号。";

export class CloudflareClient {
  constructor({ apiBaseUrl, apiToken = "", authType, email = "", globalApiKey = "", requestTimeoutMs, fetchImpl = fetch }) {
    this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, "");
    this.setCredentials({ apiToken, authType, email, globalApiKey });
    this.requestTimeoutMs = requestTimeoutMs;
    this.fetchImpl = fetchImpl;
    this.credentialContext = new AsyncLocalStorage();
  }

  setCredentials(credentials) {
    this.baseCredentials = normalizeCloudflareCredentials(credentials);
  }

  getBaseCredentials() {
    return { ...this.baseCredentials };
  }

  hasBaseCredentials() {
    return hasCloudflareCredentials(this.getBaseCredentials());
  }

  getCredentials() {
    const scopedCredentials = this.credentialContext.getStore();

    if (scopedCredentials) {
      return scopedCredentials;
    }

    return this.getBaseCredentials();
  }

  withCredentials(credentials, callback) {
    if (!credentials) {
      return callback();
    }

    return this.credentialContext.run(
      normalizeCloudflareCredentials(credentials),
      callback
    );
  }

  hasCredentials() {
    return hasCloudflareCredentials(this.getCredentials());
  }

  async get(path, searchParams = {}) {
    return this.send("GET", path, { searchParams });
  }

  async post(path, body = {}) {
    return this.send("POST", path, { body });
  }

  async patch(path, body = {}) {
    return this.send("PATCH", path, { body });
  }

  async put(path, body = {}) {
    return this.send("PUT", path, { body });
  }

  async delete(path) {
    return this.send("DELETE", path);
  }

  async deleteAny(path) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const response = await this.request(this.makeUrl(path), {
      method: "DELETE",
      serializeJson: false,
    });

    if (!response.ok) {
      throw new HttpError(
        response.status,
        await this.readErrorMessage(response, `Cloudflare API 请求失败 (${response.status})`)
      );
    }

    const payload = await response.json().catch(() => null);

    if (payload && payload.success === false) {
      const cloudflareMessage =
        payload.errors
          ?.map((item) => item.message)
          .filter(Boolean)
          .join("；") || `Cloudflare API 请求失败 (${response.status})`;

      throw new HttpError(response.status, this.credentialSafeMessage(cloudflareMessage));
    }

    return payload || { success: true };
  }

  async getText(path, searchParams = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const url = this.makeUrl(path, searchParams);
    const response = await this.request(url, {
      method: "GET",
      headers: { Accept: "*/*" },
      serializeJson: false,
    });

    if (!response.ok) {
      throw new HttpError(
        response.status,
        await this.readErrorMessage(response, `Cloudflare API 请求失败 (${response.status})`)
      );
    }

    return response.text();
  }

  async putMultipart(path, formData) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const response = await this.request(this.makeUrl(path), {
      method: "PUT",
      body: formData,
      serializeJson: false,
    });
    const payload = await response.json().catch(() => null);

    if (!response.ok || !payload?.success) {
      const cloudflareMessage =
        payload?.errors
          ?.map((item) => item.message)
          .filter(Boolean)
          .join("；") || `Cloudflare API 请求失败 (${response.status})`;

      throw new HttpError(response.status, this.credentialSafeMessage(cloudflareMessage));
    }

    return payload;
  }

  async getRaw(path, searchParams = {}, headers = {}) {
    return this.sendRaw("GET", path, { searchParams, headers });
  }

  async postRaw(path, body, headers = {}) {
    return this.sendRaw("POST", path, { body, headers });
  }

  async putRaw(path, body, headers = {}) {
    return this.sendRaw("PUT", path, { body, headers });
  }

  async sendRaw(method, path, { searchParams = {}, body, headers = {} } = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const response = await this.request(this.makeUrl(path, searchParams), {
      method,
      body,
      headers,
      serializeJson: false,
    });

    if (!response.ok) {
      throw new HttpError(
        response.status,
        await this.readErrorMessage(response, `Cloudflare API 请求失败 (${response.status})`)
      );
    }

    return response;
  }

  async graphql(query, variables = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const url = new URL("graphql", `${this.apiBaseUrl}/`);
    const response = await this.request(url, {
      method: "POST",
      body: { query, variables },
    });
    const payload = await response.json().catch(() => null);

    if (!response.ok || payload?.errors?.length) {
      const cloudflareMessage =
        payload?.errors
          ?.map((item) => item.message)
          .filter(Boolean)
          .join("；") || `Cloudflare GraphQL 请求失败 (${response.status})`;

      throw new HttpError(response.ok ? 502 : response.status, this.credentialSafeMessage(cloudflareMessage));
    }

    return payload?.data || {};
  }

  async send(method, path, { searchParams = {}, body } = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const url = this.makeUrl(path, searchParams);

    const response = await this.request(url, { method, body });
    const payload = await response.json().catch(() => null);

    if (response.ok && response.status === 204 && !payload) {
      return { success: true, result: null };
    }

    if (!response.ok || !payload?.success) {
      const cloudflareMessage =
        payload?.errors
          ?.map((item) => item.message)
          .filter(Boolean)
          .join("；") || `Cloudflare API 请求失败 (${response.status})`;

      throw new HttpError(response.status, this.credentialSafeMessage(cloudflareMessage));
    }

    return payload;
  }

  makeUrl(path, searchParams = {}) {
    const url = new URL(path.replace(/^\/+/, ""), `${this.apiBaseUrl}/`);

    for (const [key, value] of Object.entries(searchParams)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    return url;
  }

  async readErrorMessage(response, fallbackMessage) {
    const payload = await response
      .clone()
      .json()
      .catch(() => null);

    if (payload?.errors?.length) {
      const cloudflareMessage = payload.errors
        .map((item) => item.message)
        .filter(Boolean)
        .join("；");

      if (cloudflareMessage) {
        return this.credentialSafeMessage(cloudflareMessage);
      }
    }

    const text = await response.text().catch(() => "");
    return this.credentialSafeMessage(text.trim() || fallbackMessage);
  }

  credentialSafeMessage(message) {
    const { apiToken, globalApiKey } = this.getCredentials();
    let safeMessage = String(message || "");

    for (const secret of [apiToken, globalApiKey]) {
      if (secret) {
        safeMessage = safeMessage.split(secret).join("[redacted]");
      }
    }

    return safeMessage;
  }

  async request(url, { method = "GET", body, headers = {}, serializeJson = true } = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    if (new URL(url).origin !== new URL(this.apiBaseUrl).origin) {
      throw new HttpError(400, "Cloudflare API 请求地址超出配置的来源。");
    }

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), this.requestTimeoutMs);

    try {
      const credentials = this.getCredentials();
      const requestHeaders = new Headers(headers);
      requestHeaders.delete("Authorization");
      requestHeaders.delete("X-Auth-Email");
      requestHeaders.delete("X-Auth-Key");

      if (credentials.authType === "api_token") {
        requestHeaders.set("Authorization", `Bearer ${credentials.apiToken}`);
      } else {
        requestHeaders.set("X-Auth-Email", credentials.email);
        requestHeaders.set("X-Auth-Key", credentials.globalApiKey);
      }

      if (serializeJson && body !== undefined && !requestHeaders.has("Content-Type")) {
        requestHeaders.set("Content-Type", "application/json");
      }

      const requestOptions = {
        method,
        headers: requestHeaders,
        redirect: "error",
        signal: abortController.signal,
      };

      if (body !== undefined) {
        requestOptions.body = serializeJson ? JSON.stringify(body) : body;
      }

      return await this.fetchImpl(url, requestOptions);
    } catch (cause) {
      throw new HttpError(
        cause.name === "AbortError" ? 504 : 502,
        cause.name === "AbortError"
          ? "Cloudflare API 请求超时，请稍后重试。"
          : "无法连接 Cloudflare API，请检查网络或 API 地址。"
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
