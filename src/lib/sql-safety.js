import { HttpError } from "./http-error.js";

const readOnlyPrefixes = new Set(["select", "with"]);
const mutationKeywordPattern =
  /\b(alter|attach|create|delete|detach|drop|insert|pragma|reindex|replace|update|vacuum)\b/i;

function scanSql(sql) {
  if (sql.includes("\0")) throw new HttpError(400, "SQL 不能包含 NUL 字符。");
  const code = [];
  let hasContent = false;
  let terminated = false;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (/\s/.test(character)) {
      code.push(character);
      continue;
    }
    if (character === "-" && next === "-") {
      // SQLite line comments end at LF or EOF, including any preceding CR.
      while (index + 1 < sql.length && sql[index + 1] !== "\n") index += 1;
      code.push(" ");
      continue;
    }
    if (character === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end < 0) throw new HttpError(400, "SQL 块注释未闭合。");
      index = end + 1;
      code.push(" ");
      continue;
    }
    if (terminated || character === ";") {
      if (terminated || !hasContent) {
        throw new HttpError(400, "D1 SQL 控制台只允许一次执行一条语句。");
      }
      terminated = true;
      continue;
    }

    hasContent = true;
    if (character === "'" || character === '"' || character === "`" || character === "[") {
      const closing = character === "[" ? "]" : character;
      let closed = false;
      while (++index < sql.length) {
        if (sql[index] !== closing) continue;
        if (closing !== "]" && sql[index + 1] === closing) {
          index += 1;
          continue;
        }
        closed = true;
        break;
      }
      if (!closed) throw new HttpError(400, "SQL 字符串或标识符引号未闭合。");
      code.push(" ");
      continue;
    }
    code.push(character);
  }

  if (!hasContent) throw new HttpError(400, "SQL 不能为空或仅包含注释。");
  return code.join("");
}

export function assertD1SqlAllowed(sql = "", { allowMutations = false } = {}) {
  const normalized = String(sql || "").trim();
  const code = scanSql(normalized);

  if (allowMutations) {
    return;
  }

  const command = code.trim().match(/^[A-Za-z]+/)?.[0]?.toLowerCase() || "";

  if (!readOnlyPrefixes.has(command) || mutationKeywordPattern.test(code)) {
    throw new HttpError(
      403,
      "D1 SQL 控制台默认只允许 SELECT/WITH 查询；如需写入请显式开启 ENABLE_D1_SQL_MUTATIONS=true。"
    );
  }
}
