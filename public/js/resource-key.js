const controlCharacterPattern = /[\u0000-\u001f]/;

export function usesJsonKeyEncoding(key) {
  return controlCharacterPattern.test(String(key ?? ""));
}

export function formatResourceKey(key) {
  const value = String(key ?? "");
  return usesJsonKeyEncoding(value) ? JSON.stringify(value) : value;
}

export function parseResourceKey(value, encoding = "") {
  const key = String(value ?? "");

  if (encoding !== "json") {
    return key;
  }

  let decoded;

  try {
    decoded = JSON.parse(key);
  } catch {
    throw new Error("Key JSON 字符串格式无效，请使用双引号和有效的转义字符");
  }

  if (typeof decoded !== "string") {
    throw new Error("Key JSON 值必须是字符串");
  }

  return decoded;
}
