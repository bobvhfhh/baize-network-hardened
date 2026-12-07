# 0.1.1-hardened.13 安全复核与验证

复核日期：2026-12-07。起点为本仓库 `main` 的 `563ed372e3c5a003bb08393f74825048b8592cd2`；本轮产品提交为 `ba841c36de12428b1e7b431ee19df98071d13858`。上游是 `baize-projects/network` 的 `main`，基线提交为 `9ec46c492c9a6053019ad5529fa63b96d628b97d`，详见[复刻来源](./UPSTREAM.md)。上一轮记录原样保存在 [HARDENED12](./SECURITY-REVIEW-HARDENED12.md)。

## 三轮复核

1. **复现旧行为**：在已发布 `.12` 上复现普通页面规则切换或编辑丢失高级配置、DNS 非预设 TTL 被原生选择框改为自动，以及安装器接受旧 Docker Engine。对照 Cloudflare 与 Docker 官方文档确认接口和版本要求。
2. **修复与独立交叉检查**：页面规则、DNS 与安装入口分别修复并交叉复核。异常 TTL 回归覆盖载入、渲染、表单收集和上游写入整条链路；新增 23 项 Node 回归在旧代码上有 20 项失败、3 项通过。
3. **冻结源码并验收**：记录 212 个源码、测试与部署输入的 SHA256，完成全量测试、安装器回归与原生 Chromium 检查；从产品提交归档构建镜像，核对文件、镜像层并验收隔离 HTTPS 部署。

## 修复与行为

| 问题与触发条件 | 当前行为 | 主要回归 |
| --- | --- | --- |
| 普通页面规则的启用或禁用重建简化配置，删除高级动作 | 仅向 Cloudflare PATCH `status`；已有动作、匹配条件和优先级由上游保留 | `test/page-rule-edit-preservation.test.js` |
| 编辑页面规则时，未修改的高级动作、目标约束或非预设枚举被覆盖 | 表单只提交实际变更，非预设原值有明确选项。服务端读取最新规则，合并指定字段，保留其余动作、目标、匹配方式与优先级；前置读取失败停止写入，互斥动作冲突返回 400。同规则更新与删除串行 | 同上 |
| DNS 的有效 TTL 不在固定选项中，只改备注也会保存为自动 | 保留既有有效 TTL，包括 Enterprise 的 30 秒起始值；异常或缺失值要求重新选择，载入与收集均不回退为自动。新建记录继续默认自动 | `test/dns-ttl-preservation.test.js` |
| 安装与启动未检查 Docker Engine 的回环端口隔离修复版本 | 安装、续装及管理脚本 `start`、`restart`、`apply` 要求服务端为 28.0.0 或更新的稳定版；旧版、未知、预发布及查询失败在写入配置或资源前停止。`status`、`logs`、`stop`、`token`、`ca` 保留恢复能力 | `test/installer.sh` |

DNS 的绝对范围为自动 `1` 或 `30..86400` 秒；Cloudflare 对具体套餐继续校验，Enterprise 最低 30 秒、其他套餐最低 60 秒。参考 [TTL 文档](https://developers.cloudflare.com/dns/manage-dns-records/reference/ttl/)。页面规则的 PATCH 字段契约见[官方 SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/page-rules/page-rules.ts)。Docker 官方说明 28.0.0 以前，同一二层网络的主机可能访问发布到 localhost 的端口，见[端口发布文档](https://docs.docker.com/engine/network/port-publishing/)。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 全量 Node.js 回归 | **692/692 通过，0 失败、0 跳过**，547 个顶层测试；固定摘要 Node 24.23.0，禁网、源码与根文件系统只读、运行用户 node |
| 新增 Node 回归 | **23 项通过**，计入全量；页面规则 13 项、DNS 10 项；旧版分别 11、9 项失败 |
| 安装器回归 | **185/185 通过**，本轮新增 52 项；独立版本边界检查 **16/16**，Docker 资源写入为 0 |
| 独立交叉检查 | 页面规则矩阵 **33/33**、相关专项 **20/20**；DNS 完整链路矩阵 **47/47**、相关专项 **38/38** |
| 原生 Chromium | DNS **5/5**、页面规则 **5/5** 场景通过；8 次提交调用触发 7 次原生提交事件，另 1 次异常 TTL 提交被浏览器校验阻止。浏览器错误和 API 网络请求均为 0；两组 56 个前端 JS 摘要匹配冻结清单，服务和临时 profile 已清理 |
| 构建检查 | Git 提交归档、文件允许列表、源码字节、漂移拒绝和失败后镜像 pin 保留 fixture 通过；Actions 工作流静态检查通过 |
| 隔离 HTTPS 部署 | **15/15 通过**：本地 CA 校验、初始化与 Secure Cookie、CSRF、TOTP 防重放、未认证访问拦截、加密与重启持久化、回环入口、公网白名单拒绝和允许、前端模块及精确产品镜像检查。清理退出码 0，独立确认临时容器、卷和网络均为空 |
| 镜像源码审计 | **146 个应用文件、9 层全部匹配**；Git blob 与 SHA256 一致，应用文件为 root:root 0644，运行用户 node；前 4 层匹配固定基础镜像，无额外、重复文件、whiteout 或未知成员 |

验收镜像：

```text
sha256:c901c9bad8d5a8c3b54389fcc84d866e1f8542d35ee59b3a4595dfa8be57dacb
```

当前验证宿主为 Docker Engine 26.1.5+dfsg1。真实旧引擎已验证在启动前只读拒绝；新版安装正向路径由离线 fixture 验证。上述隔离 HTTPS 验收直接验证应用镜像，Engine 28+ 的真实安装验收尚待对应主机执行。

在项目根目录运行 `npm run check`、`npm test`、`sh test/build-context.sh`、`bash test/installer.sh` 可复查自动化测试。Cloudflare 写操作使用本地模拟 API；HTTPS 验收使用临时容器与合成账号。安装命令见 [README](../README.md#一条命令安装)，升级、备份与回退见[部署文档](../DEPLOYMENT.md)。
