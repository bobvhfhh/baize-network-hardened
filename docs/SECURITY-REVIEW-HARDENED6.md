# 0.1.1-hardened.6 安全复核与验证

复核日期：2026-12-06。复核起点为本仓库 `main` 的 `9617d56652f34ec3c3c2be7cf31ce1e81a27fd30`（`0.1.1-hardened.5`）。原始来源仍为 `baize-projects/network` 的 `main`，见[来源与维护说明](./UPSTREAM.md)。

## 三轮复核

1. **复现和修复**：并行检查 Workers 编辑器、开发资源、Cloudflare 响应和 HTTP/DNS 输入。先用延迟响应和真实 HTTP 请求复现，再补请求身份和结构校验。
2. **交叉检查**：不同复核者检查账号切换、关闭后重开、同名资源、嵌套记录和正常创建/保存流程。补齐加载新账号时移除旧行、同类操作身份及不同资源并发删除的回归。
3. **交付验证**：运行完整 Node 测试、语法与配置检查、真实 Chromium 表单场景及隔离 HTTPS Compose 部署；推送后核对同一提交的 GitHub Actions。

## 修复与回归对应

| 问题及实际影响 | 当前行为 | 回归文件 |
| --- | --- | --- |
| 先前 Worker 的详情迟到，能覆盖当前 Worker 的脚本；旧操作还会释放新弹窗的加载锁 | 列表、弹窗、路由与写入分别核对会话、账号、资源和请求序号；写入使用发起时的账号和名称 | `test/worker-request-identity.test.js` |
| 关闭后重开同名资源仍可能接收旧响应 | 每次打开/关闭增加身份代次；旧成功、错误及 finally 均不修改新页面 | `test/worker-request-identity.test.js`、`test/resource-request-identity.test.js` |
| KV、R2、D1、Pages、Tunnel 的旧操作可能刷新新资源；KV 旧值与 Tunnel Token 仍留在状态 | 请求捕获原资源及账号；切换清空旧 KV 键值、结果及 Token；读取期间禁用保存；读取只可替换当前读取，写入期间保持保存锁 | `test/resource-request-identity.test.js` |
| 切账号后旧列表行仍能使用新账号执行同名删除 | 请求新列表前清空旧行，开发资源加载期间拒绝详情和删除入口 | `test/resource-request-identity.test.js`、`test/worker-request-identity.test.js` |
| 同窗同类旧请求回包覆盖新结果，或独立资源的并发删除结果丢失 | 相同操作按请求 owner 核对，独立 Secret/路由/域名按名称或 ID 分开；提示与锁只由当前请求更新 | `test/worker-request-identity.test.js` |
| Cloudflare 2xx 包含失败 JSON 或损坏正文时被误报成功 | REST 与 multipart 核对布尔值 `success:true`；GraphQL 使用独立 data/errors 契约；删除空响应兼容保留 | `test/cloudflare-response-contract.test.js` |
| KV 写入仅看 HTTP 状态便报告成功，未消费上游失败或挂起正文 | 完整读取 JSON 确认成功；损坏/失败返回 502，挂起返回 504 并取消上游流 | `test/developer-resource-response-contract.test.js` |
| 资源分页出现重复 cursor 或异常总页数时持续请求 | 记录全部历史 cursor，重复即停止；每次列表最多请求 1000 页 | `test/developer-resource-response-contract.test.js` |
| 普通接口接受 null/数组/标量，错误结构可能返回 500 | 普通 JSON 接口要求顶层对象；DNS 批量接口显式兼容数组及对象内数组 | `test/request-body.test.js` |
| DNS 批量后续非法记录、嵌套 ID 和字段对象被强转，可能错误写入或返回 500 | 整批规范化后才开始写入；ID 要求字符串，字段拒绝对象/数组，proxied 要求 boolean | `test/request-body.test.js`、`test/dns-write-validation.test.js` |

DNS 字段测试保留 `ttl`、`priority` 字符串数字的既有兼容，前端表单与批量文本均发送布尔 `proxied`。测试逐项核对错误批次的 Cloudflare 写入次数为 0。

## Cloudflare 契约依据

- [KV value update API](https://developers.cloudflare.com/api/resources/kv/subresources/namespaces/subresources/values/methods/update/) 的成功 JSON envelope 要求 `success: true`，result 可以为 null。
- [Cloudflare 官方 TypeScript SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/kv/namespaces/values.ts) 的 `update()` 解包 JSON result；KV 写入不能沿用 R2 对象上传的原始响应处理方式。

## 重现与验证

使用 Node.js 24，在仓库根目录运行：

```bash
npm run check
npm test
```

测试用临时 SQLite、合成账号、本地 HTTP 模拟 API 和可控延迟响应，覆盖正常成功、失败、响应顺序反转、账号/会话切换、同名资源重开及表单实际发送的目标。

真实 Chromium 验证通过 5 个场景，包含 12 次 DOM 点击、2 次原生 `requestSubmit`/`FormData` 和 2 次账号下拉切换：Worker 脚本迟到后保存目标、Workers 旧行清除、KV 旧值隔离与实际保存、新账号资源旧行清除、Tunnel Token 同名重开。浏览器仅访问本地测试页，Cloudflare 请求由合成响应替代。

完整 Node 回归 **296 项通过，0 失败**（含子测试，246 个顶级测试）；运行于固定摘要的 Node 24.23.0 镜像，网络禁用、源码只读、非 root 用户。

本版隔离 HTTPS Compose 实测 **13 项全部通过**，包含本地 CA 校验、初始化、会话保护、加密持久化、重启恢复、回环入口和公网白名单允许/拒绝。临时容器、卷与网络均已清理。

实测镜像为 `sha256:17e0fbf4618fb746062e2c9ade6c95933c51c1d7b053aa8ad5b9303674edaa9c`，包含本轮最终代码，在提交前构建，revision 标签为 `9617d56652f34ec3c3c2be7cf31ce1e81a27fd30-modified`。验证汇总见 [README 验证表](../README.md#开发与验证)。上一版的加密恢复、绑定保留和部署测试记录保存在 [0.1.1-hardened.5 复核记录](./SECURITY-REVIEW-HARDENED5.md)。
