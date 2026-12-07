export function loadedTunnelConfiguration(detail) {
  const configuration = detail?.extras?.configuration;
  const config = configuration?.config;

  if (detail?.item?.configSrc !== "cloudflare" || configuration?.source === "local" ||
      !configuration || typeof configuration !== "object" || Array.isArray(configuration) ||
      !config || typeof config !== "object" || Array.isArray(config) || !Array.isArray(config.ingress)) {
    return null;
  }

  return config;
}

export function tunnelConfigurationNotice(detail) {
  if (detail?.item?.configSrc === "local" || detail?.extras?.configuration?.source === "local") {
    return "此 Tunnel 使用本地配置，请在 cloudflared 连接器上修改配置。";
  }

  return "Tunnel 配置尚未成功读取，请刷新后编辑。";
}
