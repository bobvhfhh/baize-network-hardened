# 0.1.1-hardened.7 安全复核与验证

复核日期：2026-12-06。复核起点为本仓库 `main` 的 [`6449624b29d4a3946a01d8e41620f17fbafddcde`](https://github.com/bobvhfhh/baize-network-hardened/commit/6449624b29d4a3946a01d8e41620f17fbafddcde)（`0.1.1-hardened.6`）。原始来源为 `baize-projects/network` 的 `main`，基线与许可见[来源说明](./UPSTREAM.md)。

## 三轮复核

1. **问题复现**：分别检查前端账号与域名切换、HTTP 会话、Cloudflare API 契约。用可控延迟、同 Cookie 的不同标签页请求和合成 API，保留旧版本失败记录后修复。
2. **交叉检查**：由其他复核者检查请求身份、读写锁、页面往返、账号变化、错误及 finally。额外验证五种表单在重绘清空字段前捕获实际提交值，并补齐会话过期和初始化密钥操作的回归。
3. **交付验证**：运行完整 Node 回归、语法和配置检查、真实 Chromium 表单场景及隔离 HTTPS Compose 部署；推送后核对相同提交的 GitHub Actions。

## 修复与回归

| 问题及实际影响 | 当前行为 | 回归文件 |
| --- | --- | --- |
| DNS 迟到响应覆盖另一个 Zone 列表，重复提交发出多次写入 | 列表及草稿核对账号、Zone、会话和页面代次；成功加载后才能操作；单条、批量增删改共用写锁 | `test/zone-dns-automation-identity.test.js` |
| 自动优化的旧 Zone 数据覆盖新 Zone，仅切 JS 时还会改写新 Zone 的 HTML/CSS | 仅使用当前 Zone 成功加载的数据；预设和单项设置共用写锁；切换和离开页面后丢弃旧结果 | `test/zone-dns-automation-identity.test.js` |
| 缓存、SSL、规则及证书的旧成功、错误和 finally 修改当前页面；旧账号证书内容进入新账号状态 | 按页面和操作 owner 更新结果；换 Zone 或栏目清空数据、表单、锁及生成证书；旧请求不刷新新页面 | `test/zone-settings-request-identity.test.js` |
| 页面重绘后再读表单，可能丢失证书私钥或规则字段；读取能干扰写入 | 重绘前采集提交快照，同组写入串行；只有写入 owner 可以发起自己的确认读取，界面控件同步禁用 | `test/zone-settings-request-identity.test.js` |
| 另一个标签页切换会话账号后，旧页面的 Zone 创建或同名资源修改使用新凭据 | 业务读取与写入携带 X-Cloudflare-Account-Id；与会话账号不符时返回 409，Cloudflare 调用次数为 0；刷新后采用当前账号 | `test/account-request-context.test.js`、`test/session-request-identity.test.js` |
| 退出后迟到的状态、登录或账号切换结果恢复旧页面；过期会话保留旧数据 | 会话操作核对请求序号，切账号前清旧行，退出及未认证状态清空数据和请求头；初始化密钥生成期间保持互斥 | `test/session-request-identity.test.js` |
| Tunnel Token 将整个 JSON envelope 或 HTTP 200 失败正文当作 Token | 解析成功 envelope，只接受非空字符串 result；错误、损坏正文、超时或中断按失败处理 | `test/tunnel-token-contract.test.js` |
| 加速部署重复发起、使用变化后的表单或旧账号回包；统计范围和历史读取顺序反转 | 部署快照绑定提交时 Zone 与表单，同域名保留操作锁直至请求结束；弹窗、计时器、统计及历史均核对当前请求身份 | `test/auxiliary-request-identity.test.js` |

业务接口在身份头缺省时保留既有 API 调用方式；浏览器统一为业务请求附带当前账号身份。该身份校验与会话认证、Origin 和 CSRF 校验共同生效。会话和初始化接口允许刷新状态、重新选择账号和退出。

路由切换包含 Zone、栏目和页面代次，离开后返回同一个 Zone 也会使旧请求失效。未知 Zone 的路由保留请求中的 ID，防止继承上一个 Zone 的选择。

## Cloudflare 契约依据

Cloudflare 官方 TypeScript SDK 的 [Tunnel token 接口](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/zero-trust/tunnels/cloudflared/token.ts) 对 `GET /accounts/{account}/cfd_tunnel/{tunnel}/token` 解包 JSON `result`，结果类型为字符串。本版采用同一返回契约，并保留面板的 `{ token, ... }` 响应结构。

## 重现与验证

使用 Node.js 24，在项目根目录运行：

```bash
npm run check
npm test
```

完整 Node 回归 **402 项通过，0 失败**（含子测试，338 个顶级测试）。测试在固定摘要的官方 Node 24.23.0 容器运行，网络禁用、源码只读、非 root。测试使用临时 SQLite、合成账号、本地模拟 Cloudflare API 及可控延迟；同一会话切换账号后，逐项核对旧身份请求返回 409 且没有上游调用，并验证匹配身份的正常创建。

真实 Chromium 140 验证 **5/5 场景通过**，执行 3 次 DOM 点击、4 次原生表单提交、1 次选择框变更：DNS 迟到列表与实际保存目标、自动优化值保留、页面规则快照及写锁、证书私钥表单内容、退出后的迟到会话响应。全部 53 个前端 JavaScript 摘要与最终代码一致；浏览器仅加载本地页面，API 响应由合成请求替代。

JavaScript 逐文件语法检查、actionlint、本地和公网两套原生 Compose 配置检查及 `git diff --check` 全部通过。

本版隔离 HTTPS Compose 实测 **13 项全部通过**，核对运行包版本为 `0.1.1-hardened.7`。验证包括受信任本地 CA、初始化与 Secure Cookie、Origin/CSRF/TOTP 重放拒绝、加密存储与独立密钥卷、重启恢复、容器限制与回环入口、公网白名单允许/拒绝及伪造转发头拒绝。临时项目的容器、卷与网络均已清理。

实测镜像为 `sha256:a2147c01b2271ad13685a56bbfbb34ed096b7e463b9d77699a0b70e6c33bfe26`，包含本轮最终代码，在提交前构建，revision 标签为 `6449624b29d4a3946a01d8e41620f17fbafddcde-modified`。验证汇总见 [README 验证表](../README.md#开发与验证)。

上一版的 296 项回归及部署记录保存在 [0.1.1-hardened.6 复核记录](./SECURITY-REVIEW-HARDENED6.md)，更早的密钥恢复与绑定保留记录见 [0.1.1-hardened.5](./SECURITY-REVIEW-HARDENED5.md)。
