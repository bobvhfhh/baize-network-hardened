# Cloudflare Preferred Panel 加固版

基于 [baize-projects/network 的 main 提交 9ec46c4](https://github.com/baize-projects/network/commit/9ec46c492c9a6053019ad5529fa63b96d628b97d) 的 Cloudflare 管理面板，支持多账号、DNS、SSL/TLS、缓存、防火墙、Workers、Pages、D1、R2、KV、Tunnels 和 SaaS 加速配置。

此版本统一登录用户名规范化，增加地址总限流，支持限定资源的 Cloudflare API Token，并要求显式配置优选域名与 SaaS 回退源。

## 安全默认值

- 首次初始化要求一次性口令，并强制绑定 TOTP；管理员密码使用 scrypt 哈希。
- 新账号界面默认使用 API Token，可兼容既有 Global API Key 账号。Token 和 Key 使用 AES-256-GCM 加密保存，API 响应不返回凭据。
- 登录默认每个账号与来源地址组合 15 分钟 8 次，同一来源地址共 30 次；修改用户名或内部空白不会获得新的地址预算。
- 加速功能不预填第三方优选域名，不创建固定 IP 回退记录。SaaS 回退源必须是当前 Zone 中已存在、已代理的地址记录。
- Compose 默认只在宿主机 `127.0.0.1:8443` 提供 HTTPS；应用端口不发布到宿主机。可通过 SSH 隧道访问。
- 容器根文件系统只读、移除 capabilities，数据库和加密密钥分卷存放。Node、Caddy 镜像及 GitHub Actions 均固定内容摘要或提交编号。

## 启动

需要 Docker Engine 和 Docker Compose 2.24.4 或更新版本。运行目录为本项目根目录：

```bash
sh scripts/build-hardened.sh
docker compose --env-file .env.image up -d --wait
mkdir -p artifacts
docker compose --env-file .env.image cp proxy:/data/caddy/pki/authorities/local/root.crt artifacts/panel-local-ca.crt
docker compose --env-file .env.image exec panel cat /data/setup-token.txt
```

构建脚本把本地镜像的不可变 ID 写入 `.env.image`，Compose 使用该 ID 启动。把 `artifacts/panel-local-ca.crt` 导入客户端的受信任根证书后，打开 `https://localhost:8443`，用一次性口令创建管理员并绑定 2FA，再添加 Cloudflare 账号。

如果运行在远程 VPS，在客户端建立隧道后访问同一地址：

```bash
ssh -N -L 8443:127.0.0.1:8443 用户名@服务器地址
```

公网域名 HTTPS、访问白名单、数据迁移与备份见 [部署文档](DEPLOYMENT.md)。

## Cloudflare 权限

仅管理指定域名的 DNS 时，为 API Token 选择 `Zone / Zone / Read` 与 `Zone / DNS / Edit`，Zone Resources 限定为实际管理的域名。只需查看 DNS 时将 DNS 改为 Read。初始化页面选择 API Token，填写名称与 Token，无需 Cloudflare 邮箱。

Workers、Pages、D1、R2、KV、Tunnels 和 SaaS 等功能需要对应的 Zone 或 Account 权限。按使用的功能添加权限；权限不足的请求会显示 Cloudflare 错误。Global API Key 模式需要邮箱和 Key。

## 一键加速与 Worker 优选

优选域名由你明确填写。访问域名会写为该目标的 DNS-only CNAME，因此应使用自己控制或明确信任的解析目标。

使用 SaaS 一键加速前，先在当前 Zone 创建自有回退源的代理 A、AAAA 或 CNAME 记录。表单中的回退源必须属于当前 Zone，且不同于访问域名。校验通过后，面板设置 SaaS fallback origin，并创建或更新访问域名对应的 custom hostname。既有加速配置仍可查看和删除。

## 界面预览

截图是上游版本的本地模拟数据，当前账号初始化和加速表单包含上述新增字段。

![域名列表](docs/screenshots/domain-list.jpg)
![DNS 记录](docs/screenshots/dns-records.jpg)
![一键加速](docs/screenshots/speed-deploy.jpg)
![Worker 优选](docs/screenshots/workers-preferred-route.jpg)

## 开发验证

Node.js 24：

```bash
npm test
```

测试使用临时 SQLite 和本地模拟 Cloudflare API，包含登录限流、旧数据库迁移、Token 认证与加速配置校验。

[MIT License](LICENSE)
