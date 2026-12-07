import assert from "node:assert/strict";
import test from "node:test";

import { getTypeHint, statusLabel } from "../public/js/utils.js";

test("unrecognized Cloudflare statuses retain their text instead of selecting inherited properties", () => {
  for (const status of ["constructor", "toString", "__proto__", "hasOwnProperty", "unknown"]) {
    assert.equal(statusLabel(status), status);
  }
  assert.equal(statusLabel("active"), "已激活");
  assert.equal(statusLabel(""), "未知");
});

test("unrecognized DNS types use the default field hints instead of inherited properties", () => {
  for (const type of ["constructor", "toString", "__proto__", "hasOwnProperty", "unknown"]) {
    const hint = getTypeHint(type);
    assert.equal(hint.name, "@ 或 www");
    assert.equal(hint.help, "填写 IPv4 地址，代理开关可用于网站流量。");
  }
});
