# 0.1.1-hardened.9 安全复核与验证

复核日期：2026-12-06。起点为本仓库 `main` 的 [`f04de5a022f2da98febfd16e0a17e12b51bc2fef`](https://github.com/bobvhfhh/baize-network-hardened/commit/f04de5a022f2da98febfd16e0a17e12b51bc2fef)（`0.1.1-hardened.8`）。原始来源仍为 `baize-projects/network` 的 `main`，提交 `9ec46c492c9a6053019ad5529fa63b96d628b97d`，详见[来源说明](./UPSTREAM.md)。上一版记录原样保存于 [HARDENED8](./SECURITY-REVIEW-HARDENED8.md)。

## 三轮复核

1. **来源和契约检查**：沿凭据出口、Docker 构建输入及 Cloudflare 操作顺序检查。旧版本地镜像的 144 个应用文件与 `f04de5a` 逐一匹配，九层 DiffID 重算通过，前四层与固定基础镜像一致；项目新增层没有额外、隐藏或随后删除的文件。结合源码，未发现硬编码的第三方凭据接收地址或构建时下载执行远程脚本。
2. **修复和独立交叉检查**：修复可确认的配置、构建边界和业务问题；交叉检查补出 Tunnel 创建密钥与 Worker 设置中 Secret 的错误回显路径，并纳入回归。独立 SaaS 预检探针 **13/13**、凭据相关测试 **54/54**、WAF 相关测试 **28/28** 通过；这些专项与全量回归有重合。
3. **冻结代码并验收**：对冻结文件保存摘要，运行完整 Node 测试、真实 Chromium、构建 fixture、语法及配置检查。随后从 Git 提交构建镜像，核对镜像各层和应用文件，并运行隔离 HTTPS Compose。

## 修复与行为

| 问题与触发条件 | 当前行为 | 主要回归 |
| --- | --- | --- |
| 管理员误配 API 地址时，任意接收方都会被当作可信地址；非回环 HTTP 会明文发送凭据 | 默认仅允许官方 HTTPS；自定义 HTTPS 与本机 HTTP 使用显式模式，校验地址原始拼写与请求路径范围，拒绝重定向 | `test/credential-destinations.test.js`、`test/api-token.test.js` |
| 上游在错误里回显提交正文时，Worker、Tunnel 或证书中的敏感值会进入响应和操作历史 | Worker Secret、含 Secret 的设置、脚本上传、Tunnel 创建及证书私钥上传统一使用固定错误文案，保留实际失败状态；HTTP 2xx 失败 envelope 返回 502 | `test/credential-destinations.test.js` |
| Git 显示干净时，工作目录里被忽略的文件仍可能被 Docker COPY 复制 | 本地和 CI 从完整 Git SHA 归档允许的运行文件，拒绝符号链接与未知文件类型，屏蔽 Git 导出属性；本地运行输入未提交时停止构建 | `test/build-context.sh` |
| 测试与发布共享 runner，构建前的非登录步骤接触 Docker Hub Token | 两个 job 使用独立 runner，并 checkout 同一 SHA；实际 Token 仅传给受事件和 ref 限制的登录步骤；Dockerfile RUN 网络关闭 | `.github/workflows/docker-image.yml`、actionlint |
| 直接运行镜像时，运行用户拥有自己的程序文件 | 应用文件及目录由 root 持有，数据与密钥目录归 `node` 所有，Compose 保留只读根文件系统 | 镜像文件所有者核对、HTTPS Compose |
| 在既有 WAF 阶段入口追加规则时使用了无效的 API 路径，且按最后一条猜测新增结果 | 使用读到的 ruleset ID 新增规则，以唯一 ref 匹配创建结果，以规则 ID 匹配更新结果；返回内容无法核对时提示刷新 | `test/firewall-ruleset-contract.test.js` |
| 速率限制的数字 `0` 被默认值覆盖成 600 秒；旧版防火墙 API 的 410 阻断现代规则列表 | 保留零秒并严格校验整数；旧接口 410/403 显示提示、隐藏旧表单，新版 WAF 与 Rate Limiting 可继续管理 | `test/firewall-ruleset-contract.test.js`、`test/advanced-cloudflare.test.js` |
| SaaS 部署先修改 DNS、SSL、回退源，再查询自定义主机名 | 查询和结果校验移到第一次写入前，并复用该次读取；失败或结果损坏时三项配置均不写入 | `test/speed-deploy.test.js` |

浏览器到面板的 API 请求也使用 `mode: same-origin` 与 `redirect: error`，避免携带凭据的提交被重定向。

## 可复现检查

使用 Node.js 24 和 Git，在项目根目录运行：

```bash
npm run check
npm test
sh test/build-context.sh
```

全量 Node 回归 **485 项通过，0 失败**。测试使用固定摘要的官方 Node 24.23.0 容器，网络禁用、源码只读、用户为 `node`。临时 SQLite、本地 HTTP 与合成 Cloudflare 响应用于认证、凭据、操作历史及资源契约测试。

Chromium 140 的 **3/3 场景通过**：旧接口停用提示与表单隐藏、速率限制原生表单提交零秒、账号凭据请求的同源及重定向限制。执行 1 次原生表单提交、1 次 select 变更；全部 **55 个前端 JavaScript 摘要**与冻结代码一致，真实 API 网络请求为 0，浏览器错误为 0。

构建 fixture 在临时 Git checkout 中运行，核对归档与 Git blob 逐字节一致、忽略文件不进入归档、未提交及忽略的运行代码阻止构建、不同提交内容、导出属性隔离、符号链接及未知类型拒绝、构建失败后原 `.env.image` 保留。逐文件 JavaScript 语法、四个 shell 脚本语法、actionlint、本地和公网两套 Compose 配置以及补丁空白检查通过。

## 镜像与部署验收

本轮产品提交为 [`43d22923727a8fe6ca767b40a14badfb2c4eed8f`](https://github.com/bobvhfhh/baize-network-hardened/commit/43d22923727a8fe6ca767b40a14badfb2c4eed8f)。使用 `sh scripts/build-hardened.sh` 从该提交构建的本地实测镜像为：

```text
sha256:6d50276af88a379adc84dc99f90770438175aa8a70d6747c4491cbc35964c561
```

镜像 revision 与上述完整提交 SHA 一致。通过 `docker image save` 检查全部九层，重算每层 DiffID，核对前四层与固定 Node 基础镜像一致；项目新增层的 **145 个应用文件**与 Git 提交逐字节匹配，没有额外文件或 whiteout 删除记录。应用文件摘要按路径排序后形成的清单 SHA256 为 `8ad47a2d44003cd841882077b03ecb29be06f6654b887667da6fe244ac5309b5`。

应用文件及目录为 root 所有、组和其他用户不可写。非 root 实测核对 `/app`、`package.json`、`src`、`server.js`、`public` 和 `index.html` 六处写权限均被拒绝，`/data` 与 `/run/panel-key` 可写。新增层中的 `/etc` 只有 root 所有、0755 的目录元数据。

该镜像在 Linux/amd64、Docker Compose v5.8.1 的隔离 HTTPS 部署中 **13/13 通过**，运行包版本为 `0.1.1-hardened.9`。覆盖受信任本地 CA、静态资源、HTTPS 初始化和 Secure Cookie、错误 Origin、CSRF、TOTP 重放及未登录请求拒绝、无邮箱 API Token 初始化、加密存储与独立密钥卷、重启恢复、容器限制及回环入口，以及公网白名单允许/拒绝与伪造转发头拒绝。临时容器、卷、网络清理后均为空。

前两次部署验收在本机内存与 I/O 压力下等待容器健康状态超时，失败记录已保留。串行执行并将 Compose 就绪等待延长到 180 秒后完成；镜像内 5 秒健康检查及全部验证断言保持不变。

## 安装向导补充复核

同日新增的安装向导与统一管理命令来自提交 [`08b8abfb9a3feab4d62fb72715c65bf96fe7173d`](https://github.com/bobvhfhh/baize-network-hardened/commit/08b8abfb9a3feab4d62fb72715c65bf96fe7173d)。面板运行代码与上述 `.9` 验证版本相同，新增入口复用原有固定提交构建和两套 Compose 配置。

1. **安装入口与输入检查**：Git clone 后执行本地脚本；先检查工具、Compose 版本、干净的安装文件与已有部署。逐字段解析 `.env.install`，不执行配置内容；校验域名、IP/CIDR、端口、完整镜像 ID 与安装提交。管理命令固定项目及 Compose 文件，采用保存的域名、白名单和端口。
2. **独立交叉复核**：修复首次启动过早读取 CA 的竞态、公网 HTTP 错误误报成功，以及读取初始化口令失败后仍显示完成的问题。本地入口须返回 200；公网入口须验证本机域名 TLS，且仅接受健康面板的 200 或白名单拒绝的 403。
3. **回归与真实安装**：`bash test/installer.sh` 的 **91/91 场景通过**，覆盖本地/公网选择、配置注入拒绝、已有部署保护、失败恢复、HTTPS 状态与固定配置管理。Linux/amd64、Compose v5.8.1 的全新临时 checkout 完成真实本地 HTTPS **18/18 检查**，包括初始化口令、受信任 CA、镜像 revision、重复运行、日志、重启、停止再启动、数据/密钥卷保留及回环监听。临时容器、网络和卷均清理成功。

本轮安装实测镜像为 `sha256:c849811b1a05f6860ce94c5854e95ce107f85ea590f224a69ac6643515812c3b`，revision 与安装提交一致。公网向导的输入、配置、TLS 失败及 200/403/404/500/502 响应路径由 fixture 覆盖。八个 shell 文件语法、Python fixture 语法、actionlint 和补丁空白检查通过；安装回归已接入 GitHub Actions。

## 契约与来源

- [Cloudflare Ruleset 追加规则](https://developers.cloudflare.com/ruleset-engine/rulesets-api/add-rule/)：使用实际规则集 ID 的 `/rulesets/{ruleset_id}/rules` 接口。
- [Cloudflare 官方 Ruleset SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/rulesets/rules.ts)：规则集响应、规则 ref 与缓解时长字段。
- [Cloudflare 官方旧防火墙 SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/firewall/rules.ts)：旧版端点停用及 410 返回说明。
- [Docker 构建上下文](https://docs.docker.com/build/concepts/context/)：本地目录及 tar 归档上下文的处理方式。

Cloudflare 写操作使用合成响应；HTTPS 部署验收使用临时管理员和合成 API Token。
