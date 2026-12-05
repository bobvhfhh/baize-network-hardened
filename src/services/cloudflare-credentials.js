export function normalizeCloudflareCredentials(credentials = {}) {
  const apiToken = String(credentials.apiToken || "").trim();

  return {
    apiToken,
    authType: String(credentials.authType || (apiToken ? "api_token" : "global_api_key")).trim(),
    email: String(credentials.email || "").trim(),
    globalApiKey: String(credentials.globalApiKey || "").trim(),
  };
}

export function hasCloudflareCredentials(credentials = {}) {
  const { apiToken, authType, email, globalApiKey } = normalizeCloudflareCredentials(credentials);

  if (authType === "api_token") {
    return Boolean(apiToken && !globalApiKey);
  }

  return authType === "global_api_key" && Boolean(email && globalApiKey && !apiToken);
}
