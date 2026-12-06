# 0.1.1-hardened.8 安全复核与验证

复核日期：2026-12-06。复核起点为本仓库 `main` 的 [`d4b26247d733a034ef212844ff49b0fbd8cd4004`](https://github.com/bobvhfhh/baize-network-hardened/commit/d4b26247d733a034ef212844ff49b0fbd8cd4004)（`0.1.1-hardened.7`）。原始来源为 `baize-projects/network` 的 `main`，基线与许可见[来源说明](./UPSTREAM.md)。

## 三轮复核

1. **复现与契约核对**：分别检查初始化认证、Worker 资源更新和浏览器保存流程。先在 `.7` 重现短 TOTP 密钥被接受、Worker 契约错误及资源保留缺失、Pages 配置清空、KV 文本变形，再对照 Cloudflare 官方 SDK 实施修复。
2. **独立交叉检查**：核对初始化写入顺序、multipart 编码、Secret 与高级绑定继承、失败停止写入、并发操作次序和浏览器错误状态。补充同 Worker 的读改写竞争、首次 Secret 创建以及读取失败后误覆盖的回归。
3. **最终交付验证**：冻结产品代码后，运行完整 Node 回归、语法与配置检查、真实 Chromium 原生表单及隔离 HTTPS Compose。推送后核对相同提交的 GitHub Actions。

## 修复与回归

| 问题及实际影响 | 当前行为 | 回归文件 |
| --- | --- | --- |
| 初始化只检查 TOTP 密钥非空，极短 Base32 甚至解码为空 HMAC key 仍能创建管理员 | 两条管理员初始化路径要求合法 Base32，解码至少 16 字节（128 位），拒绝不完整编码、非零尾位和错误填充；失败时用户与账号均不写入 | `test/totp-secret-validation.test.js` |
| 更新已有 Worker 代码缺少 `keep_assets`，可能保留 ASSETS 绑定却丢失静态资源 | 已存在 Worker 的代码更新明确保留 assets、绑定类型、兼容日期和 flags，并保留可读写的既有配置与版本注释；配置读取失败时停止上传 | `test/worker-settings-contract.test.js`、`test/worker-upload-settings.test.js` |
| Worker 设置向官方 multipart 接口发送平铺 JSON；现有 Secret 的不可读值又被要求重新提交 | 将 JSON 配置放入 multipart 的 `settings` 字段；严格读取当前配置后按原名称继承既有 Secret 和高级绑定；新增 Secret 仍须明确提供值 | `test/worker-settings-contract.test.js`、`test/cloudflare-response-contract.test.js` |
| 旧页面全量绑定列表遗漏另一标签页新增的绑定；同时读改写也可能覆盖彼此 | 绑定表单仅提交单项变更，服务端基于最新配置保留其他绑定；同一实际 Cloudflare 账号及 Worker 的代码、设置、Secret 增删和 Worker 删除共用串行队列 | `test/worker-secret-identity.test.js`、`test/worker-mutation-lock.test.js` |
| 多文件 MIME 源码可能被当作一个 JavaScript 脚本编辑与上传 | 按官方接口请求 `application/javascript`；意外 multipart 响应取消正文并返回错误，上传入口拒绝开头的 MIME 包装 | `test/worker-settings-contract.test.js` |
| Pages 详情丢弃 `build_config`，仅保存生产分支也会发送三个空配置字段 | 回填已读取配置，仅发送实际变更；可明确清空单个字段；未返回构建配置时禁用未知构建字段，允许单独修改已读取的生产分支 | `test/resource-value-preservation.test.js` |
| KV 前导 LF、CRLF、CR 和 NUL 经 textarea 后被规范化；默认文本解码丢弃 BOM 或替换坏字节 | 对无法原样往返的文本使用 JSON 字符串编辑；严格 UTF-8 解码保留 BOM，无效字节返回 415；非法 JSON、非字符串或孤立代理项在写入前拒绝 | `test/resource-value-preservation.test.js` |
| KV 读取失败后原 Key 与空编辑值仍可形成覆盖请求 | 仅在当前请求身份有效时清空失败读取的保存目标；空 Key 不发送 PUT，成功读取的空字符串仍可正常保存 | `test/resource-value-preservation.test.js`、`test/resource-request-identity.test.js` |

原有管理员登录沿用既有 TOTP 验证和重放防护；新长度门槛作用于初始化。默认生成器仍生成 160 位随机密钥。继承绑定只接受当前服务端读取已确认存在的同名项，拒绝伪造名称、重复项以及带重命名、版本或额外值的继承请求。

绑定表单使用单项 `binding` 更新。既有 API 的显式 `bindings` 数组保留完整替换语义。队列按实际账号与 Worker 隔离，其他账号和 Worker 可以并行；失败会释放队列，完成后移除锁记录。独立探针确认排队后仍采用每个原请求自己的凭据。

Worker 编辑器支持单文件 JavaScript。多文件 Worker 使用 Wrangler 等支持其模块结构的工具管理。

## Cloudflare 契约依据

- [Worker 脚本与上传](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/workers/scripts/scripts.ts)：脚本读取的 JavaScript Accept，以及 `keep_assets`、`keep_bindings` 等上传元数据。
- [Worker 设置](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/workers/scripts/script-and-version-settings.ts)：multipart `settings`、按名称继承绑定及不会自动继承的版本注释；只回传可写的 `workers/message` 和 `workers/tag`。
- [Pages 项目](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/pages/projects/projects.ts)：`build_config` 可以省略，构建命令及目录字段可以为 null；读取缺失值时按其实际状态控制表单。

## 重现与验证

使用 Node.js 24，在项目根目录运行：

```bash
npm run check
npm test
```

完整 Node 回归 **473 项通过，0 失败**（含子测试，377 个顶级测试）。测试在固定摘要的官方 Node 24.23.0 容器运行，网络禁用、源码只读、非 root。测试使用临时 SQLite、本地模拟 Cloudflare API、真实 multipart 编解码和可控并发。

首轮全量运行的 3 项失败来自旧 smoke 测试用短密钥初始化新管理员。测试改用生成的 160 位密钥后，原断言与完整回归全部通过，旧失败记录保留。独立补充验证包括 **14 项 Worker 契约与队列探针**、**4 项真实 HTTP 初始化探针**；认证和 Pages/KV 的交叉源码检查通过。

真实 Chromium 140 验证 **9/9 场景通过，22 次原生表单提交**：Pages 分支修改、无变更、明确清空、缺省配置及多行命令，KV 特殊文本、无效 JSON、编辑模式切换及失败读取保护，以及 Worker 单项绑定表单。全部 **55 个前端 JavaScript 摘要**与冻结代码一致，运行前后无变化；浏览器 API 使用合成响应，真实 API 网络请求为 0。

逐文件 JavaScript 语法检查、actionlint、本地和公网两套原生 Compose 配置及 `git diff --check` 通过。

本版隔离 HTTPS Compose 实测 **13/13 检查通过**，运行包版本为 `0.1.1-hardened.8`。验证包括受信任本地 CA、HTTPS 初始化与 Secure Cookie、Origin/CSRF/TOTP 重放拒绝、未登录业务接口拒绝、无邮箱 API Token、加密存储与独立密钥卷、重启恢复、容器限制与回环入口、公网白名单允许/拒绝和伪造转发头拒绝。临时项目的容器、卷与网络均已清理。

实测镜像为 `sha256:5549c1ce3118c9c02e54f741a6efe6ac04d702cc0fdda7a55a8a1cfbd65b19bb`，包含本轮冻结后的产品代码，在提交前构建，revision 标签为 `d4b26247d733a034ef212844ff49b0fbd8cd4004-modified`。

上一版的 402 项回归、浏览器与部署记录保存在 [0.1.1-hardened.7 复核记录](./SECURITY-REVIEW-HARDENED7.md)；更早记录见 [0.1.1-hardened.6](./SECURITY-REVIEW-HARDENED6.md) 与 [0.1.1-hardened.5](./SECURITY-REVIEW-HARDENED5.md)。
