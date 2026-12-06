# Cloudflare Preferred Panel 加固版

一个通过 Docker 部署的 Cloudflare 第三方管理面板，支持多账号切换、DNS、域名配置、Workers、Pages、D1、R2、KV、Tunnels 和 SaaS 加速工作流。

本项目复刻自 [baize-projects/network](https://github.com/baize-projects/network) 的 `main` 分支，基于提交 [`9ec46c492c9a6053019ad5529fa63b96d628b97d`](https://github.com/baize-projects/network/commit/9ec46c492c9a6053019ad5529fa63b96d628b97d) 继续开发，保留上游源码历史与 `heichi233` 的 MIT 署名。

仓库名 `baize-network-hardened` 中，`baize` 是“白泽”的拼音，`network` 意为“网络”；保留这两个词用于标明上游来源，`hardened` 表示增加了认证、凭据与部署加固。当前版本为 **`0.1.1-hardened.9`**，源码维护于 [bobvhfhh/baize-network-hardened](https://github.com/bobvhfhh/baize-network-hardened)。

## 功能

- **初始化与登录**：一次性初始化口令、管理员账户、强制 TOTP 双因素认证、HttpOnly 随机会话与登录后写操作的 CSRF 校验。
- **多账号管理**：保存多个 Cloudflare 账号，登录后在顶部切换；新账号默认使用限定权限的 API Token，同时兼容 Global API Key。
- **域名与 DNS**：读取、新增 Zone；新增、编辑、删除及批量管理 DNS 记录，支持按类型、域名和内容/IP 搜索。
- **单域名配置**：管理 SSL/TLS、缓存、防火墙、统计分析、页面规则和证书。
- **Workers 与开发资源**：管理 Worker 脚本、路由、自定义域、绑定、Secrets、定时任务，以及 Pages、D1、R2、KV、Tunnels 和 Worker 模板。
- **SaaS 加速与 Worker 优选**：显式选择优选域名，SaaS 加速需填写经过校验的自有回退源。
- **数据与历史**：SQLite 持久化、scrypt 密码哈希、AES-256-GCM 敏感字段加密和管理操作结果记录。

### 本版加固

| 项目 | 当前行为 |
| --- | --- |
| 新管理员 2FA | TOTP 密钥须为合法 Base32，解码后至少 128 位；密钥格式或验证码错误时不创建管理员 |
| 登录限流 | 统一用户名规范化；每个账号与来源地址组合默认 15 分钟 8 次，同一来源地址共 30 次，成功登录也计入地址预算 |
| 限流存储 | 过期清理，每个限流器最多 10,000 个桶；满额时拒绝新桶，保留已有计数 |
| Cloudflare 凭据 | 默认使用 API Token；单次请求只采用一种认证方式，默认只向官方 HTTPS API 发送凭据，自定义 HTTPS 地址须显式启用；拒绝 API 重定向，响应与错误信息过滤凭据；已删除的账号选择可通过退出、重新登录或明确切换恢复 |
| 加速配置 | 优选域名由用户填写；SaaS 回退源需属于当前 Zone，并已有开启代理的 A、AAAA 或 CNAME 记录；自定义主机名预检失败时停止全部写入 |
| 默认入口 | 宿主机仅开放 `127.0.0.1:8443` 的 HTTPS 入口，远程管理通过 SSH 隧道 |
| 公网入口 | 可选域名 HTTPS 配置，必须填写可信 IP/CIDR 白名单；未命中返回 403 |
| 容器与密钥 | 应用以非 root 用户运行，根文件系统只读、移除 capabilities，数据库与加密密钥分卷保存；启动前校验已有密文，密钥缺失或错误时拒绝启动 |
| 来源与 Cookie | 本地来源固定到配置的 `HOST:PORT`，动态端口在监听后同步到路由校验；无效 `PUBLIC_ORIGIN` 拒绝启动；非回环监听强制 HTTPS 来源和 Secure Cookie |
| Cloudflare 请求 | 超时覆盖完整响应体；JSON 失败或损坏响应返回错误，KV 写入读取成功确认，开发资源列表检测重复游标并限制页数 |
| KV/R2 资源键 | 读取、保存与删除保留原始键名；控制字符键以 JSON 字符串显示和编辑，避免浏览器规范化后操作其他键 |
| KV 列表 | 支持游标分页、空页后继续加载与失败重试；精确键名去重，切换资源后丢弃旧响应 |
| Worker 绑定与代码 | 名称区分大小写，变量与 Secret 值保留空白；设置按官方 multipart 契约提交，既有 Secret 与高级绑定通过继承保留；代码上传保留静态资源、绑定及兼容配置，读取失败时停止写入 |
| Worker 编辑格式 | 单文件 JavaScript 编辑器；按官方脚本类型读取，拒绝把多文件 MIME 响应作为单个脚本部署 |
| Worker 并发写入 | 绑定表单提交单项变更，服务端基于最新配置继承其余绑定；代码、设置、Secret 增删与删除按账号和 Worker 串行，失败后释放队列 |
| Pages 构建配置 | 从成功读取的配置预填，仅提交实际变更；单独修改生产分支保留构建命令与目录，支持明确清空字段 |
| KV 文本保真 | 前导换行、CRLF、CR 和 NUL 用 JSON 字符串编辑；读取保留 UTF-8 BOM，无效 UTF-8 停止文本读取，失败读取清空保存目标 |
| DNS 批量管理 | 写入前校验整批记录及字段类型、删除 ID；兼容数组和对象格式，MX 简写保留优先级 `0`、`1` |
| 编辑与切换 | Workers、KV、R2、D1、Pages 和 Tunnels 的请求绑定发起时账号及资源；旧响应不能覆盖新编辑器，加载新列表前移除旧行 |
| 域名操作一致性 | DNS、自动优化、缓存、SSL、防火墙、页面规则和证书核对账号、Zone 与页面代次；同组写入串行，手动刷新不能接管写锁，提交内容在重绘前读取 |
| 多标签页与会话 | 业务请求携带页面选中的账号身份；其他标签页已切账号时返回 409，刷新后再操作；退出与会话过期清空旧数据和请求头 |
| Tunnel Token 与辅助页面 | 从成功 JSON 的字符串 result 读取连接 Token；加速部署保留提交快照与同域名操作锁，统计与历史仅采用当前请求结果 |
| HTTP 输入 | 普通接口要求 JSON 对象；DNS 批量接口保留数组兼容，错误结构统一返回 400 |
| 自动优化与删除 | 切换页面规则仅修改状态，防火墙仅管理面板标识规则；加速域名查询发生非 404 错误或主机名删除失败时保留 DNS |
| 敏感写入错误 | Worker Secret、含 Secret 的设置、脚本上传、Tunnel 密钥和证书私钥的上游失败使用固定文案，操作历史保留状态码 |
| 新版 WAF | 使用实际 ruleset ID 新增规则，以唯一 ref 核对结果；保留零秒缓解时长；旧版防火墙接口停用时现代 WAF 与速率限制规则仍可管理 |
| 构建来源 | 本地与 CI 从同一个完整 Git 提交生成允许列表归档；未提交运行代码拒绝正式构建，应用文件归 root 所有 |
| 构建与发布 | Node、Caddy 镜像及 Actions 固定摘要或提交；测试和镜像构建使用独立 runner，Dockerfile RUN 禁用网络；仅允许 `main` 与 `v*` 标签发布，实际 Docker Hub Token 仅在登录步骤读取 |

## 界面预览

以下图片沿用上游版本，使用本地模拟数据生成。加固版的账号表单新增 API Token 选项，加速表单增加显式优选域名和 SaaS 回退源校验。

### 域名列表

![域名列表](./docs/screenshots/domain-list.jpg)

### DNS 记录

![DNS 记录](./docs/screenshots/dns-records.jpg)

### 一键加速

![一键加速](./docs/screenshots/speed-deploy.jpg)

### Worker 优选

![Worker 优选](./docs/screenshots/workers-preferred-route.jpg)

## Docker 部署

需要 Git、Docker Engine 和 **Docker Compose 2.24.4 或更新版本**。构建时需要拉取固定摘要的基础镜像，面板运行时需能访问 Cloudflare API。

### 本地 HTTPS

```bash
git clone https://github.com/bobvhfhh/baize-network-hardened.git
cd baize-network-hardened
sh scripts/build-hardened.sh
docker compose --env-file .env.image up -d --wait
```

构建需在 Git checkout 中执行；修改运行代码或构建脚本后先提交，再运行构建。脚本只归档该提交中允许的文件，忽略文件和工作目录中的额外内容不进入镜像。生成的不可变镜像 ID 写入 `.env.image`，Compose 使用该 ID 启动，该文件与当前机器上的本地镜像配套使用。

默认地址为 **`https://localhost:8443`**，证书由该部署的 Caddy 本地 CA 签发。导出公共 CA 证书，导入访问端浏览器或操作系统的受信任根证书：

```bash
mkdir -p artifacts
docker compose --env-file .env.image cp proxy:/data/caddy/pki/authorities/local/root.crt artifacts/panel-local-ca.crt
curl --cacert artifacts/panel-local-ca.crt https://localhost:8443/api/session/status
```

### 远程 VPS：HTTPS + SSH 隧道

在 VPS 上完成构建和启动后，将 `artifacts/panel-local-ca.crt` 复制到客户端并导入信任。在客户端运行：

```bash
ssh -N -L 8443:127.0.0.1:8443 用户名@服务器地址
```

浏览器打开 **`https://localhost:8443`**。浏览器使用的端口、SSH 转发端口和 `PANEL_HTTPS_PORT` 应保持一致，确保请求来源与 `PUBLIC_ORIGIN` 匹配。更换端口的步骤见 [部署文档](./DEPLOYMENT.md#本地-https-与-ssh-访问)。

### 可选：公网域名 HTTPS + IP 白名单

将自己的管理域名以 **DNS-only** 方式解析到服务器，并确保宿主机 80/443 端口可用。在项目目录设置实际域名和可信客户端出口 IP/CIDR，多个地址以空格分隔：

```bash
export PANEL_DOMAIN=panel.example.com
export PANEL_ALLOWED_CIDRS='203.0.113.8/32 2001:db8::8/128'
docker compose --env-file .env.image -f compose.yaml -f compose.https.yaml config -q
docker compose --env-file .env.image -f compose.yaml -f compose.https.yaml up -d --wait
```

示例域名和 IP 需替换为实际值。Caddy 通过 80/443 完成域名证书申请，面板地址为 `https://你的管理域名`。白名单检查与 Caddy 建立连接的来源 IP，不信任客户端提供的转发头；未命中白名单的请求返回 403。公网模式的日常管理命令也需携带上述两个 `-f` 参数。

完整入口配置、数据迁移、备份和回退步骤见 [DEPLOYMENT.md](./DEPLOYMENT.md)。

## 首次初始化

1. 在服务器的项目目录读取一次性口令：

   ```bash
   docker compose --env-file .env.image exec panel cat /data/setup-token.txt
   ```

2. 通过已配置的 HTTPS 入口打开面板，在第 1 页输入初始化口令。
3. 生成 TOTP 密钥，保存到身份验证器；设置管理员用户名和密码，输入当前 6 位验证码确认绑定。
4. 第 2 页默认选择 **API Token**，填写账号名称和 Token；选择 Global API Key 模式时填写邮箱和 Key。
5. 保存后进入面板，可继续添加账号并在顶部切换。

完整初始化口令保存在容器内文件中，启动日志提供掩码和读取提示。后续登录使用管理员用户名、密码和 TOTP 验证码。若初始化第 2 页缺少管理员会话，使用页面中的“恢复管理员会话”登录后继续。

Token、Global API Key 和 TOTP 密钥加密保存在 SQLite 中；默认 Compose 将加密密钥单独保存到 `panel-key` 卷。账号查询接口不返回 Token 或 Key。

## Cloudflare 最小权限

在 [Cloudflare API Token 页面](https://dash.cloudflare.com/profile/api-tokens) 创建适合实际管理范围的 Token。

仅管理指定域名的 DNS 时，可使用：

| 设置 | 选择 |
| --- | --- |
| 权限 | `Zone / Zone / Read` |
| DNS 权限 | `Zone / DNS / Edit`；只查看时选择 `Read` |
| Zone Resources | `Include / Specific zone`，选择实际管理的域名 |

初始化时选 API Token 模式，无需填写 Cloudflare 邮箱。Workers、Pages、D1、R2、KV、Tunnels、证书和 SaaS 功能，按实际使用情况增加对应 Account 或 Zone 权限。部分功能还取决于 Cloudflare 套餐与功能开通状态；权限不足时，界面显示对应的 Cloudflare API 错误。

## 一键加速与 Worker 优选

优选域名需由你明确填写。访问域名会写为指向该目标的 **DNS-only CNAME**，因此应使用自己控制或明确信任的解析目标。

SaaS 一键加速还需要满足以下条件：

- 当前 Zone 已存在自己的回退源域名，并配置开启代理的 A、AAAA 或 CNAME 记录。
- 回退源属于当前 Zone，且不同于本次访问域名。
- Cloudflare for SaaS 已具备所需能力，账号凭据具备相应权限。

面板读取实际 Zone 和 DNS 记录，校验通过后设置 SaaS fallback origin，并创建或更新访问域名对应的 custom hostname。修改 Zone 的 fallback origin 会影响使用默认回退源的其他 custom hostname，需与这些站点的回源配置保持一致。Worker 优选同样要求显式填写优选域名。

## 常用操作

以下命令用于默认本地 HTTPS 配置；公网模式使用相同的 `--env-file`，并补上 `-f compose.yaml -f compose.https.yaml`。

### 日志与运行状态

```bash
docker compose --env-file .env.image ps
docker compose --env-file .env.image logs --tail 100 panel proxy
```

### 停止与启动

```bash
docker compose --env-file .env.image stop
docker compose --env-file .env.image up -d --wait
```

### 更新与回退

先备份数据库和对应密钥，保留当前镜像 ID，再更新源码并构建：

```bash
cp .env.image .env.image.previous
git pull --ff-only
sh scripts/build-hardened.sh
docker compose --env-file .env.image up -d --wait
```

回退时先保存当前镜像配置，再将上一版恢复到日常使用的 `.env.image`：

```bash
cp .env.image .env.image.before-rollback
cp .env.image.previous .env.image
docker compose --env-file .env.image up -d --wait
```

涉及数据库格式变化时，同时恢复对应版本的数据和密钥。数据库备份、旧部署迁移及密钥权限要求见 [数据迁移与密钥](./DEPLOYMENT.md#数据迁移与密钥)。

### 数据卷与备份

SQLite 保存在 `panel-data` 卷，加密密钥保存在 `panel-key` 卷。备份前停止 panel，使 SQLite 完成关闭，再分别备份数据与密钥并限制访问。恢复时必须使用与数据库对应的密钥；`docker compose down -v` 会删除命名卷及其中的数据。

### 运行参数

| 参数 | 默认值或 Compose 行为 |
| --- | --- |
| `PANEL_HTTPS_PORT` | `8443`，本地 HTTPS 的宿主端口与浏览器访问端口 |
| `PUBLIC_ORIGIN` | Compose 根据本地端口或公网域名生成 HTTPS 来源；原生启动留空时固定为配置的 loopback `HOST:PORT`，浏览器需使用该准确地址；非回环监听需设置浏览器访问的 HTTPS 来源、启用 `SECURE_COOKIES=true`，并通过 TLS 反向代理访问 |
| `SECURE_COOKIES` | Compose 中为 `true` |
| `TRUST_PROXY_HEADERS` | `false` |
| `RATE_LIMIT_ATTEMPTS` | `8`，账号与来源地址组合的登录次数 |
| `RATE_LIMIT_ADDRESS_ATTEMPTS` | `30`，同一来源地址的登录总次数 |
| `RATE_LIMIT_WINDOW_MS` | `900000`，15 分钟 |
| `RATE_LIMIT_MAX_BUCKETS` | `10000`，每个限流器的最大桶数 |
| `ENABLE_D1_SQL_CONSOLE` | `false`，关闭手写 SQL |
| `ENABLE_D1_SQL_MUTATIONS` | `false`，关闭写入和 DDL |

`PANEL_HTTPS_PORT` 在 Compose 启动前设置。表中其余应用参数由 `compose.yaml` 的 `environment` 配置；按需求调整相应字段。地址限流按 socket 来源计数，经同一个反向代理访问的用户共享代理地址的预算。D1 控制台开启后默认允许单条 SELECT/WITH 查询，写入操作还需单独开启 mutations。

## 项目结构

```text
src/
  app.js                    # HTTP 应用组装
  bootstrap.js              # 服务与依赖组装
  server.js                 # 监听与启动入口
  config/                   # 运行配置
  controllers/              # HTTP 控制器
  routes/                   # API 路由、鉴权与 CSRF
  services/                 # 认证、限流、SQLite 与 Cloudflare 服务
  middleware/               # 静态文件处理
  lib/                      # HTTP、安全头与通用工具
public/                     # 浏览器静态资源
deploy/                     # 本地与公网 Caddy 配置
scripts/                    # 镜像构建与 JavaScript 语法检查
test/                       # Node.js 回归测试
compose.yaml                # 回环 HTTPS + SSH 访问
compose.https.yaml          # 公网 HTTPS 与 IP 白名单覆盖配置
DEPLOYMENT.md               # 部署、迁移、备份与回退
```

## 开发与验证

使用 Node.js 24，在项目根目录运行：

```bash
npm run check
npm test
sh test/build-context.sh
```

测试使用临时 SQLite 和本地模拟 Cloudflare API，覆盖登录限流、API Token 认证、旧数据库迁移、凭据过滤、来源校验、DNS、开发资源和加速配置。`npm run check` 逐文件检查 `src`、`public`、`test` 和 `scripts` 中的 JavaScript，发现语法错误即以非零状态退出。

**`0.1.1-hardened.9` 于 2026-12-06 的验证结果：**

| 验证 | 结果与条件 |
| --- | --- |
| Node.js 回归测试 | **485 项通过，0 失败**；固定摘要的官方 Node 24.23.0 容器、网络禁用、源码只读、非 root |
| 前端请求与表单 | Chromium 140 的 **3/3 场景通过**；1 次原生表单提交、1 次选择变更，55 个前端 JavaScript 摘要与冻结代码一致，真实 API 网络请求为 0 |
| 镜像内容与权限 | **145 个应用文件**与产品提交逐字节一致，9 层摘要重算通过；应用为 root 所有，非 root 写入被拒绝 |
| 隔离 HTTPS 部署 | **13/13 通过**；初始化、会话与加密存储、重启恢复、回环入口、公网白名单允许/拒绝及伪造转发头拒绝；临时项目已清理 |
| 敏感错误与历史 | 真实本地 HTTP 回归覆盖 Worker Secret、含 Secret 的设置、源码上传、Tunnel 密钥及证书私钥；保留错误状态，响应与历史均不含合成敏感值 |
| SaaS 预检 | 13 项独立探针通过：查询拒绝、限流、超时及损坏记录均零写入；合法创建与更新仅查询一次主机名 |
| WAF 契约 | 新增规则使用实际 ruleset ID 与唯一 ref，表单零秒保存为 0，旧接口停用后新版仍可提交 |
| 构建上下文 | 临时 Git fixture 验证精确提交归档、导出属性隔离、未提交与忽略的运行代码拒绝、未知类型及符号链接拒绝、构建失败保留原镜像配置 |
| 语法与配置 | JavaScript 逐文件语法、四个 shell 脚本语法、actionlint、本地和公网两套 Compose 配置、补丁空白检查通过 |

当前版本三次复核的修复内容、来源核对与重现方法见[安全复核与验证记录](./docs/SECURITY-REVIEW.md)。Cloudflare 写操作通过本地模拟 API 回归，部署检查使用合成管理员和 API Token。

## 许可与致谢

本项目沿用 [MIT License](./LICENSE)，保留原作者 **`Copyright (c) 2026 heichi233`** 及许可正文。

感谢 [baize-projects/network](https://github.com/baize-projects/network) 提供原始面板、功能实现和界面截图。本仓库在其源码历史上维护凭据、登录、加速配置和部署流程的加固变更，完整基线和差异说明见[复刻来源与维护说明](./docs/UPSTREAM.md)。
