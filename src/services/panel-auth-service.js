import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const defaultTotpWindow = 1;
const totpStepSeconds = 30;
const passwordHashBytes = 64;
const passwordSaltBytes = 16;
const scryptKeyLength = 64;
const totpSecretBytes = 20;
const base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function normalizeString(value) {
  return String(value || "").trim();
}

function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = normalizeString(input)
    .toUpperCase()
    .replace(/[\s=-]/g, "");
  const bytes = [];
  let bits = 0;
  let value = 0;

  for (const char of normalized) {
    const index = alphabet.indexOf(char);

    if (index === -1) {
      throw new Error("Invalid base32 character");
    }

    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

function hotp(secret, counter) {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));

  const hmac = createHmac("sha1", secret).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 1_000_000).padStart(6, "0");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function normalizeUsername(value) {
  return normalizeString(value).replace(/\s+/g, "");
}

function normalizePassword(value) {
  return String(value || "");
}

function normalizeTotpSecret(value) {
  return normalizeString(value).toUpperCase().replace(/[\s=-]/g, "");
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      output += base32Alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += base32Alphabet[(value << (5 - bits)) & 31];
  }

  return output.match(/.{1,4}/g)?.join(" ") || output;
}

function isValidSetupTotpSecret(value) {
  const compact = normalizeString(value).toUpperCase().replace(/[\s-]/g, "");
  const [, secret, padding] = compact.match(/^([A-Z2-7]+)(={0,6})$/) || [];

  if (!secret || (padding && compact.length % 8 !== 0)) {
    return false;
  }

  try {
    const decoded = base32Decode(secret);

    return decoded.length >= 16 && normalizeTotpSecret(base32Encode(decoded)) === secret;
  } catch {
    return false;
  }
}

function hashPassword(password, salt = randomBytes(passwordSaltBytes).toString("base64url")) {
  const hash = scryptSync(normalizePassword(password), salt, scryptKeyLength).toString("base64url");

  return { hash, salt };
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeString(value));
}

function normalizeCloudflareAccount(account = {}, index = 0) {
  const apiToken = normalizeString(account.apiToken || "");

  return {
    apiToken,
    authType: normalizeString(account.authType || (apiToken ? "api_token" : "global_api_key")),
    email: normalizeString(account.cfEmail || account.email || "").toLowerCase(),
    globalApiKey: normalizeString(account.cfApiKey || account.globalApiKey || account.apiKey || ""),
    name:
      normalizeString(account.cloudflareName || account.cfName || account.name || "") ||
      `Cloudflare ${index + 1}`,
  };
}

function validatePanelUserSetupInput({
  password = "",
  totpCode = "",
  totpSecret = "",
  username = "",
} = {}) {
  if ([password, totpCode, totpSecret, username].some((value) => typeof value !== "string")) {
    return {
      error: "管理员用户名、密码、2FA 密钥和验证码必须是字符串。",
      statusCode: 400,
    };
  }

  const normalizedUsername = normalizeUsername(username);
  const normalizedPassword = normalizePassword(password);
  const normalizedTotpSecret = normalizeTotpSecret(totpSecret);

  if (!normalizedUsername || normalizedUsername.length < 3 || normalizedUsername.length > 32) {
    return {
      error: "管理员用户名需为 3-32 个字符，且不能包含空格。",
      statusCode: 400,
    };
  }

  if (normalizedPassword.length < 10 || normalizedPassword.length > 128) {
    return {
      error: "管理员密码需为 10-128 个字符。",
      statusCode: 400,
    };
  }

  if (!normalizedTotpSecret) {
    return {
      error: "必须创建并确认 2FA 登录密钥。",
      statusCode: 400,
    };
  }

  if (!isValidSetupTotpSecret(totpSecret)) {
    return {
      error: "2FA 登录密钥需为有效的 Base32 编码，解码后至少 16 字节（128 位）。请重新生成或检查密钥。",
      statusCode: 400,
    };
  }

  const totpCounter = matchTotpCounter(totpCode, normalizedTotpSecret);

  if (totpCounter === null) {
    return {
      error: "2FA 验证码错误，请确认已把登录密钥添加到身份验证器。",
      statusCode: 400,
    };
  }

  return {
    normalizedPassword,
    normalizedTotpSecret,
    normalizedUsername,
    totpCounter,
  };
}

function validateCloudflareAccountsSetupInput(accounts = [], { maxAccounts = 10 } = {}) {
  const accountInputs = Array.isArray(accounts) ? accounts : [];

  if (accountInputs.some((account) => !account || typeof account !== "object" || Array.isArray(account))) {
    return {
      error: "Cloudflare 账号条目必须是有效的账号对象。",
      statusCode: 400,
    };
  }

  const stringFields = [
    "apiToken", "authType", "cfEmail", "email", "cfApiKey", "globalApiKey", "apiKey",
    "cloudflareName", "cfName", "name",
  ];

  if (accountInputs.some((account) => stringFields.some(
    (field) => account[field] !== undefined && typeof account[field] !== "string"
  ))) {
    return {
      error: "Cloudflare 账号名称和凭据字段必须是字符串。",
      statusCode: 400,
    };
  }

  const normalizedAccounts = accountInputs
    .map(normalizeCloudflareAccount)
    .filter((account) => account.apiToken || account.email || account.globalApiKey);

  if (!normalizedAccounts.length) {
    return {
      error: "请至少添加一个 Cloudflare 账号。",
      statusCode: 400,
    };
  }

  if (normalizedAccounts.length > maxAccounts) {
    return {
      error:
        maxAccounts === 1
          ? "每次只能添加一个 Cloudflare 账号。"
          : "首次初始化最多一次添加 10 个 Cloudflare 账号。",
      statusCode: 400,
    };
  }

  const seenEmails = new Set();

  for (const account of normalizedAccounts) {
    if (!["api_token", "global_api_key"].includes(account.authType)) {
      return { error: "请选择有效的 Cloudflare 凭据类型。", statusCode: 400 };
    }

    if (
      (account.authType === "api_token" && account.globalApiKey) ||
      (account.authType === "global_api_key" && account.apiToken)
    ) {
      return { error: "API Token 和 Global API Key 不能同时提交。", statusCode: 400 };
    }

    if (account.authType === "api_token") {
      if (account.apiToken.length < 8 || account.apiToken.length > 1024 || !/^[A-Za-z0-9._~+/-]+=*$/.test(account.apiToken)) {
        return { error: "请输入有效的 Cloudflare API Token。", statusCode: 400 };
      }

      account.email = "";
      continue;
    }

    if (!isEmail(account.email)) {
      return {
        error: "请输入有效的 Cloudflare 登录邮箱。",
        statusCode: 400,
      };
    }

    if (account.globalApiKey.length < 8 || account.globalApiKey.length > 256) {
      return {
        error: "请输入有效的 Cloudflare Global API Key。",
        statusCode: 400,
      };
    }

    if (seenEmails.has(account.email)) {
      return {
        error: "Cloudflare 登录邮箱不能重复。",
        statusCode: 400,
      };
    }

    seenEmails.add(account.email);
  }

  return { normalizedAccounts };
}

export function matchTotpCounter(token, secret, { now = Date.now(), window = defaultTotpWindow } = {}) {
  const normalizedToken = normalizeString(token).replace(/\s+/g, "");
  const normalizedSecret = normalizeTotpSecret(secret);

  if (!/^\d{6}$/.test(normalizedToken) || !normalizedSecret) {
    return null;
  }

  let secretBuffer;

  try {
    secretBuffer = base32Decode(normalizedSecret);
  } catch {
    return null;
  }

  const currentCounter = Math.floor(now / 1000 / totpStepSeconds);

  let matchedCounter = null;

  for (let offset = -window; offset <= window; offset += 1) {
    const counter = currentCounter + offset;

    if (counter >= 0 && safeEqual(hotp(secretBuffer, counter), normalizedToken)) {
      // Prefer the newest match if two adjacent counters collide at six digits.
      matchedCounter = counter;
    }
  }

  return matchedCounter;
}

export function verifyTotp(token, secret, options = {}) {
  return matchTotpCounter(token, secret, options) !== null;
}

export function generateTotpSecret() {
  return base32Encode(randomBytes(totpSecretBytes));
}

export function createOtpAuthUrl({ issuer = "两仪", label = "Cloudflare Panel", secret }) {
  const normalizedSecret = normalizeTotpSecret(secret);
  const normalizedIssuer = normalizeString(issuer) || "两仪";
  const normalizedLabel = normalizeString(label) || "Cloudflare Panel";
  const params = new URLSearchParams({
    issuer: normalizedIssuer,
    secret: normalizedSecret,
  });

  return `otpauth://totp/${encodeURIComponent(normalizedIssuer)}:${encodeURIComponent(
    normalizedLabel
  )}?${params.toString()}`;
}

export class PanelAuthService {
  constructor({ logger = console, now = () => Date.now(), store } = {}) {
    this.logger = logger;
    this.store = store;
    this.now = now;
  }

  isConfigured() {
    return Boolean(this.store?.hasPanelUser());
  }

  getSetupState() {
    return {
      cloudflareAccountRequired: !this.store?.hasCloudflareAccounts(),
      panelUserRequired: !this.store?.hasPanelUser(),
      setupRequired: !this.store?.hasPanelUser() || !this.store?.hasCloudflareAccounts(),
    };
  }

  verify({ auth = "", password = "", user = "" } = {}, { consumeTotp = true } = {}) {
    if (!this.isConfigured()) {
      return false;
    }

    const panelUser = this.store.getPanelUser();

    if (!panelUser) {
      return false;
    }

    const { hash } = hashPassword(password, panelUser.passwordSalt);

    if (
      !safeEqual(normalizeUsername(user), panelUser.username) ||
      !safeEqual(hash, panelUser.passwordHash)
    ) {
      return false;
    }

    const totpCounter = matchTotpCounter(auth, panelUser.totpSecret, { now: this.now() });

    if (totpCounter === null) {
      return false;
    }

    if (!consumeTotp) {
      return panelUser.lastTotpCounter === null || totpCounter > panelUser.lastTotpCounter;
    }

    return this.store.consumePanelTotpCounter(totpCounter);
  }

  createPanelUserSetup({
    password = "",
    totpCode = "",
    totpSecret = "",
    username = "",
  } = {}) {
    const setupState = this.getSetupState();
    const validation = validatePanelUserSetupInput({
      password,
      totpCode,
      totpSecret,
      username,
    });

    if (!setupState.panelUserRequired) {
      return {
        error: "面板管理员已经完成初始化。",
        statusCode: 409,
      };
    }

    if (validation.error) {
      return validation;
    }

    try {
      return this.store.runSetupTransaction(() => {
        const currentSetupState = this.getSetupState();

        if (!currentSetupState.panelUserRequired) {
          return {
            error: "面板管理员已经完成初始化。",
            statusCode: 409,
          };
        }

        const { hash, salt } = hashPassword(validation.normalizedPassword);
        const userRecord = this.store.createPanelUser({
          lastTotpCounter: validation.totpCounter,
          passwordHash: hash,
          passwordSalt: salt,
          totpSecret: validation.normalizedTotpSecret,
          username: validation.normalizedUsername,
        });

        return {
          statusCode: 201,
          user: userRecord,
        };
      });
    } catch (error) {
      this.logger.error?.("Panel administrator setup failed", error);
      return {
        error: "初始化失败，请稍后重试。",
        statusCode: 500,
      };
    }
  }

  createCloudflareAccountsSetup({ accounts = [] } = {}) {
    const setupState = this.getSetupState();
    const validation = validateCloudflareAccountsSetupInput(accounts);

    if (setupState.panelUserRequired) {
      return {
        error: "请先创建管理员账户并绑定 2FA。",
        statusCode: 412,
      };
    }

    if (!setupState.cloudflareAccountRequired) {
      return {
        error: "Cloudflare 账号已经完成初始化。",
        statusCode: 409,
      };
    }

    if (validation.error) {
      return validation;
    }

    try {
      return this.store.runSetupTransaction(() => {
        const currentSetupState = this.getSetupState();

        if (currentSetupState.panelUserRequired) {
          return {
            error: "请先创建管理员账户并绑定 2FA。",
            statusCode: 412,
          };
        }

        if (!currentSetupState.cloudflareAccountRequired) {
          return {
            error: "Cloudflare 账号已经完成初始化。",
            statusCode: 409,
          };
        }

        return {
          accounts: this.store.createCloudflareAccounts(validation.normalizedAccounts),
          statusCode: 201,
        };
      });
    } catch (error) {
      this.logger.error?.("Cloudflare account setup failed", error);
      return {
        error: "Cloudflare 账号保存失败，请稍后重试。",
        statusCode: 500,
      };
    }
  }

  createCloudflareAccount({ apiToken = "", authType, cloudflareName = "", cfApiKey = "", cfEmail = "" } = {}) {
    const setupState = this.getSetupState();
    const validation = validateCloudflareAccountsSetupInput(
      [{ apiToken, authType, cfApiKey, cfEmail, cloudflareName }],
      { maxAccounts: 1 }
    );

    if (setupState.panelUserRequired) {
      return {
        error: "请先创建管理员账户并绑定 2FA。",
        statusCode: 412,
      };
    }

    if (validation.error) {
      return validation;
    }

    const account = validation.normalizedAccounts[0];

    if (this.store.hasCloudflareAccountEmail(account.email)) {
      return {
        error: "该 Cloudflare 登录邮箱已存在。",
        statusCode: 409,
      };
    }

    try {
      return this.store.runSetupTransaction(() => {
        if (this.store.hasCloudflareAccountEmail(account.email)) {
          return {
            error: "该 Cloudflare 登录邮箱已存在。",
            statusCode: 409,
          };
        }

        return {
          account: this.store.createCloudflareAccount(account),
          statusCode: 201,
        };
      });
    } catch (error) {
      this.logger.error?.("Cloudflare account creation failed", error);
      return {
        error: "Cloudflare 账号保存失败，请稍后重试。",
        statusCode: 500,
      };
    }
  }

  createSetup({
    apiToken = "",
    authType,
    cloudflareName = "",
    cfApiKey = "",
    cfEmail = "",
    password = "",
    totpCode = "",
    totpSecret = "",
    username = "",
  } = {}) {
    const userValidation = validatePanelUserSetupInput({
      password,
      totpCode,
      totpSecret,
      username,
    });
    const accountsValidation = validateCloudflareAccountsSetupInput([
      { apiToken, authType, cfApiKey, cfEmail, cloudflareName },
    ]);

    if (userValidation.error) {
      return userValidation;
    }

    if (accountsValidation.error) {
      return accountsValidation;
    }

    try {
      return this.store.runSetupTransaction(() => {
        const currentSetupState = this.getSetupState();

        if (!currentSetupState.panelUserRequired) {
          return {
            error: "面板管理员已经完成初始化。",
            statusCode: 409,
          };
        }

        if (!currentSetupState.cloudflareAccountRequired) {
          return {
            error: "Cloudflare 账号已经完成初始化。",
            statusCode: 409,
          };
        }

        const { hash, salt } = hashPassword(userValidation.normalizedPassword);
        const userRecord = this.store.createPanelUser({
          lastTotpCounter: userValidation.totpCounter,
          passwordHash: hash,
          passwordSalt: salt,
          totpSecret: userValidation.normalizedTotpSecret,
          username: userValidation.normalizedUsername,
        });
        const accounts = this.store.createCloudflareAccounts(
          accountsValidation.normalizedAccounts
        );

        return {
          cloudflareAccount: accounts[0] || null,
          statusCode: 201,
          user: userRecord,
        };
      });
    } catch (error) {
      this.logger.error?.("Panel setup failed", error);
      return {
        error: "初始化失败，请稍后重试。",
        statusCode: 500,
      };
    }
  }
}
