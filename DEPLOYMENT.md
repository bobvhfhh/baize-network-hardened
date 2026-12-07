# Docker 部署

默认链路为 `浏览器 → 本机或 SSH 隧道 → 127.0.0.1:8443 的 HTTPS 入口 → Docker 私网中的面板`。应用不发布宿主机端口，SQLite 与加密密钥分别保存在 `panel-data`、`panel-key` 卷中。

## 安装前准备

服务器需要 Bash、Git、curl、`sha256sum`、**Docker Engine 28.0.0+ 稳定版** 和 **Docker Compose 2.24.4+**。Ubuntu / Debian 的 `sha256sum` 随 coreutils 提供。需要能访问 GitHub 和基础镜像仓库；面板运行时需要能访问 Cloudflare API。

Ubuntu / Debian 可先安装 Git 和 curl：

```bash
sudo apt update
sudo apt install -y git curl
```

Docker 按对应系统的[官方安装说明](https://docs.docker.com/engine/install/)安装，同时安装 [Compose 插件](https://docs.docker.com/compose/install/linux/)。完成后检查：

```bash
docker version --format '{{.Server.Version}}'
docker compose version
```

这两条命令应能以安装面板时的同一账号运行，服务端与 Compose 均需达到上述版本。Docker Engine 28.0.0 修复了旧版中同一二层网络主机可访问 localhost 发布端口的问题，详见[官方端口发布说明](https://docs.docker.com/engine/network/port-publishing/)。安装向导及管理脚本的启动、重启和应用配置命令会检查服务端版本；旧版本仍可查看状态、日志、初始化口令、导出公共 CA 和停止服务。

## 安装向导

在服务器终端运行：

```bash
git clone --depth 1 --branch main https://github.com/bobvhfhh/liangyi-network.git && bash liangyi-network/scripts/install.sh
```

向导提供两种入口：

| 选择 | 准备内容 | 访问方式 |
| --- | --- | --- |
| `1`：公网域名 | DNS-only 解析到本机的管理域名、允许访问的客户端公网 IP / CIDR、可用的 80/443 端口 | 自动申请公开信任的 HTTPS 证书，只允许白名单来源访问 |
| `2`：本地 HTTPS，默认 | 远程访问时需要 SSH 账号 | 本机或 SSH 隧道访问 `https://localhost:8443`，访问电脑需信任导出的公共 CA |

安装器依次构建固定提交镜像、启动服务并检查 HTTPS，成功后显示地址和一次性初始化口令。本地 HTTPS 最长等待 30 秒，短暂握手或连接失败会重试；证书校验失败与 HTTP 错误会直接显示失败。本地模式还会导出 `artifacts/panel-local-ca.crt` 并显示 SSH 隧道命令。将这个公共证书复制到访问电脑，导入浏览器或操作系统的受信任根证书，再打开面板。

中断后，在项目目录直接运行 `bash scripts/install.sh`，会沿用原配置继续。Docker 中的安装所有权卷锁定此物理项目目录；不要从另一 checkout 启动同名项目。`.9` 旧安装只会在现存 Compose 容器明确指向当前目录时自动登记，并保留已有命名数据卷。旧资源只有卷或网络、已无容器证明来源时会停止，请先在原部署目录恢复容器。状态、日志和停止命令按固定项目标签工作，安装配置损坏时仍可使用。运行 `bash scripts/panel.sh --help` 显示全部命令。

### 无交互安装

在项目目录运行，按实际情况选择一条：

```bash
# 没有域名，指定本地 HTTPS 端口
bash scripts/install.sh --local --port 8443

# 有域名，将示例域名和 IP 换为实际值
bash scripts/install.sh --public --domain panel.example.com --allow '203.0.113.8/32 2001:db8::8/128'
```

白名单可填写 IPv4、IPv6 或 CIDR，多个条目用空格分隔；不接受 `/0`。参数仅用于首次选择配置，安装中断后用不带参数的命令继续。

### 保存配置与更换入口

向导将入口配置写入本机的 `.env.install`，镜像 ID 保存为 `.env.image`。这两个文件均不提交到 Git。管理脚本会读取并校验它们，再使用对应的 Compose 文件；换终端后仍使用原配置。

更换域名、白名单或本地端口时，先备份 `.env.install`，再编辑对应字段：

| 字段 | 值 |
| --- | --- |
| `PANEL_INSTALL_MODE` | `local` 或 `public` |
| `PANEL_HTTPS_PORT` | 本地模式端口，1024–65535，默认 `8443` |
| `PANEL_DOMAIN` | 公网模式的小写管理域名，不带协议或路径；本地模式留空 |
| `PANEL_ALLOWED_CIDRS` | 公网模式的可信 IP / CIDR，以空格分隔；本地模式留空 |
| `PANEL_INSTALL_REVISION` | 首次安装的完整提交 ID，用于核对同一次安装的中断恢复 |

保留文件中的全部字段，值直接写在 `=` 后，不添加 shell 命令或引号。修改完成后运行 `bash scripts/panel.sh start`；若改动本地或公网 Caddyfile，接着运行 `bash scripts/panel.sh apply` 强制重建代理并检查 HTTPS 入口。切换到公网模式前完成 DNS 与端口准备；切换到本地模式后，运行 `bash scripts/panel.sh ca` 导出公共 CA，并按新端口建立 SSH 隧道。

安装向导会检查已有的 `.env.image` 及同名项目资源。已有手动部署应继续使用原目录和原 Compose 参数，按后文管理、备份或迁移，避免新安装接管已有数据卷。

## 手动部署说明

以下章节供手动 Compose 部署使用；通过向导安装的日常操作使用 `scripts/panel.sh`，它会自动带上已保存的入口配置。

## 本地 HTTPS 与 SSH 访问

在项目根目录运行：

```bash
sh scripts/build-hardened.sh
docker compose --env-file .env.image up -d --wait
```

Node 基础镜像和 Caddy 镜像均固定 SHA256。构建需在 Git checkout 中执行；自定义的运行代码和构建脚本先提交，再运行构建。脚本从完整提交 SHA 导出允许的运行文件，不打包工作目录里的额外文件；未提交、新增或被忽略的运行代码会使构建停止。Docker 构建失败时保留原 `.env.image`，成功后将不可变镜像 ID 写入该文件。应用程序和静态文件归 root 所有，数据与密钥目录归非 root 的 `node` 用户所有。

默认入口为 `https://localhost:8443`，使用 Caddy 本地 CA。取出公共 CA 证书并导入浏览器或操作系统的受信任根证书：

```bash
mkdir -p artifacts
docker compose --env-file .env.image cp proxy:/data/caddy/pki/authorities/local/root.crt artifacts/panel-local-ca.crt
curl --cacert artifacts/panel-local-ca.crt https://localhost:8443/api/session/status
```

在远程 VPS 运行时，把公共 CA 证书复制到客户端，在客户端建立隧道：

```bash
ssh -N -L 8443:127.0.0.1:8443 用户名@服务器地址
```

浏览器仍使用 `https://localhost:8443`。改变本地 HTTPS 端口时，应同时用 `PANEL_HTTPS_PORT` 设置宿主机映射和应用 PUBLIC_ORIGIN，例如：

```bash
export PANEL_HTTPS_PORT=9443
docker compose --env-file .env.image up -d --wait
```

此时 SSH 隧道两端也使用 9443，浏览器打开 `https://localhost:9443`，使端口与 PUBLIC_ORIGIN 一致。后续启动、升级和管理命令需保留同一个 `PANEL_HTTPS_PORT` 值；换终端后先重新执行上述 `export`。

## 初始化与账号权限

向导部署使用 `bash scripts/panel.sh token` 读取一次性口令。手动部署运行：

```bash
docker compose --env-file .env.image exec panel cat /data/setup-token.txt
```

在初始化页面创建管理员，保存 TOTP 密钥并输入当前验证码确认绑定。下一页默认选择 API Token，填写账号名称与 Token，邮箱仅用于 Global API Key 模式。账号列表不返回 Token 或 Key。

DNS Token 可按以下方式创建：

- Zone / Zone / Read。
- Zone / DNS / Edit；只查看记录时使用 Read。
- Zone Resources 选择 Include / Specific zone，限定实际管理的域名。

其他功能按实际需求增加对应权限。API 请求不会自动扩大 Token 权限。客户端按 Token 或 Global Key 选择单一认证方式，并拒绝 API 重定向。

## Cloudflare API 地址

默认 `CLOUDFLARE_API_ENDPOINT_MODE=official`，凭据只发送到 `https://api.cloudflare.com/client/v4`。启动时拒绝其他接收地址、用户信息、查询参数、片段和歧义路径，请求不能跳出配置的路径前缀。

需要自有 HTTPS API 网关时，明确设置 `CLOUDFLARE_API_ENDPOINT_MODE=custom-https` 及 `CLOUDFLARE_API_BASE_URL`。该网关会收到 Cloudflare 凭据，应由你控制。离线测试可显式使用 `loopback-http`，仅接受字面地址 `127.0.0.1` 或 `[::1]` 的本机 HTTP 服务。Compose 需在 `services.panel.environment` 中声明这两个变量；仅在宿主机 export 不会传入容器。

## 公网域名 HTTPS 与 IP 白名单

有真实域名和固定管理出口 IP 时，可使用 `compose.https.yaml`。先把域名解析到目标服务器，填写实际面板域名与可信 IP/CIDR；多个地址使用空格分隔：

```bash
export PANEL_DOMAIN=panel.example.com
export PANEL_ALLOWED_CIDRS='203.0.113.8/32 2001:db8::8/128'
docker compose --env-file .env.image -f compose.yaml -f compose.https.yaml config -q
docker compose --env-file .env.image -f compose.yaml -f compose.https.yaml up -d --wait
```

示例中的域名与文档地址需要替换。入口使用宿主机 443，80 用于 ACME 验证。Caddy 为该域名自动申请证书；未命中白名单的请求返回 403。应用 PUBLIC_ORIGIN 与该 HTTPS 域名一致，Cookie 带 Secure。

白名单检查与 Caddy 建立 TCP 连接的来源地址，不信任客户端提交的转发头。该部署模式下，管理域名应使用 DNS-only 解析；启用 Cloudflare 代理或额外 CDN 后，看到的会是代理出口地址，需要重新设计可信代理链。

运行后可从可信与非可信网络分别请求 `/api/session/status`，核对成功与 403。停止服务时使用相同的 `--env-file` 和两个 `-f` 参数。

## 加速配置

一键加速表单需要显式输入 `optimizedDomain` 与 `fallbackOrigin`：

- 优选域名是访问域名 CNAME 的目标，应由你控制或明确决定信任。
- 回退源必须属于当前 Zone，且已有代理开启的 A、AAAA 或 CNAME 记录，不能与访问域名相同。
- 服务端先查询权威 Zone、DNS 记录和当前自定义主机名，校验通过后才进行 Cloudflare 写入。自定义主机名查询被拒绝、超时或结果损坏时，DNS、SSL 与 Zone 回退源保持原样。
- 面板不再自动创建 `saas.<zone> → 6.6.6.6`，也不预填第三方优选域名。

现存加速记录仍可查看和删除。变更 SaaS fallback origin 会影响该 Zone 中使用默认回退源的 custom hostname，填写前应确认这些站点使用的回源配置。

## 限流与监听

| 参数 | 默认值 | 行为 |
| --- | --- | --- |
| RATE_LIMIT_ATTEMPTS | 8 | 账号与来源地址组合在窗口内的登录次数 |
| RATE_LIMIT_ADDRESS_ATTEMPTS | 30 | 同一来源地址在窗口内的登录总次数，成功也计数 |
| RATE_LIMIT_WINDOW_MS | 900000 | 15 分钟窗口 |
| RATE_LIMIT_MAX_BUCKETS | 10000 | 每个限流器的最大桶数；满额时拒绝新桶 |
| HOST | 原生 Node 与镜像默认 127.0.0.1；Compose 在容器私网中设为 0.0.0.0 | 应用监听地址 |
| PUBLIC_ORIGIN | Compose 自动设置；原生 loopback 启动留空时默认取配置的 HOST 与 PORT | 浏览器访问面板的固定来源；无效显式值会拒绝启动；非回环监听必须设置 HTTPS 来源 |
| SECURE_COOKIES | Compose 为 true | 会话 Cookie 仅经 HTTPS 发送 |
| TRUST_PROXY_HEADERS | false | 默认不从转发头推断来源 |

Compose 中 panel 监听 0.0.0.0 以接收同网络 Caddy 反向代理的请求，panel 端口不映射到宿主机；Caddy 是唯一 TLS 入口。直接运行镜像时默认只监听容器回环地址。若主动改为非回环监听，需配置 HTTPS `PUBLIC_ORIGIN`、启用 Secure Cookie，并将应用 HTTP 端口放在 TLS 反向代理后。地址限流按 socket 来源计数，因此经同一个反向代理访问的用户共享代理地址的登录预算。

## 数据迁移与密钥

旧数据库会自动迁移新增的认证类型和 Token 字段，原有 Global API Key 账号及密文保持可读。数据库迁移前先备份。

管理员表会新增 TOTP 已用计数器。为避免升级前仍有效的验证码被再次使用，迁移时将旧管理员的计数器推进到当前窗口之后；升级后的首次登录请等待新的 TOTP 验证码生效，等待时间少于约 60 秒。

已有部署的加密密钥必须与原数据库一起保留。原默认密钥为 `/data/secret.key`，新 Compose 使用独立卷中的 `/run/panel-key/secret.key`。迁移时，在启动新容器前把原密钥复制到这个位置，文件所有者设置为 UID/GID 1000、权限 0600。不能为已有数据库生成新密钥。

启动时会在数据库迁移前校验已有管理员 TOTP、API Token 和 Global API Key 的密文。密钥缺失、长度不足或与数据不匹配时，面板拒绝启动，并提示恢复原密钥。恢复对应密钥后，重新执行 `docker compose --env-file .env.image up -d --wait`。

也可使用原密钥的只读挂载：在 `compose.yaml` 的 `services.panel.volumes` 增加密钥文件挂载，并在同一服务的 `environment` 中显式添加 `PANEL_SECRET_KEY_FILE`，值为容器内挂载路径。文件需可由 UID/GID 1000 读取。Compose 只向容器传入配置中声明的变量，因此在宿主机单独 `export PANEL_SECRET_KEY_FILE` 不会改变容器配置。修改后运行 `docker compose --env-file .env.image config -q` 和 `up -d --wait` 使配置生效。

备份时先停止 panel，让 SQLite 完成关闭，再复制数据目录和密钥。密钥备份应单独存放并限制访问；恢复必须使用对应密钥。默认卷名以 Compose 项目名为前缀，可通过 `docker volume ls` 核对。容器重建保留命名卷；`docker compose down -v` 会删除它们。

## 仓库改名后的已有安装

仓库已从 `bobvhfhh/baize-network-hardened` 改名为 `bobvhfhh/liangyi-network`。已有安装继续使用原目录（例如 `baize-network-hardened`），不要移动目录或重新 clone 安装。安装所有权绑定目录的物理路径，Docker 项目名、数据卷、数据库、密钥与 Cookie 名保持原值。

在原目录运行 `git remote -v`，找到指向自己复刻仓库的远端名，再更新它的地址。普通 clone 的远端名为 `origin`：

```bash
git remote set-url origin https://github.com/bobvhfhh/liangyi-network.git
```

如果远端名为 `publication`，将上面命令中的 `origin` 改为 `publication`，并将下方升级命令的 `git pull --ff-only origin main` 改为 `git pull --ff-only publication main`。指向上游 `baize-projects/network` 的远端继续保留。随后按下方步骤备份并更新。

已有 2FA 绑定继续有效；身份验证器中的旧显示名可以保留，新绑定显示“两仪”。

GitHub Actions 配置了 Docker Hub 凭据时，默认镜像仓库名跟随新的 GitHub 仓库名。已经使用固定镜像仓库的维护者，可将 `DOCKERHUB_REPOSITORY` Secret 显式设为原镜像仓库，继续向同一地址发布。

## 升级与回退

先停止 panel，备份数据库与对应密钥。向导部署可用 `bash scripts/panel.sh stop` 停止服务，备份方法见[数据迁移与密钥](#数据迁移与密钥)。

### 安装向导部署

在原项目目录保留镜像配置，再更新源码、构建并启动。首次从 `.9` 更新时，请在原安装目录运行，向导会校验 Compose 的工作目录标签后登记所有权；不要在另一目录重新 clone 后安装：

```bash
cp .env.image .env.image.previous
git pull --ff-only origin main
sh scripts/build-hardened.sh
bash scripts/panel.sh start
bash scripts/panel.sh apply
```

`.env.install` 中的域名、白名单和端口继续生效；其中的 `PANEL_INSTALL_REVISION` 用于首次安装的中断恢复。`apply` 只重建代理服务，使 Caddyfile 的挂载内容更新实际生效，并检查 HTTPS 入口。升级后使用管理脚本启动，不再用 `install.sh` 恢复旧安装。

回退镜像时：

```bash
cp .env.image .env.image.before-rollback
cp .env.image.previous .env.image
bash scripts/panel.sh start
```

### 手动 Compose 部署

保留旧 `.env.image` 和数据库备份，再更新、构建并启动：

```bash
cp .env.image .env.image.previous
git pull --ff-only origin main
sh scripts/build-hardened.sh
docker compose --env-file .env.image up -d --wait
docker compose --env-file .env.image up -d --force-recreate --wait proxy
```

回退时保存当前配置，再恢复上一版：

```bash
cp .env.image .env.image.before-rollback
cp .env.image.previous .env.image
docker compose --env-file .env.image up -d --wait
```

公网手动部署的启动命令需同时带上 `-f compose.yaml -f compose.https.yaml`，并保留域名与白名单环境变量；代理重建也必须使用这两个 Compose 文件和相同环境值。涉及不兼容数据库格式的回退，需同时恢复迁移前的数据库和对应密钥。本版 Token 表迁移保留旧账号，但旧上游版本不具备 Token 认证能力。

## 手写 D1 SQL

`ENABLE_D1_SQL_CONSOLE=false` 默认禁止手写 SQL。使用本文 Compose 时，在 `services.panel.environment` 中将该字段改为 `"true"`，再运行 `docker compose --env-file .env.image up -d --wait`。开启后默认只允许单条 SELECT/WITH，按 SQL 引号与注释语法校验；字符串中的注释符号不能隐藏写操作。同处的 `ENABLE_D1_SQL_MUTATIONS` 也改为 `"true"` 才允许写入和 DDL。维护结束后将相应字段恢复为 `"false"` 并重新启动。
