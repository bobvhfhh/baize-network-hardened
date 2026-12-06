export function usesJsonValueEncoding(value, { singleLine = false } = {}) {
  const text = String(value ?? "");
  return /[\u0000\r]/.test(text) || text.startsWith("\n") || (singleLine && text.includes("\n"));
}

export function formatResourceValue(value, options) {
  const text = String(value ?? "");
  return usesJsonValueEncoding(text, options) ? JSON.stringify(text) : text;
}

export function parseResourceValue(value, encoding = "", label = "Value") {
  let text = String(value ?? "");

  if (encoding === "json") {
    try {
      text = JSON.parse(text);
    } catch {
      throw new Error(`${label} JSON 字符串格式无效`);
    }

    if (typeof text !== "string") {
      throw new Error(`${label} JSON 值必须是字符串`);
    }
  }

  if (!text.isWellFormed()) {
    throw new Error(`${label} 必须是有效的 Unicode 字符串`);
  }

  return text;
}
