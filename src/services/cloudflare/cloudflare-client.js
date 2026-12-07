import { AsyncLocalStorage } from "node:async_hooks";

import { resolveCloudflareEndpoint } from "../../config/cloudflare-endpoint.js";
import { HttpError } from "../../lib/http-error.js";
import { hasCloudflareCredentials, normalizeCloudflareCredentials } from "../cloudflare-credentials.js";

const missingCredentialMessage =
  "缺少 Cloudflare 凭据。请在面板中保存限定权限的 API Token，或兼容的 Global API Key 账号。";
const requestTimeoutMessage = "Cloudflare API 请求超时，请稍后重试。";
const sensitiveWriteFailureMessage = "Cloudflare 拒绝了敏感数据写入或返回了异常响应。";

async function readJsonResponse(response) {
  const text = await readResponseText(response);

  if (!text.trim()) {
    return { payload: null, empty: true };
  }

  try {
    return { payload: JSON.parse(text), empty: false };
  } catch {
    return { payload: null, empty: false };
  }
}

function upstreamFailureStatus(response) {
  return response.ok ? 502 : response.status;
}

async function readWriteResponse(response, sensitive) {
  const safeError = () => new HttpError(upstreamFailureStatus(response), sensitiveWriteFailureMessage);
  if (sensitive && !response.ok) {
    await response.body?.cancel().catch(() => {});
    throw safeError();
  }
  const result = await readJsonResponse(response);
  if (sensitive && !(response.status === 204 && result.empty) && result.payload?.success !== true) {
    throw safeError();
  }
  return result;
}

function payloadErrorMessage(payload) {
  return Array.isArray(payload?.errors)
    ? payload.errors
      .map((item) => typeof item?.message === "string" ? item.message : "")
      .filter(Boolean)
      .join("；")
    : "";
}

async function readResponseText(response) {
  try {
    return await response.text();
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    throw new HttpError(502, "Cloudflare API 响应读取失败。");
  }
}

export class CloudflareClient {
  constructor({ apiBaseUrl, endpointMode, apiToken = "", authType, email = "", globalApiKey = "", requestTimeoutMs = 15_000, fetchImpl = fetch }) {
    this.apiBaseUrl = resolveCloudflareEndpoint(apiBaseUrl, endpointMode);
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

  async post(path, body = {}, { sensitive = false } = {}) {
    return this.send("POST", path, { body, sensitive });
  }

  async patch(path, body = {}) {
    return this.send("PATCH", path, { body });
  }

  async put(path, body = {}, { sensitive = false } = {}) {
    return this.send("PUT", path, { body, sensitive });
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

    const { payload, empty } = await readJsonResponse(response);

    if (!empty && payload?.success !== true) {
      const cloudflareMessage =
        payloadErrorMessage(payload) || "Cloudflare API 删除响应格式异常或操作失败。";

      throw new HttpError(upstreamFailureStatus(response), this.credentialSafeMessage(cloudflareMessage));
    }

    return payload || { success: true };
  }

  async getText(path, searchParams = {}, { accept = "*/*" } = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const url = this.makeUrl(path, searchParams);
    const response = await this.request(url, {
      method: "GET",
      headers: { Accept: accept },
      serializeJson: false,
    });

    if (!response.ok) {
      throw new HttpError(
        response.status,
        await this.readErrorMessage(response, `Cloudflare API 请求失败 (${response.status})`)
      );
    }

    if (accept === "application/javascript" && /^multipart\//i.test(response.headers.get("content-type") || "")) {
      await response.body?.cancel().catch(() => {});
      throw new HttpError(502, "该 Worker 返回多文件脚本，当前编辑器仅支持单文件，请使用 Wrangler 等支持多文件的工具处理。");
    }

    return readResponseText(response);
  }

  async putMultipart(path, formData, { sensitive = false } = {}) {
    return this.sendMultipart("PUT", path, formData, sensitive);
  }

  async patchMultipart(path, formData, { sensitive = false } = {}) {
    return this.sendMultipart("PATCH", path, formData, sensitive);
  }

  async sendMultipart(method, path, formData, sensitive = false) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const response = await this.request(this.makeUrl(path), {
      method,
      body: formData,
      serializeJson: false,
    });
    const { payload } = await readWriteResponse(response, sensitive);

    if (!response.ok || payload?.success !== true) {
      const cloudflareMessage =
        payloadErrorMessage(payload) || `Cloudflare API 请求失败 (${response.status})`;

      throw new HttpError(upstreamFailureStatus(response), this.credentialSafeMessage(cloudflareMessage));
    }

    return payload;
  }

  async getRaw(path, searchParams = {}, headers = {}) {
    return this.sendRaw("GET", path, { searchParams, headers });
  }

  async postRaw(path, body, headers = {}) {
    return this.sendRaw("POST", path, { body, headers });
  }

  async putRaw(path, body, headers = {}, { sensitive = false } = {}) {
    return this.sendRaw("PUT", path, { body, headers, sensitive });
  }

  async sendRaw(method, path, { searchParams = {}, body, headers = {}, sensitive = false } = {}) {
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
      if (sensitive) {
        await response.body?.cancel().catch(() => {});
        throw new HttpError(response.status, sensitiveWriteFailureMessage);
      }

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
    const { payload } = await readJsonResponse(response);

    if (!response.ok || !payload?.data || typeof payload.data !== "object" ||
      Array.isArray(payload.data) || (payload.errors != null &&
        (!Array.isArray(payload.errors) || payload.errors.length > 0))) {
      const cloudflareMessage =
        payloadErrorMessage(payload) || `Cloudflare GraphQL 请求失败 (${response.status})`;

      throw new HttpError(upstreamFailureStatus(response), this.credentialSafeMessage(cloudflareMessage));
    }

    return payload?.data || {};
  }

  async send(method, path, { searchParams = {}, body, sensitive = false } = {}) {
    if (!this.hasCredentials()) {
      throw new HttpError(412, missingCredentialMessage);
    }

    const url = this.makeUrl(path, searchParams);

    const response = await this.request(url, { method, body });
    const { payload } = await readWriteResponse(response, sensitive);

    if (response.ok && response.status === 204 && !payload) {
      return { success: true, result: null };
    }

    if (!response.ok || payload?.success !== true) {
      const cloudflareMessage =
        payloadErrorMessage(payload) || `Cloudflare API 请求失败 (${response.status})`;

      throw new HttpError(upstreamFailureStatus(response), this.credentialSafeMessage(cloudflareMessage));
    }

    return payload;
  }

  makeUrl(path, searchParams = {}) {
    if (typeof path !== "string" || /[\\?#\u0000-\u001f\u007f]|^\/\/|^\/?[a-z][\w+.-]*:/i.test(path) ||
      path.split("/").some((part) => /^(?:\.|%2e){1,2}$/i.test(part))) {
      throw new HttpError(400, "Cloudflare API 请求路径无效。");
    }
    const url = new URL(path.replace(/^\//, ""), `${this.apiBaseUrl}/`);

    for (const [key, value] of Object.entries(searchParams)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    return url;
  }

  async readErrorMessage(response, fallbackMessage) {
    const text = await readResponseText(response);
    let payload = null;

    try {
      payload = JSON.parse(text);
    } catch {
      // Some Cloudflare errors are plain text rather than JSON.
    }

    if (payload) {
      const cloudflareMessage = payloadErrorMessage(payload);

      if (cloudflareMessage) {
        return this.credentialSafeMessage(cloudflareMessage);
      }
    }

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

    const target = new URL(url);
    const base = new URL(`${this.apiBaseUrl}/`);
    if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname) ||
      target.username || target.password || target.hash) {
      throw new HttpError(400, "Cloudflare API 请求地址超出配置的范围。");
    }

    const abortController = new AbortController();
    let timedOut = false;
    let responseReader = null;
    let responseController = null;
    const timeout = setTimeout(() => {
      timedOut = true;
      responseController?.error(new HttpError(504, requestTimeoutMessage));
      abortController.abort();
      responseReader?.cancel().catch(() => {});
    }, this.requestTimeoutMs);
    const clearRequestTimeout = () => clearTimeout(timeout);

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

      const response = await this.fetchImpl(target, requestOptions);

      if (!response.body) {
        clearRequestTimeout();
        return response;
      }

      responseReader = response.body.getReader();
      const timedBody = new ReadableStream({
        start(controller) {
          responseController = controller;
        },
        async pull(controller) {
          try {
            const { done, value } = await responseReader.read();

            if (timedOut) {
              throw new HttpError(504, requestTimeoutMessage);
            }

            if (done) {
              clearRequestTimeout();
              controller.close();
              return;
            }

            controller.enqueue(value);
          } catch (cause) {
            clearRequestTimeout();
            controller.error(
              timedOut
                ? new HttpError(504, requestTimeoutMessage)
                : new HttpError(502, "Cloudflare API 响应读取失败。")
            );
          }
        },
        async cancel(reason) {
          clearRequestTimeout();
          abortController.abort();
          await responseReader.cancel(reason);
        },
      });

      return new Response(timedBody, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
      });
    } catch (cause) {
      clearRequestTimeout();
      throw new HttpError(
        timedOut || cause.name === "AbortError" ? 504 : 502,
        timedOut || cause.name === "AbortError"
          ? requestTimeoutMessage
          : "无法连接 Cloudflare API，请检查网络或 API 地址。"
      );
    }
  }
}
