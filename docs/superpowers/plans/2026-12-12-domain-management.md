# 域名管理实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 实现名称服务器提示、SaaS 与多服务商域名管理，推送功能分支。

**Architecture:** 复用 Zone 归一化、账号上下文、Cloudflare 客户端、SQLite 加密。新增独立 actions/views 与 services/controllers，由主 agent 集成路由和容器。

**Tech Stack:** Node 24、原生 ES Modules、node:test、SQLite、原生 HTML/CSS/JavaScript。

**Spec:** `docs/superpowers/specs/2026-12-12-domain-management-design.md`

## Global Constraints

- 分支 codex/saas-free-domains-2026-12-12；不推送或合并 main。
- 不增加生产依赖，凭据加密且不返回浏览器。中文文案。
- 审查期间冻结代码，修复后请求 Claude 复查。
- DigitalPlat 自动同步待实际后台文档，手动清单标明来源。

## Task 1: 名称服务器提示

**Files:** Zone service/controller/routes/api、domain actions/view、state/events、新 nameserver actions/view、domains CSS、test/zone-nameservers.test.js。

**Interfaces:** ZonesService.getZone(zoneId)；GET /api/zones/:zoneId 返回 {zone}；createNameserverActions({renderApp}) 返回打开、刷新、复制和关闭动作；创建后调用 openNameservers(zone)。

- [x] 先写三种复制、创建后刷新失败、空状态和账号迟到响应测试，观察缺功能失败。
- [x] 增加详情读取，创建后先打开再刷新。使用 modal generation 和 account context。
- [x] 加入手选文本、反馈、Escape、焦点约束和手机布局，跑定向与隔离测试。

## Task 2: 服务商后端

**Files:** 新 src/services/domain-providers/、free-domains-service.js、free-domains-controller.js、sqlite-store.js、test/free-domains.test.js。路由/bootstrap/前端由主 agent 集成。

**Interfaces:** FreeDomainsService({store,fetchImpl,requestTimeoutMs})；listAccounts()、createAccount(input)、deleteAccount(id)、listDomains(id)、importDomain(id,input)、removeImportedDomain(id,domain)、listRecords(id,domain)、saveRecord(id,domain,input,recordId='')、deleteRecord(id,domain,recordId)。Controller 同名操作。

- [x] 用临时 SQLite 和受控 fetch 验证凭据密文、签名、分页、实际官方字段映射及失败分支，先运行失败。
- [x] 实现固定目标与有界响应客户端；DNSHE 支持 A/AAAA/CNAME/TXT/MX，Gname 支持 A/CNAME/TXT/MX，校验账号、域名、记录归属。
- [x] DigitalPlat 使用无凭据的手动清单，显示到期时间；不虚构远端 API。
- [x] 定向通过后报告文件与接口，不提交或修改主 agent 文件，不派其他子 agent。

## Task 3: SaaS 与前端集成

**Files:** 新 saas-service/controller、saas-actions/view、free-domains-actions/view、模块 CSS；bootstrap/app/routes/api/actions/events/state/feature-view；对应测试。

**Interfaces:** SaasService({cloudflareClient,dnsRecordsService,zoneSettingsMutationQueue})；getOverview(zoneId)、setFallbackOrigin(zoneId,input)、createCnameTarget(zoneId,input)、createHostname(zoneId,input)、deleteHostname(zoneId,id)。

- [x] 测试回退源预检失败无写入、验证字段完整、主机创建/删除、CNAME 冲突停止；观察失败。
- [x] 实现 Zone 队列内操作、验证和响应归一化，再接入真实页面。
- [x] 前端保存草稿，按 account/page/resource identity 隔离请求，删除有明确确认，所有动态输出转义。
- [x] 浏览器验证名称服务器、SaaS 和服务商流程，检查桌面和手机布局、控制台错误。

## Task 4: 交付

- [x] 补充 README 和现有 Docker 安装更新步骤。
- [x] npm run check、全量测试、git diff --check。
- [x] 冻结代码并请求 Claude 实际读取全量变更；核实意见、修复、复查。
- [x] 提交全部运行时新模块，干净检出验证，推送功能分支并触发 Linux/Docker CI。

Windows Node 24.21 验证：定向 53/53、全量 1698/1698；语法与 diff 检查通过。Playwright 覆盖 1440×1100 与 390×844，包括名称服务器焦点恢复、Gname A→MX 后 TTL 5 提交及失败保存草稿；pageerror 与 warning 均为空。Claude Code 会话实际模型 `claude-opus-5-5` 已只读复查通过，B1、N1、N1-UI、N5 关闭。

提交 `c495951fd1d7f4d25d7e8d4c7ebaa698d8ad3397` 已包含 6 个运行时/测试新文件并推送到 `codex/saas-free-domains-2026-12-12`。GitHub Actions [48946922604](https://github.com/bobvhfhh/liangyi-network/actions/runs/48946922604) 在 Linux Node 24.23 上通过语法、1698 项测试、release build context、installer 与 Docker Buildx 多架构构建；该功能分支按工作流策略不发布 Docker Hub。
