# 两仪仓库查漏补缺记录

2026-12-07，基于 `main` 的 `21de13043ddd123e4556e64ad9936fb458e8ff51` 审查。由 Claude 分析、审查并维护本记录，Codex 负责实际修改代码；所有改动先留在工作区，审查通过后再提交并推送。

## 检查清单

| 编号 | 范围 | 关键入口 | 已覆盖轮次 |
| --- | --- | --- | --- |
| C1 | 启动、配置与依赖组装 | `src/server.js`、`src/app.js`、`src/bootstrap.js`、`src/config/*` | 第 1 轮；第 13 轮复核（规则队列组装）；第 14 轮复核（启动关闭与 SQLite 生命周期）；第 23 轮复核（服务启动/关闭） |
| C2 | HTTP 路由、请求体、来源、CSRF、静态文件与错误响应 | `src/routes/api-routes.js`、`src/lib/*`、`src/middleware/static-files.js` | 第 1 轮初查；第 2 轮复核；第 18 轮复核（API 前缀大小写、路由派发）；第 22 轮复核（登录门禁、同源与 CSRF） |
| C3 | 管理员认证、会话、初始化、限流与密钥 | `panel-auth-service`、`credential-session-service`、`setup-guard-service`、`rate-limiter-service`、`persistent-secret-service`、`credentials-controller` | 第 1 轮初查；第 2 轮复核；第 22 轮复核（会话、TOTP 与限流） |
| C4 | SQLite、SQL 安全与操作历史 | `sqlite-store.js`、`sql-safety.js`、`operation-history-service/controller` | 第 1 轮初查；第 2 轮复核；第 14 轮复核（SQLite 连接释放）；第 18 轮复核（大写路径操作历史） |
| C5 | Cloudflare 客户端、凭据与账号 | `cloudflare-credentials.js`、`cloudflare-client.js`、`cloudflare-account-service.js` | 第 1 轮初查；第 3 轮复核；第 17 轮复核（凭据归一化、脱敏、请求级上下文）；第 19 轮复核（账号分页上限）；第 23 轮复核（Cloudflare 客户端边界） |
| C6 | 域名与 DNS | `zones-controller`、`dns-records-controller`、DNS 服务与校验 | 第 1 轮初查；第 3 轮复核（含类型保留与数据契约修复）；第 9 轮复核（自动优化复用 DNS 资源校验）；第 10 轮复核（DNS 代理写入确认）；第 18 轮复核（批量请求体上限、CNAME 写确认与补偿）；第 19 轮复核（分页上限）；主线并行第 16 轮复核（删除结果 ID 确认） |
| C7 | 统计与日期范围 | `analytics-controller`、`analytics-service` | 第 1 轮（含日期修复）；第 2 轮（前端表单）；第 3 轮复核（含数据契约与范围键修复）；第 17 轮复核（日期范围、GraphQL 契约、聚合与降级）；第 23 轮复核（统计日期范围） |
| C8 | 自动优化、预设、安全级别与规则 | `automation-controller/service`、`automation-actions` | 第 1 轮（含预设与安全级别修复）；第 3 轮复核（含布尔校验与只读修复）；第 8 轮复核（设置值类型/结构校验）；第 9 轮复核（跨页资源校验）；第 10 轮复核（设置与资源写入确认）；第 11 轮复核（同规则并发队列）；第 13 轮复核（防火墙/页面规则跨服务队列）；第 19 轮复核（分页上限）；主线并行第 16 轮复核（tiered 缓存共享设置队列） |
| C9 | 缓存与 SSL 设置 | `cache-settings-*`、`ssl-settings-*` | 第 1 轮初查；第 3 轮复核（含只读、写入收敛与 TTL 修复）；第 8 轮复核（设置值类型/结构校验）；第 10 轮复核（写入结果确认）；第 14 轮复核（共享设置队列覆盖加速部署） |
| C10 | 证书、防火墙与 WAF | `certificates-controller`、`firewall-rules-controller` | 第 1 轮初查；第 4 轮复核（含修复）；第 9 轮复核（自动优化复用防火墙规则校验）；第 10 轮复核（防火墙写入确认）；第 13 轮复核（跨服务队列与 Ruleset 入口创建）；第 17 轮复核（PEM/主机名校验、Ruleset 写入确认与队列）；第 19 轮复核（分页上限）；主线并行第 16 轮复核（证书/防火墙删除 ID 确认） |
| C11 | 页面规则 | `page-rules-controller/service` | 第 1 轮初查；第 4 轮复核（含修复）；第 9 轮复核（自动优化复用页面规则校验）；第 10 轮复核（页面规则写入确认）；第 11 轮复核（页面规则并发队列）；第 13 轮复核（跨服务队列）；第 19 轮复核（分页上限）；主线并行第 16 轮复核（删除 ID 确认） |
| C12 | 加速部署 | `speed-deploy-controller/service` | 第 1 轮初查；第 4 轮复核（含修复）；第 8 轮复核（DNS 补偿确认）；第 9 轮复核（TTL/备注恢复确认）；第 10 轮复核（正向写入确认）；第 11 轮复核（SSL 设置 ID 确认）；第 13 轮复核（确认与补偿链路；并发线索留第 14 轮）；第 14 轮复核（设置队列与补偿）；第 15 轮复核（补偿恢复与正向更新的锁内快照校验，R15-01）；第 17 轮复核（补偿恢复、管理域名删除、写入确认）；第 19 轮复核（分页上限、自定义主机名回滚）；第 20 轮复核（回滚比较受控字段）；第 21 轮复核（回滚保留非受控 SSL 设置）；主线并行第 16 轮复核（DNS 删除快照与自定义主机名删除 ID 确认） |
| C13 | Workers | `workers-controller/service`、脚本/设置/Secret/路由/定时 | 第 1 轮（含正文上限修复）；第 4 轮复核（含修复）；第 8 轮复核（编辑器草稿异步重绘）；第 15 轮复核（Worker 优选拒绝接管一键加速管理的同名 CNAME，R15-02）；第 18 轮复核（queues 名称、Tail 结果、优选 DNS 补偿与路由锁）；第 19 轮复核（分页上限） |
| C14 | Pages/D1/R2/KV/Tunnels | `developer-resources-controller/service` | 第 1 轮初查；第 4 轮复核（含修复）；第 17 轮复核（分页/cursor、Key 编码、D1 SQL 限制、Tunnel 配置）；第 19 轮复核（分页上限、Tunnel/Pages 响应契约） |
| C15 | 前端核心状态、请求上下文、路由与事件 | `state.js`、`api.js`、`request-context.js`、`router.js`、`events.js` | 第 1 轮初查；第 2 轮复核；第 16 轮复核（SSL 事件绑定）；第 18 轮复核（队列端点）；第 19 轮复核（详情加载锁与提示归属）；第 20 轮复核（弹窗 saving 锁与列表刷新）；第 23 轮复核（API 客户端路径编码） |
| C16 | 前端各功能动作与视图 | `public/js/actions/*`、`public/js/views/*`、`public/js/forms/*` | 第 1 轮初查；第 2 轮（统计表单）；第 3 轮（C5-C9 对应交互）；第 4 轮复核其余（含修复）；第 8 轮复核（Worker 草稿异步重绘）；第 16 轮复核（SSL 模式卡片交互）；第 19 轮复核（进度条 CSP、提示归属）；第 20 轮复核（弹窗状态与视图）；第 23 轮复核（前端输出转义） |
| C17 | 部署、运维与 CI | `Dockerfile`、`compose*.yaml`、`deploy/*`、`scripts/*`、`.github/workflows/*` | 第 1 轮初查；第 5 轮复核（含修复）；第 22 轮复核（Dockerfile/CI） |
| C18 | 文档、测试体系与平台假设 | `README.md`、`DEPLOYMENT.md`、`docs/*`、`test/*`、测试 helpers | 第 1 轮初查；第 5 轮复核（含修复）；第 14 轮复核（Windows 平台断言与 Fetch 安全端口夹具）；第 17 轮复核（临时目录清理重试，R17-01）；第 18 轮复核（新增回归测试）；主线并行第 16 轮复核（Windows 临时目录清理重试） |

## 第 1 轮记录

修复由 Codex 在工作区完成，代码保持未提交状态，等待审查。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| Worker 合法脚本被正文上限拒绝 | 服务允许 1 MiB 脚本，但控制器只接受 1 MiB + 32 KiB JSON；转义字符使合法脚本的创建、更新提前返回 413。新增创建、更新用例在修复前均复现失败。 | JSON 上限按每个源码字节最多编码为 6 字节计算，保留服务层 1 MiB 脚本限制和有限正文限制；`worker-create-safety.test.js` 新增 4 项。 |
| 统计自定义日期被静默改写或忽略 | `2026-02-29` 被 JavaScript 改成 3 月 1 日；无效月份或只填一侧时回退到预设范围。新增测试在修复前有 7 项未按预期拒绝。 | 检查日期解析后是否仍与原日期一致，自定义范围必须同时有两个有效端点；保留无日期时的预设行为、合法闰日和 90 天上限；`analytics-date-validation.test.js` 新增 11 项。 |
| 自动优化预设全部失败仍返回成功 | 同一服务的单项设置会在全部写入失败时抛错，预设却在全部 PATCH 返回 403 后仍返回 200，前端显示已应用。两个预设均复现。 | 全部写入失败返回 502；部分成功继续返回 applied 与 warnings；`automation-preset-failures.test.js` 覆盖全部失败与部分成功。 |
| 无效预设名触发内部错误 | 普通对象索引使 `constructor`、`toString`、`__proto__` 被当成有效预设，访问不存在的 settings 触发 TypeError。三个输入均复现。 | 使用自有属性校验，非法预设返回 400，并在调用 Cloudflare 前停止；上述预设测试共 7 项。 |
| 受攻击模式关闭时改变原安全级别 | 界面明确说明再次关闭恢复上一个级别；从 off、essentially_off、low、medium 开启后实际都恢复到 high，修改其他设置也会丢失记忆。最初 8 项测试中 7 项复现。 | 按当前账号、域名和页面代次记住最近成功读取的普通安全级别；保存其他设置、刷新及失败重试保留该值，切账号后隔离；`automation-security-level.test.js` 新增 10 项。 |

### 第 1 轮审查补充（第 2 轮已修复）

| 问题 | 证据 | 处理 |
| --- | --- | --- |
| 自定义统计范围两个日期都为空时仍按 7 天查询 | `submitAnalyticsRange` 先设 `analyticsRange = "custom"`，两个日期为空时仍发送 `days=7`；服务端按预设返回 7 天，界面标签显示“自定义范围”。 | 第 2 轮已由 Codex 修复：前端提交前要求两个日期均为有效日历日期，无效时提示并保留原范围与结果；`analytics-range-form.test.js` 覆盖 8 项。 |

### 第 1 轮检查结果

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0。 |
| 14 个相关测试文件串行运行 | 174/174 通过，0 失败、0 跳过（Claude 复核运行确认）。 |
| `npm test`（Windows 原生） | 798 项，784 通过、14 失败；失败集中在 Unix 路径/权限断言及 SQLite 临时目录清理。 |
| `git diff --check` | 通过。 |
| 本地模块与静态资源引用 | src/public/scripts 共 331 处引用的目标均存在。 |
| Bash/sh 语法检查 | 安装器、管理脚本、共享脚本、构建脚本及构建 fixture 通过。 |
| `sh test/build-context.sh`（Git Bash） | committed symlink 用例失败：`Unexpected build success: committed symlink`。 |
| `bash test/installer.sh`（Git Bash + Windows Python） | 导入 Unix pty/termios 时中止：`ModuleNotFoundError: No module named 'termios'`。 |

## 第 2 轮记录

检查角度：认证/会话/初始化/限流/密钥、HTTP 请求体与来源/CSRF、SQLite 与操作历史、前端会话与状态边界；同时修复第 1 轮审查补充项。只改能从现有代码、文档和测试证实的问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| 自定义统计表单接受空日期、单侧日期或不存在的日期 | 原 `submitAnalyticsRange` 在校验前设置 custom 并直接发请求；新增 8 项测试中 7 项复现无效端点仍发请求，两侧为空时查询回退 7 天却显示“自定义范围”。 | 提交前校验两个日期的格式与真实日历日期；无效时提示错误，保留原范围与数据，停止请求；有效闰日正常查询；`analytics-range-form.test.js` 新增 8 项。 |
| 域名路由把继承属性当成有效页面 | `zoneSectionTitles[section]` 接受 `constructor`、`toString`、`hasOwnProperty`，无效页面还会触发 `resetZoneData` 清空草稿；新增 10 项测试中 7 项复现。 | 路由读取与页面跳转改用 `Object.hasOwn`；无效 URL 页面回退 DNS，无效切换不跳转、不清空草稿；`router-section-validation.test.js` 新增 10 项。 |
| 无效静态路径返回错误状态 | 实际 HTTP 请求 `/%`、`/%E0%A4` 原返回 500；`/app.js%00` 原因读取失败回退首页并返回 200；新增 4 项测试中 3 项复现。 | 静态文件解析在读取前捕获无效 URL 编码并拒绝 NUL，抛出 400，由应用错误处理返回 JSON；合法编码资源与目录越界对照项保持通过；`static-request-boundaries.test.js` 新增 4 项。 |
| （复核项，非缺陷）请求体超限响应 | 128 KiB JSON 请求原实现即返回 JSON 413，且初始化状态保持未创建。 | 保持原行为，仅补 HTTP 级回归测试 1 项（`request-body.test.js`）。 |

### 第 2 轮审查结论

Claude 亲自复核了 4 个改动文件的实际 diff、3 个新测试文件及请求处理和错误映射链路：静态解析抛出的 400 会被 `src/app.js` 统一转为 JSON；前端校验与服务端日期规则一致；路由的三处入口均使用自有属性判断。未发现需要退回的问题。

第 2 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 16 个相关测试文件串行运行 | 295/295 通过，0 失败、0 跳过（Claude 复核运行确认）。 |
| `npm test`（Windows 原生） | 821 项，811 通过、10 失败；失败集中于 Unix 路径/权限断言及 SQLite 临时目录清理，与第 1 轮同类。 |
| `git diff --check` | 通过。 |
| 无效路径/请求体 HTTP 级验证 | 3 项无效路径均返回 JSON 400；128 KiB 请求体返回 JSON 413；对照项通过。 |

## 第 3 轮记录

检查角度：C5-C9 业务后端与 C16 对应前端交互，覆盖接口调用契约、输入校验、异常处理、边界情况与数据一致性；额外复核普通对象继承属性被外部字符串命中的同类风险。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| 自动优化布尔开关接受错误类型 | 12 个布尔开关均接受字符串 `false` 并写入 `on`；同一请求中的合法设置也会被写入。修复前 12 项失败。 | 按定义中的布尔默认值在转换与写入前要求布尔类型；合法 `true/false` 仍映射 `on/off`；`automation-setting-validation.test.js` 13 项。 |
| 普通对象继承属性被当成有效键 | 统计范围 `constructor/toString/__proto__/hasOwnProperty` 被拼进 `days`；minify 继承属性触发额外 PATCH；域名状态与 DNS 提示返回继承函数。 | 统计范围与展示标签、minify 子项、状态与 DNS 提示均改为自有属性判断；新增范围、标签与编辑性测试。 |
| 损坏统计数据被当成零流量或触发 TypeError | 缺失/非数组分组返回零流量，缺失日期被忽略，排行榜 null 条目触发 TypeError；安全事件异常无警告并可能暴露 TypeError 文本。修复前 14 项中 13 项失败。 | 校验分组数组、条目对象与日期；损坏排行榜返回 502；安全事件异常保留流量并给出格式警告；合法空数组继续返回零趋势；`analytics-data-contract.test.js` 14 项。 |
| Zone/DNS 损坏资源结果没有业务错误映射 | 列表 null 条目、创建/更新空资源结果触发 TypeError，空对象还会被归一化为缺少关键字段的结果；修复前 5 项失败。 | normalizer 校验资源对象与关键字符串，统一抛 502；空列表与 SRV 等只读类型保持可读；`zone-dns-data-contract.test.js` 6 项。 |
| 设置读取损坏响应被显示为可编辑默认值 | Cache、SSL、自动优化的缺失/null/空对象设置仍标记为 editable；SSL null 值触发 TypeError；修复前 6/6 失败。 | 在 `Promise.allSettled` 内完成校验与归一化；部分异常使用只读回退并给出警告，全部异常返回 502；`zone-setting-read-contract.test.js` 6 项。 |
| 前端忽略只读与回退标记 | 自动优化、缓存、SSL 的只读控件仍启用，排队事件仍能发送 PATCH；6 项视图/动作测试均复现。 | 控件禁用，动作层再次阻止只读字段提交；可写字段正常保存；`zone-setting-editability.test.js` 10 项（含 minify 键名）。 |
| Cache/SSL 批量 PATCH 首次失败后提前返回 | 一个 PATCH 立即 403、另一个仍未结束时，服务已拒绝请求并释放操作边界；2 项时序测试失败。 | 等待所有已启动写入结束再抛出原上游错误；成功路径继续读取最新状态；`zone-setting-write-settlement.test.js` 2 项。 |
| 不支持的 DNS 类型被下拉框默认为 A | 编辑 SRV/CAA/HTTPS 后仅改备注，原生 select 无选中项会落到第一项 A，服务接受类型转换；3 项测试均复现。 | 显示禁用空值占位并要求显式选择类型；表单读取不再把缺失类型改成 A；无效提交不写入 Cloudflare；`dns-record-type-preservation.test.js` 3 项，Chromium 验证原生校验。 |
| 速度预设与缓存页一年 TTL 不一致 | 速度预设实际写入 31536000，缓存页选中第一项 0，缓存接口也返回 400；2 项失败。 | 缓存页面与接口均支持 31536000；`cache-preset-ttl-consistency.test.js` 2 项。 |

### 第 3 轮审查结论

Claude 复核了 17 个业务文件的增量 diff、10 个新测试文件及关键调用链：统计范围回退、设置只读判定、批量写入收敛、DNS 类型占位与数据契约均与报告一致；`automation-setting-validation` 覆盖的 12 个布尔键与视图控件类型一致，未发现误伤字符串型设置。独立复跑 28 个专项文件 226/226 通过，`npm run check` 通过。未发现需要退回的问题。

第 3 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 28 个相关测试文件串行运行 | 226/226 通过，0 失败、0 跳过（Claude 复核运行确认）。 |
| HTTP 冒烟 | 5/5 通过：Zone 分页、创建 Zone、DNS、缓存/清除、统计。 |
| Chromium 交互 | 5/5 通过：DNS 类型占位、缓存一年 TTL、SSL 只读、自动优化只读、统计范围回退。 |
| `npm test`（Windows 原生） | 884 项，873 通过、11 失败；失败均为 Unix 路径/权限断言及 SQLite 临时清理，与既有环境限制同类。 |
| `git diff --check` | 通过。 |
| 已有改动保留 | 范围外原 5 个修改文件与基线一致；审计文档哈希与开始时一致。 |

## 第 4 轮记录

检查角度：C10-C14 与 C16 其余功能动作——证书、防火墙与 WAF、页面规则、加速部署、Workers、Pages/D1/R2/KV/Tunnels 及其前端交互；要求只改能从现有代码、文档和测试证实的问题，并补必要回归测试。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| 非布尔开关被隐式转换 | 字符串 false 可开启 WAF/Worker 子域；旧防火墙 paused 错误类型被忽略；修复前 5/7 失败。 | 创建/更新前校验布尔值，保留合法默认与显式 false；`cloudflare-switch-validation.test.js`。 |
| WAF 更新缺 phase 后先写再报错 | Rate Limiting 规则默认按自定义 WAF 校验，PATCH 成功后 phase 不符返回 502。 | 更新要求显式阶段，缺失时写前 400；规则集契约测试。 |
| 证书/规则/开发资源损坏响应变成空资源或 TypeError | 列表 null、缺失创建结果、空 id、损坏 targets/actions 被成功归一化或崩溃；17/19 失败。 | 校验资源对象/关键标识与规则结构并映射 502；移除用提交内容伪造创建结果；相关契约测试。 |
| Origin CA 缺必填 CSR、有效期随意取整 | 官方 SDK 要求 csr；100 天等直接发给上游，界面称 CSR 可选。 | PEM CSR 必填；有效期限制为 7/30/90/365/730/1095/5475，前端改选择框；`certificate-origin-state`。 |
| Universal SSL 读取失败仍显示激活 | 失败时硬编码 enabled=true，authority 元数据可覆盖明确 false。 | 失败返回 null 并显示未知，明确 enabled 优先；`certificate-origin-state`。 |
| Worker 上游损坏条目/绑定进入前端 | 账号、脚本、路由、自定义域、部署、队列、Secret 的 null 项触发 TypeError；bindings:[null] 进入视图。 | normalizer 校验标识与绑定结构；路由/自定义域要求确认资源；`worker-resource-response-contract`。 |
| 开发资源边界错误与 R2 只读第一页 | 无效 URL 编码 500；KV/Tunnel 缺结果伪造资源；D1 失败显示成功空结果；Pages 名称规则过宽；R2 忽略 next cursor。 | URL 编码 400；详情/查询异常 502；Pages 名称规则收紧；R2 跟随游标；`developer-resource-boundaries`。 |
| 模板创建重复提交与旧账号提示覆盖 | 两次调用发两次请求；旧成功/失败写入新账号提示（4/4 失败）。 | 同账号待完成期间保持操作锁，以账号/会话/页面代次检查结果；`template-creation-request-identity`。 |
| Worker 优选回滚删除并发成功请求的路由 | 第一个 DNS 写入挂起，第二个复用路由成功；第一个失败后删除同一路由（2/3 失败）。 | 同 Zone+pattern 串行至清理结束；清理失败返回残留路由与原因；`worker-preferred-route-consistency`。 |
| 加速失败留下已修改配置 | SSL/fallback/hostname 失败后 DNS 与前序设置保持新值；确认超时后的已知资源未恢复。 | 写前读取 SSL/回退源；保存原 DNS；按相反顺序补偿；同 Zone 部署/删除串行；`speed-deploy-consistency`。 |
| 加速会把非 CNAME 记录改型 | 访问域名的单条 A/AAAA/TXT/MX 记录被改为 CNAME。 | 任何写入前 409；`speed-deploy-consistency`。 |
| 加速缓存输入与 Worker 状态展示不对应实际写入 | 非零 cacheTtl 只回显无写入；SaaS pending 也显示 Worker 运行中。 | 非零 TTL 提前 400；移除未实现输入；完成页显示实际 SaaS 状态；Chromium 验证。 |
| 其他展示契约 | 页面规则 HTTPS 提供不支持的 off；Worker 绑定数固定为零；删除弹窗声称会删除路由/DNS。 | 移除无效 off；绑定提示查看详情；删除说明与实际范围一致；Chromium 验证。 |

### 第 4 轮审查补充（F1-F6，已修复）

| 问题 | 证据 | 修复与回归 |
| --- | --- | --- |
| F1 空回退源补偿把 DELETE 404 误报为恢复失败 | 原回退源不存在、PUT 403 时，补偿 DELETE 404 被加入失败列表。 | 404 视为资源已不存在；保持原 403；`speed-deploy-write-recovery.test.js`。 |
| F2 自定义主机名/DNS 写入结果无法确认 | POST/PATCH 返回空对象、缺 result、null 时 502，但新主机名未删除或既有主机名未恢复；DNS 创建空响应无法按 ID 清理；旧快照缺 origin/SSL 字段。 | 按域名重查：新主机名删除、既有主机名恢复 origin/SSL；恢复响应核对 ID/域名/配置；写前校验可恢复字段；DNS 按名称仅清理匹配记录；新增 22 项恢复回归。 |
| F3 DNS 预检不完整 | 多条同名记录时先对第一条 PATCH 才发现第二条冲突；已登记补偿。 | 写入前一次性检查全部同名记录，多条或非 CNAME 返回 409，写入列表为空。 |
| F4 缓存说明仍写“填写缓存时间/默认 0” | 与已移除的缓存输入矛盾。 | 改为引导域名缓存设置或页面规则；Chromium 验证。 |
| F5 页面规则创建忽略非法 alwaysUseHttps | off/布尔/对象等被静默忽略，更新路径却返回 400。 | 创建前类型与值校验，非法写前 400；合法省略/空/on 保留；新增 2 项。 |
| F6 SaaS 未知状态显示“运行中” | customHostname 缺失或 status 为空时误导。 | 缺失/空显示“待确认”；pending/active 原样；新增 5 项前端回归。 |

### 第 4 轮审查结论

Claude 复核了第 4 轮实际 diff 与 F1-F6 跟进 diff，运行 `npm run check`、新增/相关五文件 100/100、全量回归；未发现新的阻塞问题。F1-F6 修复后，恢复路径在写入结果不确定时能按实际资源状态删除或还原，DNS 冲突在写入前拦截，页面规则创建与展示契约一致。

第 4 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 4 轮专项（报告记录） | 34 文件 424/424；F1-F6 后 37 文件 526/526。 |
| Claude 复跑新增/相关五文件 | 100/100 通过，0 失败。 |
| `npm test`（Windows 原生） | 977 项，964 通过、13 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、7 项 SQLite/临时目录清理 EBUSY/ENOTEMPTY（共 11 个实际用例），另有 2 项父测试汇总失败；均为既有环境限制，清理失败数量随运行波动。 |
| Chromium | 3/3 场景通过（F1-F6 缓存说明与 SaaS 状态）；第 4 轮原 4/4 组。 |
| `git diff --check` | 通过（workers-service.js 的 LF/CRLF 提示不影响）。 |
| 工作区保全 | F1-F6 验证记录见 `artifacts/audit/round4/review-fixes/`；HEAD 保持 21de130。 |

## 第 5 轮记录

检查角度：C17（Dockerfile、Compose、部署脚本、GitHub Actions）与 C18（README、DEPLOYMENT、docs、测试体系与平台假设），并追踪第 1–4 轮线索（Worker 写确认、路由/域名确认、SaaS 补偿、Tunnel Token 清理、模板入口、分页与规则更新默认行为）。只修复能从代码、文档和测试证实的问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R5-01 Worker 设置写入缺少结果确认 | 上游 PATCH 已执行，但返回 result 缺失或畸形时，`updateSettings` 把响应归一化为空设置并返回成功；修复前回归记录 `Missing expected rejection`。 | 写入响应在归一化前复用现有设置校验：缺失/null/非对象 result、损坏 bindings、flags 或日期返回 502，提示改为重新读取；合法空对象继续兼容；`worker-settings-contract.test.js` 新增 8 类损坏确认用例。 |
| R5-02 动态端口注册后仍按端口 0 初始化 | helper 的 `registerPort` 只增加 Map 项，未更新 `panel.port`；自动初始化请求端口 0，真实 HTTP 回归返回 `EADDRNOTAVAIL`。 | 注册时更新实际端口并移除本 helper 的旧注册，尚未绑定的端口 0 不进入共享 Map；新增真实面板测试验证自动初始化、账号创建与受保护接口 200。 |
| R5-03 清理未移除实际端口注册 | 注册到实际端口后，`cleanup` 只删除初始端口；清理后访问同一端口仍触发面板自动初始化并失败。 | 清理当前实际端口，且仅删除属于本 helper 的 Map 项；新增 echo 测试验证清理后不再注入鉴权。 |
| R5-04 测试子进程继承父进程部署配置 | helper 用 `{...process.env, ...prepared.env}` 启动子进程时未覆盖 HOST、来源、外部密钥、Cloudflare 地址、限流等；模拟父环境后实际监听 `0.0.0.0`。 | helper 输出隔离配置默认值，数据与口令路径指向测试临时目录；显式传入的配置仍优先；新增父环境隔离与显式覆盖测试。 |
| R5-05 固定测试端口互相冲突 | 监听 22 个旧端口后运行原操作历史测试，5 秒超时、8 秒外层结束；证据 `round5/occupied-ports-red.log`。 | 4 个测试文件共 23 处固定端口改用已有 `allocatePanelPort`；保留全部旧端口占用时 4 个入口 26/26 通过。 |

### 第 5 轮审查结论

Claude 复核了第 5 轮实际 diff、测试 helper 与新增测试，运行 `npm run check`、10 文件专项、全量回归和旧端口占用验证；未发现新的阻塞问题。Worker 设置写入现在与读取使用同一结构校验，写入结果不确定时不再报告成功；测试 helper 的动态端口注册、清理与子进程环境隔离一致，固定端口冲突消失。

第 5 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 5 轮专项 | 10 文件 61/61 通过，0 跳过。 |
| 旧端口全被占用时测试入口 | 4 文件 26/26 通过，子进程退出码均为 0。 |
| `npm test`（Windows 原生） | 982 项，974 通过、8 失败、0 跳过；4 项 Unix 路径/权限断言、4 项 SQLite/临时目录清理 EBUSY/ENOTEMPTY；失败数量随清理时序波动，均为既有环境限制。 |
| `git diff --check` | 通过。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round5/`；审计文档未被 Codex 修改（SHA-256 前后一致）。 |
| 提交与推送 | 代码提交 `6cb20f6` 已推送 `origin/main`；远端 SHA 直接核实与本地一致。 |

## 第 6 轮记录

检查角度：整体复查第 1 轮。对照 C1–C18 与前五轮记录，核对最终代码中前五轮修复是否仍成立，并从接口契约、输入校验、异常与失败路径、边界、数据一致性、前端交互和测试隔离角度寻找新问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R6-01 加速部署把未确认的 SSL/回退源写入当作成功 | 上游仅返回 `{success:true}` 或返回不一致值时，`setStrictSsl` 用 `"strict"` 补足结果、`setFallbackOrigin` 用目标回退源补足，部署继续创建自定义主机名；修复前 42 项中 17 项失败。 | 校验 SSL result 为对象且 `value === "strict"`（存在的 ID 须为字符串）、回退源 result 的 `origin` 与请求一致，否则 502 并进入既有反向补偿；`speed-deploy-write-recovery.test.js` 新增 20 项，确认 SSL/回退源/DNS 恢复且后续主机名写入未执行。 |
| R6-02 Worker 上传、Secret、子域用请求参数补造成功结果 | 上游缺失/null result 时，上传返回请求的 Worker 名称、Secret 返回请求名称、子域返回请求开关；三项 502 期望均出现 `Missing expected rejection`。 | 上传先经 `normalizeWorker` 再要求标识等于请求名称；Secret 要求 result 名称一致；子域要求 result 为对象且 `enabled` 布尔并等于请求值，存在 `previews_enabled` 时也须一致；失败均 502 提示重新读取；新增 `worker-write-confirmation.test.js`。 |
| R6-03 Worker 编辑器切换标签丢失未提交代码 | 在代码标签输入未提交内容后切到域名管理再返回，编辑框恢复为已部署代码；动作与视图往返可复现。 | `changeWorkerTab` 在离开代码标签、重新渲染前把当前 script 文本写入 `workersScriptDraft`（保留空白与空字符串）；切回恢复，提交成功后仍清空；`frontend-audit-regressions.test.js` 新增草稿往返、表单缺失和保存后清空用例。 |

### 第 6 轮审查结论

Claude 复核了第 6 轮实际 diff、三处修复与新增测试，运行 `npm run check`、9 个相关文件 155/155、全量回归和 `git diff --check`；未发现阻塞问题。写确认校验均在原有补偿路径内，失败时不再继续后续写入；草稿保存只发生在切出代码标签且有编辑表单时。

第 6 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 6 轮专项 | 9 文件 155/155 通过，0 失败。 |
| `npm test`（Windows 原生） | 1048 项，1038 通过、10 失败、0 跳过；4 项 Unix 路径/权限断言、6 项 SQLite/临时目录清理 EBUSY/ENOTEMPTY；均为既有环境限制，清理失败数量随运行波动。 |
| `git diff --check` | 通过。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round6/`；审计文档未被 Codex 修改。 |
| 提交与推送 | `fa1dd02` 已推送 `origin/main`；远端 SHA 直接核实与本地一致。 |

由于本轮（整体复查第 1 轮）发现了新的可验证问题，连续无新问题的复查计数重新开始：第 7 轮为整体复查第 1 轮（重新计数），第 8 轮为整体复查第 2 轮。

## 第 7 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前六轮记录，核对最终代码中既有修复是否仍成立，并从接口契约、输入校验、异常与失败路径、边界、数据一致性和前端交互角度寻找新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R7-01 Tunnel 配置写入结果未确认 | `updateTunnelConfiguration` 直接返回 `payload.result || null`，而读取路径要求 `config.ingress` 为数组并对异常返回 502；上游写入返回缺失/畸形 result 时接口仍返回 200。 | 抽取 `normalizeTunnelConfiguration`，读取与写入共用同一形状校验；写入异常返回 502，且错误信息不包含 ingress 内容。`tunnel-configuration-safety.test.js` 新增 11 类畸形写入响应用例，确认只写入一次且不泄露请求内容。 |
| R7-02 Worker 子域读取把异常响应伪装成明确状态 | `getSubdomainStatus` 使用 `payload.result || {}` 与 `Boolean(status.enabled)`：result 缺失显示“已禁用”，字符串 `"false"` 变成已启用；前端同样用 `Boolean(subdomain?.enabled)` 渲染并允许操作开关。 | 读取要求 result 为对象、`enabled` 为严格布尔，存在的 `previews_enabled` 也须为布尔，否则 502；`getWorker` 捕获后保留 warning 并将 `subdomain` 设为 null。前端仅在严格布尔时显示“已启用/已禁用”，未知状态显示“状态未知”、提示重新加载并禁用开关。新增读取畸形响应、详情 warning 与前端未知/已启用/已禁用渲染用例。 |
| R7-03 加速部署的 SSL/回退源恢复不校验返回 | 反向补偿中的 SSL PATCH 与 SaaS 回退源 PUT/DELETE 直接调用客户端，不检查返回内容；上游返回成功但保留新值时，部署错误不会报告该配置恢复失败。 | SSL 恢复校验 result 对象且 `value` 等于原值；回退源 PUT 恢复校验 `origin` 等于原值，DELETE 分支仍按 HTTP 成功确认并容忍 404。单项恢复失败继续执行其余补偿并汇总到“恢复失败”。`speed-deploy-write-recovery.test.js` 覆盖 SSL 与 SaaS 回退源在空对象/错误字段恢复响应下的 502、失败标签及其余资源恢复。 |

### 第 7 轮审查结论

Claude 复核了第 7 轮实际 diff、三处修复与新增测试，运行 `npm run check`、4 个定向文件 169/169、`git diff --check` 和全量回归；未发现阻塞问题。Tunnel 读写共用形状校验且错误不含请求内容；子域状态不再由兜底值推断，未知状态在服务端与前端均不可写；两项恢复校验都在原有补偿循环内，失败会汇总而不中断其他恢复。

第 7 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 7 轮专项 | 4 文件 169/169 通过，0 失败（Claude 复跑确认）。 |
| `npm test`（Windows 原生） | Claude 复跑 1080 项，1071 通过、9 失败、0 跳过；Codex 同轮另一次运行 1065 通过、15 失败。失败均为 Unix 路径/权限断言与 SQLite/临时目录清理 EBUSY/ENOTEMPTY，数量随清理竞争波动；未出现与本轮改动相关的失败。 |
| `git diff --check` | 通过。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round7/`；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `15d653d` 已推送 `origin/main`；远端 SHA 直接核实与本地一致。 |

本轮再次发现 3 个新的可验证问题，因此连续无新问题的复查计数再次重新开始：第 8 轮为整体复查第 1 轮（重新计数），第 9 轮为整体复查第 2 轮（最终复查）。

## 第 8 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前七轮记录，核对既有修复是否仍成立，并重点从异步重绘、设置读取契约和一键加速补偿结果确认角度寻找新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R8-01 Worker 异步重绘覆盖编辑器草稿 | 草稿只在切出代码标签时捕获。用户在代码页输入 A，切到域名页发起挂起路由请求，再切回代码页输入 B；请求 200/503 完成后的 `renderApp()` 把编辑器恢复成 A。列表刷新、子域等非脚本操作完成、保存失败后的重绘也能复现同类覆盖。 | 抽取 `captureWorkerScriptDraft()`，在 `loadWorkerRoutes`、`loadWorkers`（开始与结束）、`updateWorker` 非脚本操作结束与保存失败重绘前捕获当前编辑框内容；`changeWorkerTab` 复用。保存成功后的列表刷新使用 `preserveScriptDraft:false`：无继续编辑时维持草稿清空，部署确认后的新输入仍保留，新弹窗草稿不受旧请求影响。`frontend-audit-regressions.test.js` 新增 15 项，覆盖 200/503、先完成再切回、子域/列表/域名操作和保存失败时序。 |
| R8-02 设置读取不校验原始 value 类型/结构 | `normalizeSetting` 只要求 value 非 null。上游返回 `value:{}` 时，缓存/SSL 开关被 `fromApi` 转成 false，自动优化 minify 被转成三项全开，三项仍返回 `editable:true` 且无警告。 | 三处 `normalizeSetting` 在转换前校验原始值：有 `fromApi` 的开关必须命中定义值（含 `zrt`）；数字项必须为有限 number；字符串项必须为 string；minify 必须为普通对象且 html/css/js 均为 on/off。异常继续抛 502，由既有 `Promise.allSettled` 逐项生成 `editable:false` 的 fallback 与 warning，健康项保持可编辑。`zone-setting-read-contract.test.js` 新增 69 项，覆盖 `{}`/`[]`/布尔/类型混淆、非有限 JSON 数字、minify 缺字段和合法值对照。 |
| R8-03 一键加速 DNS 补偿未确认恢复/删除结果 | existingAccess 的恢复回滚只等待 `updateRecord`，返回结构合法但仍指向新优选域名也被当作成功；清理新记录时 DELETE 返回另一个格式合法的记录 ID 仍被视为删除成功。 | DNS 恢复比较规范化记录的 id、type、name、content、proxied，名称/内容不区分大小写；删除补偿比较返回 ID 与待删 ID。不一致分别抛 502“DNS 记录恢复结果未确认”“DNS 记录删除结果未确认”，进入既有“恢复失败”列表并继续其余补偿。`speed-deploy-write-recovery.test.js` 新增 9 项，覆盖五个恢复字段、大小写等价、正常恢复和删除错误 ID。 |

### 第 8 轮审查结论

Claude 复核了第 8 轮实际 diff、草稿捕获时序、三处设置校验与 DNS 补偿确认，运行 `npm run check`、4 个定向文件 161/161、11 个相关文件 204/204、`git diff --check` 和全量回归；未发现阻塞问题。草稿捕获只发生在实际重绘前，保存成功后的草稿清空与“部署确认后继续编辑”同时保留；设置异常按单项降级为只读，不影响健康项；DNS 恢复/删除失败均汇总而不中断 SSL、回退源和主机名恢复。

第 8 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 8 轮定向 | 4 文件 161/161 通过，0 失败（Claude 复跑确认）。 |
| 相关专项 | 11 文件 204/204 通过，0 失败（Claude 复跑确认）。 |
| `npm test`（Windows 原生） | Claude 复跑 1173 项，1164 通过、9 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、4 项 SQLite/临时目录清理 EBUSY、1 项 ENOTEMPTY，均为既有环境类别，未出现与本轮改动相关的失败。 |
| `git diff --check` | 通过。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round8/`；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `f3ced1d` 已推送 `origin/main`；远端 SHA 直接核实与本地一致。 |

按第 8 轮时的计划，第 9 轮为整体复查第 1 轮（重新计数）、第 10 轮为整体复查第 2 轮（最终复查）；第 9 轮实际发现 2 个新问题，计数再次重新开始，见下。

## 第 9 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前八轮记录，核对既有修复是否仍成立，并重点从跨模块数据流、资源响应契约、补偿确认和前端请求身份角度寻找新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R9-01 一键加速 DNS 回滚遗漏 TTL、备注确认 | 部署会把既有 CNAME 的 TTL 改为 1、备注改为“一键加速优选域名”；后续主机名写入失败时，恢复 PATCH 会提交原 TTL/备注，但确认只比较 id/type/name/content/proxied。恢复响应仍保留新 TTL 或管理备注时，错误仅显示原始主机名写入失败，未提示 DNS 恢复失败。 | `speed-deploy-service.js` 的 DNS 恢复确认新增 `ttl` 与 `comment` 严格比较；不一致进入既有恢复失败汇总并继续其他补偿。`speed-deploy-write-recovery.test.js` 新增 2 项，分别注入错误 TTL 与错误备注，验证错误汇总、原始 403、其他资源恢复和实际残留字段。 |
| R9-02 自动优化绕过资源列表校验 | 自动优化的 DNS、防火墙和页面规则列表直接使用上游 `result`：第二页出现 `{}`、数组或字符串时被当作无关条目跳过，仍写入前页健康记录并返回成功；缺失名称、错误 ID/content 的记录也能进入写入，`null` 会触发 TypeError。 | `automation-service.js` 在每页进入列表前调用 `normalizeDnsRecord`/`normalizeFirewallRule`/`normalizePageRule` 校验；防火墙与页面规则服务导出既有 normalizer 供复用。异常返回 502，读取路径生成格式警告。DNS 仍保留 raw 对象传递 tags/data/settings 等元数据。新增 `automation-dns-response-contract.test.js` 18 项，`automation-rule-preservation.test.js` 新增 28 项，覆盖跨页坏条目、写前拒绝、读取警告和正常对照。 |

### 第 9 轮审查结论

Claude 复核了实际 diff、三个 normalizer 的复用方式、DNS 恢复字段比较和新增测试，确认：自动优化在写入前校验所有页，异常按既有错误处理降级为 502/格式警告，不会提前写入健康记录；DNS 恢复仍按反向补偿顺序执行，单项失败汇总且不阻断其他补偿。独立运行 `npm run check`、6 个定向文件 213/213、11 个相关文件 204/204、`git diff --check` 均通过；全量 `npm test` 1221 项，1209 通过、12 失败，失败均落在已知 Windows 类别（4 项 Unix 路径/权限断言、4 项 SQLite EBUSY、2 项临时目录 ENOTEMPTY、2 项父测试汇总），未出现在本轮修改的测试中。Codex 另一次全量为 1210 通过、11 失败，差异来自临时目录清理竞态，类别相同。

R9-02 的边界结论：`DnsRecordsService.deleteRecord` 对缺失 `result.id` 的删除响应仍兼容；仓库安全记录明确保留该兼容，Cloudflare 官方 SDK 的 `RecordDeleteResponse.id` 也是可选，因此不把“缺少 ID”列为新问题；R8 对明确返回其他 ID 的拒绝继续有效。

第 9 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 9 轮定向 | 6 文件 213/213 通过，0 失败（Claude 复跑确认）。 |
| 相关专项 | 11 文件 204/204 通过，0 失败（Claude 复跑确认）。 |
| `npm test`（Windows 原生） | Claude 复跑 1221 项，1209 通过、12 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、4 项 SQLite EBUSY、2 项 ENOTEMPTY、2 项父测试汇总，均为既有环境类别。 |
| `git diff --check` | 通过。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round9-*`；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `d0bddd1` 已推送 `origin/main`；本轮审计记录随后单独提交，远端 SHA 直接核实。 |

本轮发现 2 个新的可验证问题，因此连续无新问题的复查计数再次重新开始：第 10 轮为整体复查第 1 轮（重新计数），第 11 轮为整体复查第 2 轮（最终复查）。

## 第 10 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前九轮记录，核对既有修复是否仍成立，并重点从写入结果确认、资源响应身份和补偿路径角度寻找新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R10-01 设置写入未确认 | 自动优化、Cache、SSL 的设置 PATCH 只依赖客户端 `success:true`；上游返回缺失/null/空/数组 result、错误 value 或其他设置 ID 时仍报告成功，自动优化还把未确认项计入 applied，预设全部空确认也返回成功。新增设置专项中 25 项在修复前失败。 | 新增 `src/services/cloudflare/zone-setting-write-confirmation.js` 的 `assertZoneSettingWrite`：result 必须为对象且 value 与请求深度相等，显式返回的 id 必须匹配设置 ID。接入自动优化、Cache、SSL；未确认抛 502。自动优化只把已确认项计入 applied 并保留逐项警告，全部失败抛 502；Cache/SSL 继续用 Promise.allSettled 等待所有已启动写入。新增 `zone-setting-write-confirmation.test.js`，更新 `zone-setting-write-settlement.test.js` 等。 |
| R10-02 自动优化资源开关未确认 | DNS 代理 PATCH 返回空 result、其他 ID 或非布尔/错误 proxied 时仍计成功；防火墙与页面规则创建/更新、分层缓存写入也可在空确认或错误状态下返回成功。 | `automation-service.js` 复用 DNS normalizer 并核对 ID 与严格布尔 proxied；防火墙核对 ID/action/expression/管理标记/paused，页面规则核对 ID/status/pattern/cache_everything，兼容旧防火墙单条目数组结果；分层缓存复用设置确认。DNS 批量只计算已确认记录并保留逐项警告，全部失败抛 502。`automation-dns-response-contract.test.js`、`automation-rule-preservation.test.js` 新增覆盖。 |
| R10-03 加速部署接受不一致的正向写入结果 | 访问 DNS 创建/更新返回结构合法但 type/name/content/proxied/ttl 不符或更新 ID 不符时仍继续修改 SSL/回退源/主机名并返回成功；自定义主机名返回错误 hostname/源站/SSL 配置或更新 ID 不符时也被接受。旧回滚确认完整，正向写入未作对应核对。 | `speed-deploy-service.js` 新增访问 DNS 与自定义主机名的正向确认：DNS 核对类型、域名、内容、代理、TTL 及更新 ID；主机名核对 ID/域名/源站与本次提交的 SSL method/type/min_tls_version；可选字段省略时按域名重读后确认。不一致进入既有反向补偿，恢复 DNS、SSL、回退源及既有主机名，新资源按既有流程清理。`speed-deploy-write-recovery.test.js` 新增覆盖。 |

### 第 10 轮审查结论

Claude 复核了实际 diff：新增确认模块只接受对象 result 与深度相等的 value；自动优化在逐项警告下只把确认成功的设置计入 applied；DNS 代理按严格布尔 proxied 判断；防火墙兼容单条目数组且核对管理标记与暂停状态；页面规则只提交状态字段但确认完整规则；加速部署在写入后核对资源身份，可选字段省略时重读，确认失败进入既有补偿队列。未发现阻塞问题。独立运行 `npm run check`（退出码 0）、12 个定向文件 281/281、15 个相关文件 399/399、`git diff --check`（退出码 0）均通过；全量 `npm test` 1315 项，1307 通过、8 失败，失败均为既有 Windows 类别（4 项 Unix 路径/权限断言、4 项 SQLite EBUSY），未出现在本轮修改的测试中。Codex 另一次全量为 1304 通过、11 失败，差异为临时目录清理竞态，类别相同。

第 10 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 10 轮定向 | 12 文件 281/281 通过，0 失败（Claude 复跑确认）。 |
| 相关专项 | 15 文件 399/399 通过，0 失败（Claude 复跑确认）。 |
| `npm test`（Windows 原生） | Claude 复跑 1315 项，1307 通过、8 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、4 项 SQLite EBUSY，均为既有环境类别。 |
| `git diff --check` | 通过，退出码 0。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round10-*`；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `6d9e8d4` 已推送 `origin/main`；本轮审计记录随后单独提交，远端 SHA 直接核实。 |

本轮发现 3 个新的可验证问题，因此连续无新问题的复查计数再次重新开始：第 11 轮为整体复查第 1 轮（重新计数），第 12 轮为整体复查第 2 轮（最终复查）。

## 第 11 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前十轮记录，核对既有修复是否仍成立，并重点从并发与幂等、写入响应身份、错误映射与测试稳定性角度寻找新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R11-01 自动优化规则并发创建/关闭竞态 | 规则读取、查找、创建没有写队列。首个 POST 挂起时，并发启用会再次读取空列表并创建重复的防火墙/页面规则；创建期间收到关闭请求会读取空列表后提前返回，首个创建完成后最终仍启用。新增并发测试 9 项中 6 项在修复前失败。 | `automation-service.js` 增加按 Zone（大小写归一）与规则种类/键隔离的队列，覆盖列表读取、写入确认、状态重读和异常结束；同规则重复启用复用现有资源，后续关闭成为最终状态，不同 Zone/规则独立执行。新增 `automation-rule-concurrency.test.js` 9 项。 |
| R11-02 加速部署 SSL 确认遗漏设置 ID | SSL 正向确认只检查 id 为字符串，恢复确认只比较 value，其他设置 ID 或空 ID 被接受；恢复 ID 错误未进入恢复失败汇总。新增 4 项测试在修复前全部失败。 | `speed-deploy-service.js` 两处确认在 id 明确存在时要求等于 `ssl`，保留可选 ID 省略兼容；正向失败停止后续写入并补偿，恢复失败汇总 SSL 标签并继续其他补偿。`speed-deploy-write-recovery.test.js` 新增 4 项。 |
| R11-03 测试动态端口可能命中 Fetch 禁止端口 | 本机 Windows 动态端口范围 1024–15000，与 Fetch 规范禁止端口重叠；`allocatePanelPort()` 与环境测试的 `listen()` 直接接受系统分配的端口，Fetch 在发出请求前报 `bad port`。Claude 全量复跑出现 2 项该失败，并实测 4045/5060/6000/6566/6666/6697/10080 等均被 Node fetch 拒绝。 | 新增 `test/helpers/fetch-safe-port.js` 统一禁止端口判定、安全监听与分配，命中禁止端口后关闭并重试（最多 100 次）；`allocatePanelPort()`、`panel-test-environment.test.js` 的 `listen()`、`auth-audit-regressions.test.js` 的 CLI 端口与 HTTP fixture 均接入。新增 `fetch-safe-port.test.js` 10 项，覆盖禁止端口、关闭/重试、异常传播、重试上限与真实 Fetch。 |

### 第 11 轮审查结论

Claude 复核了实际 diff：规则队列按 Zone+规则键串行，覆盖读取、写入、确认与状态重读，异常路径释放锁；同规则并发启用只创建一条规则，后续关闭成为最终状态；SSL 正向与恢复确认只拒绝明确不匹配的 ID；端口辅助工具在禁止端口上关闭监听后重试，保持 `allocatePanelPort()` 无参数兼容。未发现阻塞问题。独立运行 `npm run check`（退出码 0）、端口/环境/认证定向 3 文件 72/72、R11 定向 15 文件 316/316、相关 21 文件 424/424、`git diff --check`（退出码 0）均通过；全量 `npm test` 1338 项，1327 通过、11 失败，失败均为既有 Windows 类别（4 项 Unix 路径/权限断言、4 项 SQLite EBUSY、2 项 ENOTEMPTY、1 项父测试汇总），未出现在本轮修改的测试中，未再出现 `bad port`。

第 11 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 端口/环境/认证定向 | 3 文件 72/72 通过（Claude 复跑确认）。 |
| 第 11 轮定向 | 15 文件 316/316 通过，0 失败（Claude 复跑确认）。 |
| 相关专项 | 21 文件 424/424 通过，0 失败（Claude 复跑确认）。 |
| `npm test`（Windows 原生） | Claude 复跑 1338 项，1327 通过、11 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、4 项 SQLite EBUSY、2 项 ENOTEMPTY、1 项父测试汇总，均为既有环境类别；未出现 `bad port`。 |
| `git diff --check` | 通过，退出码 0。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round11-*`；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `f174329` 已推送 `origin/main`；本轮审计记录随后单独提交，远端 SHA 直接核实。 |

本轮发现 2 类产品问题和 1 类测试基础设施问题，因此连续无新问题的复查计数再次重新开始：第 12 轮为整体复查第 1 轮（重新计数），第 13 轮为整体复查第 2 轮（最终复查）。

## 第 12 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前十一轮记录，重点复核跨服务并发与幂等、写入确认、DNS 代理批量启停、设置写入串行、错误映射与测试覆盖。本轮发现并修复 2 类新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R12-01 DNS 代理批量启停与普通 DNS 更新竞态 | `AutomationService.updateDnsProxy` 在 Zone 级别没有串行队列，读取、筛选、逐条 PATCH 和状态重读可与其他代理请求交错；同一记录的普通 DNS 编辑还可能在代理 PATCH 期间被旧记录快照覆盖，导致类型、名称、内容、TTL 或备注回退。修复前 7 项回归中 5 项失败；中间版本仍以 1 项失败证明普通 DNS 更新没有共享记录锁；边界回归复现了等待期间记录已变为目标状态仍计入 `applied`、记录类型变化后继续代理写入。 | `updateDnsProxy` 按 Zone + `dns-proxy` 使用 `withRuleMutation` 串行覆盖读取、写入、确认和状态重读；`DnsRecordsService` 增加按 Zone+记录 ID 的 `withRecordMutation`，普通 DNS 更新/删除与代理写入共享记录锁；锁内重读最新记录并按完整字段 PATCH，仅改变 `proxied`；记录已处于目标状态不重复计数，类型/代理能力变化或记录消失时返回格式化 502。新增 `test/automation-dns-concurrency.test.js` 10 项，修复后 10/10 通过。 |
| R12-02 自动优化、缓存与 SSL 设置跨服务并发覆盖 | 自动优化普通设置和预设仅在 `AutomationService` 私有队列中串行；`CacheSettingsService.updateSettings` 与 `SslSettingsService.updateSettings` 会写相同的 Zone 设置，但没有共享该队列。自动优化先发起 `cache_level` PATCH 并挂起时，缓存页后发的 PATCH 仍会同时发出，先发写入可能最后完成并覆盖后发值。修复前两个回归均观察到第二个 PATCH 在首个请求挂起时发出（`2 !== 1`）。 | 新增 `ZoneSettingsMutationQueue`，按小写 Zone ID 排队；`bootstrap.js` 创建一个实例并注入 `AutomationService`、`CacheSettingsService` 和 `SslSettingsService`。三个服务的 `updateSettings` 以及 `applyPreset` 都将 PATCH、写入确认和最终状态读取放在同一个 Zone 队列操作中；不同 Zone 独立执行；单独构造服务时保留本地队列以兼容现有调用。新增 `test/zone-setting-cross-service-concurrency.test.js` 3 项，修复后 3/3 通过；`test/automation-setting-concurrency.test.js` 2 项继续覆盖服务内设置/预设顺序。 |

待下轮核实项：自动优化防火墙 toggle 使用 `AutomationService` 自有的 `firewall:<key>` 锁，而 `FirewallRulesService` 的 create/update/delete 没有对应队列；页面规则 toggle 与 `PageRulesService` 的写入也未共享跨服务锁。本轮只核实并记录，未复现/未改动，留给第 13 轮判断是否构成可证实的竞态并决定修复。

### 第 12 轮审查结论

Claude 复核实际 diff（9 个文件，+649/−94）：共享队列在操作完成或抛错时释放对应 Zone 锁，bootstrap 注入同一实例；DNS 代理在记录锁内重读最新记录、校验类型/代理能力/当前状态并按完整记录字段 PATCH，`applied.count` 只统计实际写入；缓存/SSL/自动优化设置写入、确认与最终读取整体串行，跨 Zone 仍并行。未发现阻塞问题。独立运行 `npm run check`（退出码 0）、新增 3 个测试文件 15/15 通过、`git diff --check`（退出码 0）；全量 `npm test` 1353 项，1345 通过、8 失败，失败均为既有 Windows 类别（4 项 Unix 路径/权限断言、4 项 SQLite EBUSY），未出现在本轮修改的测试中。Codex 另跑本轮新增与相关专项 269/269、全量同为 1345 通过/8 失败，串行诊断另有 2 项 `ENOTEMPTY` 清理波动。

第 12 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 本轮新增与相关专项 | Codex 269/269 通过，0 失败；Claude 复跑新增 3 文件 15/15。 |
| 跨服务队列回归 | 3/3 通过；修复前 2 项因后发 PATCH 提前发出而失败。 |
| `npm test`（Windows 原生） | Claude 复跑 1353 项，1345 通过、8 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、4 项 SQLite EBUSY，均为既有环境类别；Codex 最终复跑同为 1345/8，串行诊断另有 2 项 ENOTEMPTY。 |
| `git diff --check` | 通过，退出码 0。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/round12-*`；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `1d70e4b` 已推送 `origin/main`；本轮审计记录随后单独提交，远端 SHA 直接核实。 |

本轮发现并修复 2 类产品问题，连续无新问题的复查计数再次重新开始：第 13 轮为整体复查第 1 轮（重新计数），第 14 轮为整体复查第 2 轮（最终复查）。

## 第 13 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前十二轮记录，重点复核跨服务写入并发、自动优化与常规规则服务的隔离、WAF Ruleset 入口创建以及写入确认链路。本轮发现并修复 3 类新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R13-01 自动优化与常规防火墙写入交错 | 自动优化只持有自身规则键锁，`FirewallRulesService` 的 create/update/delete 没有共享队列。挂起的首个 POST/PATCH 之后常规写入仍会发出；反向顺序下 toggle 可读取尚未完成的旧状态，早期写入完成后可覆盖后发操作。 | `bootstrap.js` 创建并注入同一个 `ZoneRuleMutationQueue`：常规防火墙写入按小写 Zone 独占执行，覆盖资源读取、写入确认与最终状态读取；自动优化以共享模式进入同一队列，原有规则键锁继续保证同规则串行，后发操作等待前序操作完成。 |
| R13-02 自动优化与常规页面规则写入交错 | 页面规则 toggle 的私有锁与 `PageRulesService` 的记录锁彼此独立；挂起自动优化写入后，常规更新/删除可越过；反向顺序下 toggle 可读取旧列表或已在删除中的规则。 | 页面规则按 Zone 共享同一队列：常规 create/update/delete 独占执行，自动优化共享进入；原有页面规则记录锁保留，更新保持既有 actions/targets 等字段。 |
| R13-03 WAF 缺少阶段入口时并发创建冲突 | `createRulesetRule` 先查入口、404 后创建，读写整体没有队列。冻结第一次“入口不存在”的读取快照时，第二次请求先创建入口；第一次继续创建会撞入口冲突。 | 同 Zone 的 Ruleset create/update/delete 使用 `ruleset:<zone>` 独占队列；首次创建持锁覆盖入口读取、写入确认与入口复查，后续创建重读现有入口再追加规则，更新/删除等待创建完成。 |

待下轮核实项：`SpeedDeployService` 仍使用自身的 Zone 队列，SSL 正向写入与失败补偿未经过 `ZoneSettingsMutationQueue`。下一轮应挂起加速部署写入，在期间提交普通 SSL 设置并触发部署失败，确认后发已确认值是否被旧快照补偿覆盖。本轮只有代码线索，未复现，未列入已确认问题。

### 第 13 轮审查结论

Claude 复核了实际 diff（6 个文件，+665/−59）：共享队列按小写键隔离；独占操作在并发操作清空后才执行；等待中的独占写入会阻止后提交的共享操作越过，避免常规写入持续排不到；操作成功、上游拒绝或确认失败均释放队列；bootstrap 只创建一个实例并注入 `FirewallRulesService`、`PageRulesService` 和 `AutomationService`；防火墙/页面规则常规写入持独占锁，自动优化以共享模式进入，WAF 首次创建的入口读取与写入确认整体在锁内。未发现阻塞问题。独立运行 `npm run check`（退出码 0）、新增 24 项与原有自动优化并发 9 项共 33/33、`git diff --check`（退出码 0）均通过；全量 `npm test` 1377 项，1369 通过、8 失败，失败均为既有 Windows 类别（4 项 Unix 路径/权限断言、4 项 SQLite EBUSY），未出现在本轮修改的测试中。Codex 另跑 14 文件 238/238、17 文件 327/327 通过；旧实现对照 24 项中 22 项失败、2 项跨 Zone 对照通过，复现与修复证据完整。

第 13 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| 第 13 轮专项 | 新增 24 项 + 原自动优化并发 9 项，33/33 通过（Claude 复跑确认）；旧实现对照 24 项中 22 项失败、2 项跨 Zone 对照通过。 |
| 相关专项 | Codex 14 文件 238/238、17 文件 327/327 通过。 |
| `npm test`（Windows 原生） | Claude 复跑 1377 项，1369 通过、8 失败、0 跳过；失败为 4 项 Unix 路径/权限断言、4 项 SQLite EBUSY，均为既有环境类别。 |
| `git diff --check` | 通过，退出码 0。 |
| 工作区保全 | 复现与验证记录保存在 `artifacts/audit/`（`round13-*`）；审计文档未被 Codex 修改。 |
| 提交与推送 | 代码提交 `5b0b9f6` 已推送 `origin/main`；远端 SHA 直接核实与本地一致。 |

本轮发现并修复 3 类新的可验证问题，连续无新问题的复查计数再次重新开始：第 14 轮按整体复查第 1 轮（重新计数）执行；第 14 轮审查中又发现并修复 3 类问题（R14-01～R14-03），计数再次重置，第 15 轮按整体复查第 1 轮（重新计数）执行。

## 第 14 轮记录

检查角度：正式审查加速部署 SSL 快照/补偿并发、startServer SQLite 泄漏、Windows 平台断言三项修复。Claude 亲自查看了实际 diff、未跟踪测试与调用链，并独立复跑；Codex 在审查期间继续补充了同一主题的修复（单层共享队列、DNS 删除确认、Pages 构建配置写入确认、Fetch 安全端口夹具迁移）。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R14-01 加速部署补偿用旧快照覆盖后发已确认 SSL | 部署与普通 SSL 设置写入互不等待；部署失败补偿回写 `sslBefore` 时，可覆盖期间已成功保存的 `flexible`。双锁候选实现还会让“部署 A 挂起 → 部署 B 排队 → SSL 保存”重排为 `strict`。 | 部署、删除与 SSL/缓存/自动优化设置共享同一 `ZoneSettingsMutationQueue`，部署持锁覆盖快照读取、正向写入、补偿与失败汇总；`withZoneMutation` 直接进入共享队列，取消私有 Map。`speed-deploy-settings-concurrency.test.js` 覆盖等待、快照、补偿、失败恢复、跨 Zone 并行与排队顺序。 |
| R14-02 startServer 正常关闭与监听失败泄漏 SQLite | 旧实现只关闭 HTTP 服务，容器创建的 SQLite 连接未关闭；Windows 删除临时目录出现 `EBUSY`。 | `close` 事件及同步/异步监听失败均关闭 SQLite，重复关闭有守卫；成功监听后移除启动错误处理器，无其他错误监听者时继续抛出原错误。`server-lifecycle.test.js` 3 项修复前均为 `database is locked`。 |
| R14-03 Windows 平台断言失败 | `createConfig` 路径断言使用 `/var/lib/network/...`，POSIX `0600/0644` 权限断言在 Windows 不成立。 | 路径使用 `join` 生成平台路径；POSIX mode 断言仅在非 `win32` 执行，文件内容、密钥与初始化断言继续执行。README 同步说明 Windows/Linux Node.js 24 支持范围。 |

第 14 轮审查结论：

- 三项修复均通过独立复跑：`server-lifecycle.test.js` 3/3；并发测试其余 13 项通过；`startServer + server.close` 后临时目录删除由 `EBUSY` 变为 `ok`；Windows 路径/权限相关用例不再失败。
- 审查期间新增的单层共享队列消除了双锁重排，队列顺序回归稳定；新增访问记录的补偿删除使用 `expectedRecord`，避免覆盖后发编辑（新增路径通过）。
- 测试端口夹具迁移：直接 HTTP fixture 复用 `listenOnFetchSafePort`，两个 `startServer` 用例使用 `fetch-safe-server.js` 在关闭整套服务后重试，错误传播与 SQLite 释放保留；强制禁止端口 6000 的全量 1388/1388（Codex 日志）。
- 验证：`npm run check` 通过；相关 208 项 207 通过；`git diff --check` 通过。未通过项为 R15-01，已在第 15 轮修复并全绿。

## 第 15 轮记录

检查角度：整体复查第 1 轮（重新计数）。对照 C1–C18 与前十四轮记录，从资源契约、输入与异常、请求身份、边界、数据一致性及关键测试复核，重点检查共享队列后的补偿路径与测试夹具迁移。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R15-01 已存在访问记录的部署补偿覆盖后发已确认 DNS | `speed-deploy-settings-concurrency.test.js` 的既有记录并发用例确定性失败：部署挂起于 SSL 写入时，Worker 更新 DNS 为 `worker.example.net`；失败补偿随后把它覆盖回部署前快照 `before.example.net`。既有访问记录非面板管理时，部署更新后注册“恢复原快照”；补偿直接 `updateRecord(existingAccess.id, existingAccess)`，覆盖其间 Worker 优选或用户编辑已确认的 DNS。新增记录路径已用 `deleteRecord(..., { expectedRecord })` 防覆盖，既有记录恢复路径未做同等条件校验。 | `DnsRecordsService.updateRecord` 增加锁内重读：`unchangedRecord`（原快照）匹配时跳过 PATCH；`expectedRecord`（本次部署写入的受管值：CNAME、accessDomain、optimizedDomain、ttl 1、proxied false、管理备注）匹配时才恢复并保留逐字段确认；两者都不匹配返回 409「DNS 记录已发生变化，无法安全恢复。」并保留现值。加速部署正向更新用户已有 CNAME 时也校验预检快照，避免 Worker 先写入后被旧快照覆盖。回归覆盖第三方改写、原快照仍在时跳过补偿、Worker 先持记录锁等场景。 |
| R15-02 Worker 优选静默接管一键加速管理的同名 CNAME | Worker 优选对同一主机名调用 `upsertCnameRecord` 时，会把一键加速管理的 CNAME 改成 Worker 优选值并返回成功；部署结果与实际 DNS 不一致，`listManagedDomains` 因 comment 变化不再识别该加速域名。 | `upsertCnameRecord` 在记录锁内重读当前记录：comment 为「一键加速优选域名」时返回 409，说明该域名正由一键加速管理、需先删除对应加速部署，不写入；用户自建或其它备注的既有 CNAME 保持原改写行为。`createPreferredRoute` 的新建路由失败清理保持。回归覆盖部署挂起期间、部署成功后、用户自建对照，以及部署先/Worker 先两种记录锁顺序。 |

第 15 轮结论：发现 2 项新的可验证问题（R15-01、R15-02），连续无新问题计数停止。修复后相关专项 169/169、全量 1415/1415、`npm run check`、`git diff --check` 全部通过；Claude 独立复跑专项 20/20、相关 59/59 与全量 1415/1415。代码提交 `51d9907` 已推送 `origin/main`，远端 SHA 直接核实一致。修复并全绿后从第 16 轮重新计数：第 16 轮为整体复查第 1 轮，第 17 轮为第 2 轮（最终复查）。

## 审查分支第 16 轮记录（R16-01 SSL 事件）

检查角度：整体复查第 1 轮（重新计数）。从前端事件绑定与视图标记的一致性（C15/C16）并结合覆盖率低点复核寻找新的可验证问题。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R16-01 SSL/TLS 加密模式卡片点击无响应 | `public/js/views/zone/ssl-view.js:48-57` 把四张加密模式卡片渲染为 `<button type="button" data-ssl-setting="ssl" value="...">`，而 `public/js/events.js:371-376` 对 `[data-ssl-setting]` 只绑定 `change`。`change` 不在 `<button>` 点击时触发，全仓库无其他 `click` 绑定、内联 `onclick` 或事件委托。真实模块 + 假 DOM 运行时复现仅注册 `["change"]`。`test/zone-setting-editability.test.js` 只直接调用 `actions.updateSslSetting`，未覆盖 `bindEvents`。 | `events.js` 按元素类型绑定：`tagName === "BUTTON"` 用 `click`，复选框/`select` 保留 `change`；点击读取 `control.value` 调用 `updateSslSetting("ssl", value)`。新增 `test/ssl-setting-events.test.js` 2 项 bindEvents 级回归（模式卡点击、TLS 下拉与复选框 `change`）；修复前 1/2 失败，修复后 2/2 通过。 |

审查结论：实际 diff 仅 `events.js` 与新增测试；按钮 `click`/其余 `change` 与真实 DOM 大写 `tagName` 一致；`public/js/main.js:29` 每次 `renderApp` 后调用 `bindEvents`，动态重绘可重新绑定。交叉核对未发现第二处同类错配；`events.js:324` 的 `#focus-firewall-form` 无对应元素属既有死绑定（optional chaining 保护、无功能影响），列为可清理项，不计缺陷。

第 16 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0。 |
| 定向测试 | `ssl-setting-events` + `zone-setting-editability` 12/12 通过。 |
| `npm test`（Windows） | 串行 1417/1417 通过；默认并发受临时目录 `ENOTEMPTY` 清理抖动影响（见 R17-01）。 |
| `git diff --check` | 通过。 |

本轮发现 1 个新的可验证问题，连续无新问题计数归零：第 17 轮为整体复查第 1 轮（重新计数），第 18 轮为第 2 轮（最终复查）。

## 主线并行第 16 轮记录（032f364 / 4bd81ac）

检查角度：整体复查第 1 轮（重新计数）。在审查工作区既有未提交改动的同时，检查写入确认、共享队列、删除结果一致性与 Windows 全量测试稳定性。本轮发现并修复 4 类可验证问题（R16-01～R16-04）。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R16-01 tiered 缓存写入未进入共享设置队列 | `AutomationService.updateTieredCaching` 只使用私有 `withRuleMutation`，与缓存、SSL、自动优化、加速部署共享的 `ZoneSettingsMutationQueue` 不互斥；后发 tiered 操作可在其它设置写入挂起时通过 `getState` 读到旧或混合状态。 | 改用 `zoneSettingsMutationQueue.run(zoneId, ...)`，覆盖 PATCH、写入确认与最终状态读取；`automation-tiered-concurrency.test.js` 扩至 12 项，覆盖缓存/SSL 等待、已确认值读取、失败释放与跨 Zone 并行。 |
| R16-02 加速部署删除自定义主机名忽略返回 ID | `deleteDomainResources` 与补偿 `restoreCustomHostname` 直接忽略 `deleteAny` 返回值；上游返回其它资源 ID 时仍继续删除 DNS 并报成功。 | 两处均核对 `payload.result.id` 与待删 ID；不一致抛 502，正常删除路径不再继续删 DNS；`speed-delete-safety.test.js` 新增错误 ID、匹配、无 result/id、空响应与补偿用例。 |
| R16-03 证书、防火墙规则、页面规则删除直接采用上游 ID | `payload.result?.id || requestedId` 会把上游返回的其它资源 ID 当作成功结果返回前端；Ruleset 规则删除完全忽略响应。 | 四处改为“响应对象自身带 id 时必须等于请求 ID”，不一致抛 502，否则返回请求 ID；`resource-delete-confirmation.test.js` 新增 100 项，覆盖错误 ID、大小写、空值、非对象与 204；Ruleset 删除同时核对 ruleset ID。 |
| R16-04 Windows 并行全量测试临时目录 ENOTEMPTY | 多次全量运行偶发 `ENOTEMPTY: directory not empty`，发生在 SQLite 关闭后立即 `rm` 临时目录；不同测试轮流失败。 | 新增 `test/helpers/remove-temp-dir.js`，异步清理使用 `maxRetries: 10`、`retryDelay: 50`；16 个测试文件 27 处清理统一替换，`panel-test-environment.js` 同步清理加相同参数。 |

### 第 16 轮审查结论

Claude 亲自复核了实际 diff、删除确认调用链、共享队列与清理 helper；新增测试由 Codex 编写后 Claude 独立复跑。第 16 轮修复后连续两轮整体复查（第 17、18 轮）未发现新的可验证问题，连续无新问题计数满足收口条件。

第 16 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复核运行确认）。 |
| tiered 并发专项 | `automation-tiered-concurrency.test.js` 12/12 通过（Claude 独立复跑）。 |
| 删除确认专项 | `resource-delete-confirmation.test.js` 100/100；`speed-delete-safety`、`speed-delete-dns-consistency`、`dns-delete-confirmation` 合计 39/39 通过（Claude 独立复跑）。 |
| 相关专项 | Codex 运行 10 个测试文件 205/205 通过。 |
| Windows 全量 | 连续两次 `npm test` 均为 1547/1547 通过，0 失败、0 跳过（Claude 复跑）；此前偶发 `ENOTEMPTY` 未再出现。 |
| `git diff --check` | 通过，退出码 0。 |
| 提交与推送 | 代码与测试提交 `032f364`；审计记录随后提交并推送 `origin/main`。 |


## 第 17 轮记录

检查角度：整体复查第 1 轮（重新计数）。覆盖近期未复查的后端模块 C5/C7/C10/C12/C14，并复核 R16-01 无回归。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R17-01 Windows 并发全量测试的临时目录清理偶发 ENOTEMPTY | Windows 默认并发 `npm test` 时，`t.after` 的 `rm(..., { recursive: true, force: true })` 偶发 `ENOTEMPTY`。修复前默认并发连续 6 次失败（1–5 项），失败文件在 `account-request-context`、`api-token`、`auth-rate-limit`、`credential-destinations`、`session-recovery`、`speed-deploy-settings-concurrency`、`totp-secret-validation` 之间变化；失败全部来自收尾 `rm`，不是断言失败，失败后目录已为空。串行全量 1417/1417 通过。全仓库清理调用均未配置重试。 | 新增 `test/helpers/temp-dir.js`：`removeTempDir`/`removeTempDirSync` 统一使用 `{ force: true, recursive: true, maxRetries: 10, retryDelay: 100 }`；替换 16 个测试文件共 28 处及 `panel-test-environment.js` 的清理调用；新增 `test/temp-dir.test.js` 验证嵌套目录删除。测试语义不变。 |

审查结论：实际 diff 仅为清理调用替换、import 调整、新增清理 helper 与测试，断言与业务逻辑未变；全仓库仅剩 `encryption-key-recovery.test.js` 对单个密钥文件的 `rm(secretPath)`，不属于临时目录清理；`fs.rm`/`rmSync` 在 `recursive: true` 且配置重试时才会对 ENOTEMPTY、EBUSY、EPERM 等 Windows 瞬时错误退避重试。C5/C7/C10/C12/C14 未发现新的产品缺陷，R16-01 无回归。

第 17 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0。 |
| `npm test`（默认并发，修复前） | 连续 6 次失败，1–5 项临时目录 `ENOTEMPTY`。 |
| `npm test`（默认并发，修复后） | 连续 3 次 1418/1418 通过，0 失败。 |
| 串行全量 | 1418/1418 通过，0 跳过。 |
| `git diff --check` | 通过。 |

本轮发现 1 项新的可验证问题，连续无新问题计数归零：第 18 轮为整体复查第 1 轮（重新计数），第 19 轮为第 2 轮（最终复查）。

## 第 18 轮记录

检查角度：整体复查第 1 轮（重新计数）。抽查第 17 轮未重查的 C1–C4、C6、C8、C9、C11、C13、C15–C18，并复核 R16-01、R17-01 无回归。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R18-01 API 前缀大小写不一致 | 路由匹配使用 `/i`，但 `shouldRecord`、`isApiPath`、`isSessionRoute`、`isSetupRoute` 使用区分大小写的 `startsWith("/api/")`。大写 `POST /API/zones/:id/purge-cache` 会执行变更却不入操作历史；未知大写 API 路径落到静态文件并回退 `index.html` 200。 | 上述前缀判断统一转小写后比较，`compactPath` 使用 `/^\/api\//i`；路径参数本身不小写化。新增 `test/api-route-dispatch.test.js` 与 `test/operation-history.test.js` 覆盖大写变更入历史、未知大写 API 返回 JSON 404、小写行为不变。 |
| R18-02 Worker 名称 `queues` 被队列列表路由遮蔽 | `/api/workers/queues` 被精确特判为队列列表，`queues` 是合法 Worker 名称，创建后无法查看、更新、删除；`GET` 还会把队列列表当作 Worker 详情。 | 队列集合端点迁到 `/api/worker-queues`，移除精确特判，`public/js/api.js` 同步；新增测试覆盖 `queues` 的 GET/PUT/DELETE 命中单 Worker 路由与新端点返回队列。 |
| R18-03 DNS 批量添加请求体上限与业务上限不一致 | 控制器 `createBulk` 使用默认 64 KiB，而服务层允许 100 条 × 4096 字符；20 条 4096 字符 TXT 的 JSON 实测约 83 KB，被 413 拒绝。 | `createBulk` 传入有界的 `maxBytes: 4 MiB`，覆盖 100 条长文本及 JSON 转义开销；单条创建端点保留 64 KiB。新增请求体测试覆盖合法批量与超限 413。 |
| R18-04 Worker 优选的 DNS 写入缺少写确认与补偿 | DNS 写入成功但响应缺字段时 `normalizeDnsRecord` 抛 502，而写入可能已生效；`createPreferredRoute` 的 catch 只删除新建路由，不核对也不恢复 DNS，可能留下“DNS 指向优选、无路由”的半完成状态。 | `DnsRecordsService` 对 CNAME 写入响应不可核对时按名称回读：确认目标值返回真实记录，仍为原值重抛原错误，否则 502 提示“可能已写入”；`WorkersService` 在优选失败时按快照恢复或删除 DNS 并汇总清理错误。新增 `dns-record-write-confirmation`、`worker-preferred-route-consistency` 等回归。 |
| R18-05 Worker Tail 缺少上游结果时伪造成功 | `tail: payload.result || {}` 未校验，上游 `{ success: true }` 时服务返回空 `tail`，控制器 201，前端提示“会话已创建”。 | Tail 必须为对象且至少包含非空字符串 `id` 或 `url`，否则 502；前端仅在拿到会话信息时提示成功。新增 `worker-resource-response-contract` 用例。 |
| R18-06 优选路由创建与路由删除缺少串行化 | `deleteRoute` 不参与优选路由的串行锁；DNS 写入期间删除同一路由，优选创建仍返回 201 与已删除路由，最终留下无路由的优选 DNS。 | 普通路由创建、优选创建与删除共用按 Zone 的 `routeMutationLocks`；组合操作使用 `createRouteWithoutLock`/`deleteRouteWithoutLock` 避免自锁。新增并发回归。 |

恢复说明：软件更新后工作区回到 `2c00c07`，原第 16–18 轮提交不在本地 Git 对象中。按旧会话补丁恢复 R16-01、R17-01、R18-01 至 R18-06 的代码与测试，可核对的 28 个历史文件哈希全部一致，5 个新增文件按原始补丁重建，合并为提交 `78865d2`（fix: recover review fixes from rounds 16 through 18）。恢复依据与逐文件清单见 `docs/RECOVERY-2026-12-10.md`。

审查结论：Claude 亲自查看 `78865d2` 的实际 diff（生产代码仅 `api-routes.js`、`operation-history-service.js`、`dns-records-controller.js`、`dns-records-service.js`、`workers-service.js`、`public/js/events.js`、`public/js/api.js` 及对应测试）：大写前缀判断不影响路径参数；队列端点迁移后前端同步；批量体上限有界且单条端点不变；CNAME 回读确认在未变、已变、不可确认三种情况下行为明确；优选失败会补偿 DNS 并汇总清理错误；Tail 空结果拒绝；路由锁覆盖创建、优选与删除且组合操作不自锁。恢复记录中的浏览器验证覆盖 SSL 卡片点击、TLS 下拉、HTTPS 开关与 `/api/worker-queues`。未发现需要退回的问题。

第 18 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复跑）。 |
| 定向测试 | 恢复记录 11 文件 170/170 通过。 |
| `npm test`（Windows 默认并发） | 1429/1429 通过，0 失败、0 跳过（Claude 复跑）。 |
| 串行全量 | 1429/1429 通过，0 失败、0 跳过（Claude 复跑）。 |
| `git diff --check` | 通过。 |
| 提交 | 恢复提交 `78865d2`（分支 `kettu/review-fix-verify-liangyi`），尚未推送。 |

本轮发现 6 项新的可验证问题，连续无新问题计数归零：第 19 轮为整体复查第 1 轮（重新计数），第 20 轮为第 2 轮（最终复查）。

### 结束条件判定（第 18 轮后）

| 条件 | 状态 |
| --- | --- |
| 清单范围全部覆盖 | 是：C1–C18 均有轮次记录；第 16–18 轮增补 C2、C4、C6、C13、C15、C16、C18。 |
| 已发现明确问题都已修复并验证 | 是：R16-01、R17-01、R18-01 至 R18-06 均已修复并验证。 |
| 连续两轮整体复查无新问题 | 否：第 18 轮发现 6 项新问题，计数归零，需第 19、20 轮均无新问题。 |
| `npm run check`、`npm test` 通过 | 是：`npm run check` 退出码 0；默认并发与串行全量均 1429/1429。 |

### 分支与主线状态

- 本分支 `kettu/review-fix-verify-liangyi` 基于 `2c00c07`，恢复提交 `78865d2` 已包含第 16–18 轮全部代码与测试修复；本步骤随后提交审计记录。
- `origin/main` 已独立前进到 `4bd81ac`（`032f364` 删除确认与分层缓存串行、`4bd81ac` 并行线的第 16 轮记录），该线使用 `test/helpers/remove-temp-dir.js` 且测试总数为另一组数量。
- 最终收口推送前必须先把 `origin/main` 合入本分支并解决冲突：主要是 16 个以上测试文件的临时目录清理 helper（`test/helpers/temp-dir.js` 与 `test/helpers/remove-temp-dir.js` 二选一）以及两份「第 16 轮」审计记录。该合并未在本步骤执行，留给「全量验证并推送」步骤；合并后需重跑 `npm run check` 与全量 `npm test`。

## 第 19 轮记录

检查角度：整体复查第 1 轮（重新计数）。新角度包括浏览器强制执行的安全策略（CSP 运行时效果）、导航状态生命周期（跨主分区的请求身份、加载锁与提示归属）、后端畸形数据与异常分页；同时复核 R16-01、R17-01、R18-01 至 R18-06 无回归。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R19-01 CSP 拦截内联宽度，部署进度条始终满格 | CSP 为 `style-src 'self'`，`speed-view.js:135-136` 用内联 `style="width: N%"` 渲染进度条；浏览器实测内联宽度被拦截，填充条始终 100%。 | 改用原生 `<progress value max>` 并补充 `speed.css` 的进度样式；移除内联 `style`。`test/round19-frontend.test.js` 覆盖 0/50/100 且断言无 `style=`。 |
| R19-02 离开开发者资源分区后详情加载锁与写操作被永久阻塞 | 详情请求以 `state.mainSection` 判定归属；分区切换不清理详情状态。探针：详情 GET 挂起 → 切换主分区 → 响应返回后 `detailLoading` 仍为 true，切回后写操作 PUT 次数为 0。 | `openMainSection` 切换时调用 `resetDeveloperResourceDetail()` 并清除两类提示；详情上下文增加 `viewGeneration` 判定。回归覆盖详情/读取/写入挂起后切走再切回，断言锁清除、旧响应不覆盖、写操作恢复。 |
| R19-03 开发者资源提示跨分区串用并互相遮蔽 | 资源视图与模板视图共用 `renderNotice()` 并读取 `developerResourceNotice \|\| workerTemplateNotice`；KV 页会显示模板提示，模板成功提示可被旧资源错误遮蔽。 | `renderNotice(notice)` 接收明确消息，资源视图只传 `developerResourceNotice`、模板视图只传 `workerTemplateNotice`；切换主分区时清除两类提示。视图测试覆盖两类消息并存。 |
| R19-04 异常 `total_pages` 触发无界分页循环 | 12 处分页循环按上游 `total_pages` 持续请求，无内部上限；探针让 `total_pages = 当前页 + 1` 时服务持续发起请求。 | 新增 `src/services/cloudflare/pagination.js` 的 `assertListPageLimit`（上限 1000，与既有资源列表一致），接入 zones、账号、DNS、加速主机名、Workers、证书、页面规则、防火墙与自动优化共 12 处循环；超限抛 502。`test/cloudflare-pagination-bounds.test.js` 覆盖 12 处“1000 次后停止”与三页正常遍历。 |
| R19-05 自定义主机名回滚覆盖并发第三方修改或删除非本次创建的主机名 | `restoreCustomHostname` 只比较当前 id，随后直接 PATCH 回快照；`before == null` 时按名称删除任意同名主机名。探针：第三方把同 id 主机名改为 origin B 后，回滚覆盖为 origin A；同名但非本次创建的主机名也会被删除。 | 回滚记录本次写入的 `written.id` 与配置：按 id 重新读取，当前配置等于本次写入值才恢复/删除，已等于快照则跳过，第三方已改则 409 并保留现值；POST 结果未确认 id 时不删除同名主机名。`test/speed-hostname-rollback-concurrency.test.js` 覆盖并发修改保留、模糊 POST 不删除、仅删除 POST 返回 id 三种场景。 |
| R19-06 Tunnel 连接数组含 `null` 时抛 TypeError 并返回 500 | `normalizeTunnel` 直接 `connections.filter((connection) => !connection.is_pending_reconnect)`；`connections: [null]` 触发 TypeError，经错误映射返回 500 并外泄内部文本。 | 校验 `connections` 为数组且每项为非数组对象，否则抛 502 业务错误；`undefined` 仍按 0 连接。`test/developer-resources.test.js` 等覆盖。 |
| R19-07 Pages 部署/域名响应未校验 | `result: null` 静默变为空列表，`[null]` 触发 TypeError，`[{}]` 生成空白行。 | 列表端点要求 `result` 为数组，否则 502；条目 normalizer 要求至少 `id`（域名允许 `name`）。`test/developer-resource-boundaries.test.js` 覆盖 null、`[null]`、`[{}]`。 |

审查结论：Claude 亲自查看 `a520814` 的实际 diff：进度条改为原生 `<progress>` 且无内联样式；详情锁在分区切换时同步清理，并以 `viewGeneration` 阻止旧响应回写；两类提示按视图分离并在切换时清除；分页上限统一为 1000 且有界；主机名回滚只操作本次写入 id 并在第三方修改时 409；Tunnel/Pages 异常响应转为 502。定向测试 6 文件 145/145，默认并发与串行全量均 1466/1466，`npm run check` 与 `git diff --check` 通过。未发现需要退回的问题。

**待第 20 轮核实的线索（未计入已确认问题）**：`restoreCustomHostname` 以 `customHostnameConfiguration(current)` 与本次写入的完整 `ssl.settings` 做深度比较。若 Cloudflare 在读取结果中补齐默认 SSL 设置（如 `http2`、`tls_1_3` 等），回读配置会与请求体不完全相等，回滚可能返回 409 而不是恢复/删除本次资源。用假客户端返回额外 `ssl.settings` 字段即可确定性复现。该行为取决于上游响应形状，未在本轮计为确认缺陷；第 20 轮应补一个带额外默认设置的夹具，确认是否需要改为只比较受控字段（origin、ssl method/type/min_tls_version）。

第 19 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复跑）。 |
| 定向测试 | 6 文件 145/145 通过（Claude 复跑）。 |
| `npm test`（Windows 默认并发） | 1466/1466 通过，0 失败、0 跳过（Claude 复跑）。 |
| 串行全量 | 1466/1466 通过，0 失败、0 跳过（Claude 复跑）。 |
| `git diff --check` | 通过；工作区干净。 |
| 提交 | 修复提交 `a520814`（分支 `kettu/review-fix-verify-liangyi`），尚未推送。 |

本轮发现 7 项新的可验证问题（R19-01 至 R19-07），连续无新问题计数归零：第 20 轮为整体复查第 1 轮（重新计数），第 21 轮为整体复查第 2 轮（最终复查）。

### 结束条件判定（第 19 轮后）

| 条件 | 状态 |
| --- | --- |
| 清单范围全部覆盖 | 是：C1–C18 均有轮次记录；第 19 轮增补 C5、C6、C8、C10、C11、C12、C13、C14、C15、C16。 |
| 已发现明确问题都已修复并验证 | 是：R16-01、R17-01、R18-01 至 R18-06、R19-01 至 R19-07 均已修复并验证。 |
| 连续两轮整体复查无新问题 | 否：第 19 轮发现 7 项新问题，计数归零，需第 20、21 轮均无新问题。 |
| `npm run check`、`npm test` 通过 | 是：`npm run check` 退出码 0；默认并发与串行全量均 1466/1466。 |

## 第 20 轮记录

检查角度：整体复查第 1 轮（重新计数）。核实第 19 轮留下的 SSL 回滚比较线索，检查弹窗 saving 锁的导航归属、CSP 内联样式全量排查、分页上限覆盖审计，并复核第 19 轮修复 diff。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R20-01 自定义主机名回滚用完整 `ssl.settings` 深度比较，上游补齐默认设置时误报 409 | `customHostnameUpdateBody` 只写 `min_tls_version`，而 `customHostnameConfiguration` 从回读结果复制完整 `ssl.settings`；假客户端回读额外带 `http2`、`tls_1_3` 时，新建主机名回滚不删除、已有主机名回滚不恢复，均返回 409。 | 新增 `sameCustomHostnameConfiguration`，只比较 `custom_origin_server`、`ssl.method`、`ssl.type`、`ssl.settings.min_tls_version`；预检查、删除判定与 PATCH 后校验统一使用。受控字段被第三方修改仍返回 409。`speed-hostname-rollback-concurrency.test.js` 新增额外/缺失默认字段、已恢复短路与四类受控字段冲突用例。 |
| R20-02 创建/删除弹窗的 saving 锁在切换主分区后不释放 | 弹窗状态未纳入主分区清理；创建/删除挂起后切到其他分区，响应返回后 `developerResourceSaving` 仍为 true、弹窗仍为 create/delete；切回后 `ensureDeveloperResourcesLoaded` 因 `loadedType` 匹配跳过重载，再次提交发出 0 个请求。 | 提取 `resetDeveloperResourceModal`，主分区切换时重置弹窗、删除确认与 saving，并使 `developerResourceLoadedType` 失效；弹窗上下文增加 `viewGeneration`，旧响应不能覆盖新弹窗；成功但被放弃的写操作按账号/会话隔离记录待刷新标记，在无新弹窗/详情时重载列表。`resource-request-identity.test.js` 覆盖创建/删除挂起、切换分区、旧响应隔离、重开弹窗延后刷新与关闭后刷新。 |

审查补充（同一轮内追加修复 `13b7aa2`）：同一分区直接关闭挂起中的弹窗不会改变分区代次，旧实现因此提前退出刷新，成功写入后列表不更新。修复后不再要求分区代次变化，仍核对资源账号、面板账号、会话 token 与数据代次；上下文有效时记录待刷新标记，无新弹窗/详情则立即重载，否则延后到关闭时重载。新增 4 项回归（修复前 4/4 失败），并保留“无放弃写入时关闭不请求列表”的边界。

审查结论：Claude 亲自查看 `1f211d7` 与 `13b7aa2` 的实际 diff：回滚比较已收敛到受控字段，上游默认设置不再误报；弹窗状态在分区切换时同步清理，旧响应由 `viewGeneration` 与请求身份双重拦截；待刷新标记绑定账号、会话与数据代次，不会跨账号或覆盖新弹窗；关闭时刷新有明确的“存在被放弃写入”前提，未引入无意义请求。定向测试 3 文件 51/51，默认并发与串行全量均 1493/1493，`npm run check` 与 `git diff --check` 通过。未发现需要退回的问题。

第 20 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复跑）。 |
| 定向测试 | `speed-hostname-rollback-concurrency`、`resource-request-identity`、`round19-frontend` 共 51/51 通过（Claude 复跑）。 |
| `npm test`（Windows 默认并发） | 1493/1493 通过，0 失败、0 跳过（Claude 复跑）。 |
| 串行全量 | 1493/1493 通过，0 失败、0 跳过（Claude 复跑）。 |
| `git diff --check` | 通过；工作区干净。 |
| 提交 | 修复提交 `1f211d7`、审查补充 `13b7aa2`（分支 `kettu/review-fix-verify-liangyi`），尚未推送。 |

本轮发现 2 项新的可验证问题（R20-01、R20-02），连续无新问题计数归零：第 21 轮为整体复查第 1 轮（重新计数），第 22 轮为整体复查第 2 轮（最终复查）。

### 结束条件判定（第 20 轮后）

| 条件 | 状态 |
| --- | --- |
| 清单范围全部覆盖 | 是：C1–C18 均有轮次记录；第 20 轮增补 C12、C15、C16。 |
| 已发现明确问题都已修复并验证 | 是：R16-01、R17-01、R18-01 至 R18-06、R19-01 至 R19-07、R20-01 至 R20-02 均已修复并验证。 |
| 连续两轮整体复查无新问题 | 否：第 20 轮发现 2 项新问题，计数归零，需第 21、22 轮均无新问题。 |
| `npm run check`、`npm test` 通过 | 是：`npm run check` 退出码 0；默认并发与串行全量均 1493/1493。 |

## 第 21 轮记录

检查角度：整体复查第 1 轮（重新计数）。检查回滚比较与回滚写入的一致性、弹窗导航归属的完整生命周期，并复核前 20 轮修复。

| 已确认问题 | 证据与原行为 | 修复与回归测试 |
| --- | --- | --- |
| R21-01 自定义主机名回滚仍用完整快照 PATCH，覆盖第三方对非受控 SSL 设置的并发修改 | 第 20 轮把冲突判定收敛到受控字段后，回滚 PATCH 仍发送 `customHostnameConfiguration(before)` 的完整 `ssl.settings`。假客户端场景：快照 `http2: "off"`、第三方改为 `"on"`，受控字段与本次写入一致，回滚 PATCH 把 `http2` 写回 `"off"`，最终校验只看受控字段不报错（`third-party http2 preserved: false`）。Cloudflare 文档明确 PATCH 会整体替换 `ssl.settings`，因此仅发送 `min_tls_version` 也会丢失其它设置。 | 回滚 PATCH 以回读的 `current.ssl.settings` 为底，只覆盖快照的 `min_tls_version`，同时恢复源站与 SSL method/type；正常更新已有主机名时同样保留现有非受控设置。`speed-hostname-rollback-concurrency.test.js` 新增 8 项回归（更新保留设置、四类非受控字段并发变化、设置新增/移除、失败部署回滚），修复前 8/8 失败。 |

审查结论：Claude 亲自查看 `65097af` 的实际 diff：回滚体以当前设置为底覆盖受控的 `min_tls_version`，不再写回快照中的其它设置；正常更新路径与实际写入记录共用同一构造方式；受控字段并发变化仍返回 409，已恢复状态仍短路。新增测试覆盖新增、移除与四类非受控字段变化，修复前均失败。定向 2 文件 113/113，默认并发与串行全量均 1501/1501，`npm run check` 与 `git diff --check` 通过。未发现需要退回的问题。

第 21 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复跑）。 |
| 定向测试 | `speed-hostname-rollback-concurrency` + `speed-deploy-write-recovery` 113/113 通过（Claude 复跑）。 |
| `npm test`（Windows 默认并发） | 1501/1501 通过，0 失败、0 跳过（Claude 复跑）。 |
| 串行全量 | 1501/1501 通过，0 失败、0 跳过（Claude 复跑）。 |
| `git diff --check` | 通过；工作区干净。 |
| 提交 | 修复提交 `65097af`（分支 `kettu/review-fix-verify-liangyi`），尚未推送。 |

本轮发现 1 项新的可验证问题（R21-01），连续无新问题计数归零：第 22 轮为整体复查第 1 轮（重新计数），第 23 轮为整体复查第 2 轮（最终复查）。

### 结束条件判定（第 21 轮后）

| 条件 | 状态 |
| --- | --- |
| 清单范围全部覆盖 | 是：C1–C18 均有轮次记录；第 21 轮增补 C12。 |
| 已发现明确问题都已修复并验证 | 是：R16-01、R17-01、R18-01 至 R18-06、R19-01 至 R19-07、R20-01 至 R20-02、R21-01 均已修复并验证。 |
| 连续两轮整体复查无新问题 | 否：第 21 轮发现 1 项新问题，计数归零，需第 22、23 轮均无新问题。 |
| `npm run check`、`npm test` 通过 | 是：`npm run check` 退出码 0；默认并发与串行全量均 1501/1501。 |

## 第 22 轮记录

检查角度：整体复查第 1 轮（重新计数）。复核第 21 轮修复的实际行为，并从认证/会话/CSRF 与路由派发（C2/C3）、静态文件与来源校验、部署与 CI（C17）、前端 CSP 残留等新角度排查。

| 项目 | 结果 |
| --- | --- |
| 第 21 轮修复复核 | `customHostnameUpdateBody` 合并现有设置并只覆盖 `min_tls_version`；回滚以回读当前设置为底；受控字段并发修改仍 409。探针确认 `third-party http2 preserved: true`，未引入新缺陷。 |
| 历轮修复回归 | R16-01、R17-01、R18-01～06、R19-01～07、R20-01～02、R21-01 定向回归 280/280 通过，0 失败、0 跳过。 |
| C2/C3 | 登录门禁、同源校验与 CSRF 覆盖逐条核对；`csrfExemptRoutes` 仅含登录/初始化端点且受同源、口令与限流保护；会话 Cookie `HttpOnly`、`SameSite=Lax`，TOTP 计数条件更新防重放。未发现绕过或状态泄漏。 |
| 静态文件与来源 | 路径解码、NUL、`..`/反斜杠穿越与根目录前缀判断均有防护；未知 API 路径返回 JSON 404；缺 Origin/Referer 放行符合浏览器同源语义，变更请求另有 CSRF。 |
| C17 | Dockerfile 固定 Node 24、非 root、只读源码与健康检查；CI 固定 action SHA、先测后构建。未发现版本或权限回归。 |
| CSP 残留 | 全量检索 `public/`，无内联 `style=`、内联事件处理器、`setAttribute("style")` 或 `cssText`；第 19 轮进度条修复未回退。 |
| 加速部署窄窗口 | 正常更新使用预检快照合并设置，预检与 PATCH 之间第三方修改非受控设置存在窄窗口；属既有设计限制且不涉及受控字段，未计为新的可验证缺陷。 |

本轮**未发现新的可验证问题**。连续无新问题计数为 1；第 23 轮为整体复查第 2 轮（最终复查），须同样无新问题才满足收口条件。

第 22 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复跑）。 |
| `npm test`（Windows 默认并发） | 1501/1501 通过，0 失败、0 跳过（Claude 复跑）。 |
| 串行全量 | 1501/1501 通过，0 失败、0 跳过（Claude 复跑）。 |
| 定向回归 | 19 个文件 280/280 通过；R20/R21 专项 52/52 通过。 |
| `git diff --check` | 通过；工作区干净。 |
| 提交 | 本轮只读检查，无代码或文档提交；HEAD 为 `0788487`。 |

### 结束条件判定（第 22 轮后）

| 条件 | 状态 |
| --- | --- |
| 清单范围全部覆盖 | 是：C1–C18 均有轮次记录；第 22 轮增补 C2、C3、C17。 |
| 已发现明确问题都已修复并验证 | 是：截至 R21-01 的全部问题均已修复并验证。 |
| 连续两轮整体复查无新问题 | **未满足**：第 22 轮无新问题（计数 1），仍需第 23 轮同样无新问题。 |
| `npm run check`、`npm test` 通过 | 是：`npm run check` 退出码 0；默认并发与串行全量均 1501/1501。 |

## 第 23 轮记录

检查角度：整体复查第 2 轮（最终复查）。复核历轮修复，并从前端输出转义与属性注入、API 客户端路径编码、Cloudflare 客户端边界、统计日期范围、服务启动/关闭及既有安全控制等新角度排查。

| 项目 | 结果 |
| --- | --- |
| 历轮修复回归 | R16-01、R17-01、R18-01～06、R19-01～07、R20-01～02、R21-01 定向回归 21 个文件 332/332 通过，0 失败、0 跳过。 |
| 前端输出转义 | 操作历史、统计安全事件、开发者资源列表/详情/模板、Workers 路由/自定义域/Secret/Cron/部署等视图均对 API 或用户输入字段使用 `escapeHtml`；`data-*` 中的 Key 先 `encodeURIComponent` 再转义。未发现存储型或反射型 XSS。 |
| API 客户端路径 | `public/js/api.js` 中资源 ID、脚本名、域名与账号 ID 均经 `encodeURIComponent`，查询参数经 `URLSearchParams` 构造，与后端路由及控制器校验一致。 |
| Cloudflare 客户端 | `makeUrl` 拒绝协议、`?`/`#`、控制字符与点段；`request` 限定 origin/path、禁止重定向、15 秒超时并中断响应体；错误消息对 Token/Key 脱敏。未发现越权或密钥泄漏。 |
| 统计服务 | 日期严格校验 `YYYY-MM-DD` 且回写一致；自定义范围上限 90 天、趋势上限 30 天；GraphQL 仅使用参数化变量与常量 `limit`。 |
| 服务生命周期 | 非回环监听强制 HTTPS `PUBLIC_ORIGIN` 与 `SECURE_COOKIES=true`；监听失败与关闭路径关闭 SQLite 且只执行一次；请求异常统一转为 JSON 错误。 |
| 既有控制 | 登录门禁、同源校验、CSRF、会话 Cookie `HttpOnly`/`SameSite=Lax`、TOTP 条件消费、静态路径穿越防护、CSP 无内联样式/处理器均保持有效。 |

本轮**未发现新的可验证问题**。第 22、23 轮连续两轮整体复查均无新问题，结束条件 3 满足。

第 23 轮检查结果：

| 检查 | 实际结果 |
| --- | --- |
| `npm run check` | 通过，退出码 0（Claude 复跑）。 |
| `npm test`（Windows 默认并发） | 1501/1501 通过，0 失败、0 跳过（Claude 复跑）。 |
| 串行全量 | 1501/1501 通过，0 失败、0 跳过（Claude 复跑）。 |
| 定向回归 | 21 个文件 332/332 通过。 |
| `git diff --check` | 通过；工作区干净。 |
| 提交 | 审计检查为只读，无代码提交；本条记录随本步骤文档提交；检查时 HEAD 为 `efe29bc`。 |

### 结束条件判定（第 23 轮后，最终）

| 条件 | 状态 |
| --- | --- |
| 清单范围全部覆盖 | 满足：C1–C18 均有轮次记录；第 23 轮增补 C1、C5、C7、C15、C16。 |
| 已发现明确问题都已修复并验证 | 满足：R16-01、R17-01、R18-01 至 R18-06、R19-01 至 R19-07、R20-01 至 R20-02、R21-01 均已修复并验证。 |
| 连续两轮整体复查无新问题 | 满足：第 22、23 轮均未发现新的可验证问题。 |
| `npm run check`、`npm test` 通过 | 满足：`npm run check` 退出码 0；默认并发与串行全量均 1501/1501。 |

**四项结束条件全部满足**，可进入「全量验证并推送」。收口前必须先合并 `origin/main`（已到 `4bd81ac`），解决临时目录 helper 与两份「第 16 轮」审计记录冲突，合并后重跑 `npm run check`、默认并发与串行全量测试，再推送 `main`。

## 验证汇总

- 第 1 轮专项回归：174/174 通过。
- 第 2 轮专项回归：295/295 通过（Claude 复核）。
- 第 3 轮专项回归：226/226 通过（Claude 复核）。
- 第 4 轮专项回归：34 文件 424/424；F1-F6 后 37 文件 526/526；Claude 复跑新增/相关五文件 100/100。
- 第 5 轮专项回归：10 文件 61/61（Claude 复核）；旧端口全被占用时 4 个测试入口 26/26。
- 第 6 轮专项回归：9 文件 155/155（Claude 复核）。
- 第 7 轮专项回归：4 文件 169/169（Claude 复核）。
- 第 8 轮专项回归：4 文件 161/161；相关 11 文件 204/204（Claude 复核）。
- 第 9 轮专项回归：6 文件 213/213；相关 11 文件 204/204（Claude 复核）。
- 第 10 轮专项回归：12 文件 281/281；相关 15 文件 399/399（Claude 复核）。
- 第 11 轮专项回归：15 文件 316/316；相关 21 文件 424/424；端口/环境/认证 3 文件 72/72（Claude 复核）。
- 第 12 轮专项回归：Codex 新增与相关 269/269；Claude 复跑新增 3 文件 15/15；跨服务队列 3/3（修复前 2 项失败）。
- 第 13 轮专项回归：新增跨服务 24 项 + 原自动优化并发 9 项，33/33（Claude 复核）；旧实现对照 24 项中 22 项失败、2 项跨 Zone 对照通过；Codex 相关 14 文件 238/238、17 文件 327/327。
- 第 3 轮 Windows 全量：884 项，873 通过、11 项环境相关失败。
- 第 4 轮 Windows 全量：977 项，964 通过、13 项环境相关失败；完整回归需在 Linux Node.js 24 环境复核。
- 第 5 轮 Windows 全量：982 项，974 通过、8 项环境相关失败；完整回归需在 Linux Node.js 24 环境复核。
- 第 6 轮 Windows 全量：1048 项，1038 通过、10 项环境相关失败；完整回归需在 Linux Node.js 24 环境复核。
- 第 7 轮 Windows 全量：1080 项，Claude 复跑 1071 通过、9 项环境相关失败（Codex 另一次运行 1065 通过、15 失败，类别相同）；完整回归需在 Linux Node.js 24 环境复核。
- 第 8 轮 Windows 全量：1173 项，Claude 复跑 1164 通过、9 项环境相关失败（4 项路径/权限、4 项 EBUSY、1 项 ENOTEMPTY）；完整回归需在 Linux Node.js 24 环境复核。
- 第 9 轮 Windows 全量：1221 项，Claude 复跑 1209 通过、12 项环境相关失败（4 项路径/权限、4 项 EBUSY、2 项 ENOTEMPTY、2 项父测试汇总）；Codex 另一次运行 1210 通过、11 失败，差异为临时目录清理竞态；完整回归需在 Linux Node.js 24 环境复核。
- 第 10 轮 Windows 全量：1315 项，Claude 复跑 1307 通过、8 项环境相关失败（4 项路径/权限、4 项 EBUSY）；Codex 另一次运行 1304 通过、11 失败，差异为临时目录清理竞态；完整回归需在 Linux Node.js 24 环境复核。
- 第 11 轮 Windows 全量：1338 项，Claude 复跑 1327 通过、11 项环境相关失败（4 项路径/权限、4 项 EBUSY、2 项 ENOTEMPTY、1 项父测试汇总）；未出现 `bad port`；完整回归需在 Linux Node.js 24 环境复核。
- 第 12 轮 Windows 全量：1353 项，Claude 复跑 1345 通过、8 项环境相关失败（4 项路径/权限、4 项 EBUSY）；Codex 最终复跑同为 1345/8，串行诊断另有 2 项 ENOTEMPTY；完整回归需在 Linux Node.js 24 环境复核。
- 第 13 轮 Windows 全量：1377 项，Claude 复跑 1369 通过、8 项环境相关失败（4 项路径/权限、4 项 EBUSY）；完整回归需在 Linux Node.js 24 环境复核。
- 第 14 轮专项回归：`server-lifecycle` 3/3、`speed-deploy-settings-concurrency` 13/14（R15-01 失败）、`pages-build-write-confirmation` 15/15、`fetch-safe-port` 10/10；相关 208 项 207 通过（Claude 复跑）。
- 第 14 轮 Windows 全量：1409 项，1408 通过、1 失败（R15-01），0 跳过；`npm run check` 与 `git diff --check` 通过。
- 第 14/15 轮最终（R15-01/R15-02 修复后）：相关专项 169/169；`speed-deploy-settings-concurrency` 20/20、相关 6 文件 59/59（Claude 复跑）；Windows 全量 1415 项，1415 通过、0 失败、0 跳过（Claude 复跑）；`npm run check` 与 `git diff --check` 通过。
- 第 16 轮专项回归：`ssl-setting-events` + `zone-setting-editability` 12/12（Claude 复核）；修复前 `ssl-setting-events` 1/2 失败，修复后 2/2 通过；串行全量 1417/1417。
- 第 17 轮：修复前默认并发 `npm test` 连续 6 次失败（1–5 项 ENOTEMPTY），修复后默认并发连续 3 次 1418/1418（Claude 复核），串行全量 1418/1418。
- 第 18 轮：恢复记录 11 文件 170/170；Claude 复跑默认并发 `npm test` 1429/1429、串行全量 1429/1429，均 0 失败、0 跳过；`npm run check` 与 `git diff --check` 通过。
- 第 19 轮：定向 6 文件 145/145；Claude 复跑默认并发 `npm test` 1466/1466、串行全量 1466/1466，均 0 失败、0 跳过；`npm run check` 与 `git diff --check` 通过。
- 第 20 轮：定向 3 文件 51/51；Claude 复跑默认并发 `npm test` 1493/1493、串行全量 1493/1493，均 0 失败、0 跳过；`npm run check` 与 `git diff --check` 通过。
- 第 21 轮：定向 2 文件 113/113；Claude 复跑默认并发 `npm test` 1501/1501、串行全量 1501/1501，均 0 失败、0 跳过；`npm run check` 与 `git diff --check` 通过。
- 第 22 轮：定向回归 19 文件 280/280、R20/R21 专项 52/52；Claude 复跑默认并发 `npm test` 1501/1501、串行全量 1501/1501，均 0 失败、0 跳过；本轮未发现新问题，连续无新问题计数 1。
- 第 23 轮：定向回归 21 文件 332/332；Claude 复跑默认并发 `npm test` 1501/1501、串行全量 1501/1501，均 0 失败、0 跳过；`npm run check` 与 `git diff --check` 通过；本轮未发现新问题，连续无新问题计数 2，四项结束条件全部满足。
- Linux 全量、安装器与构建检查：待最终轮在 CI 或 Linux 环境复核。
- 最新提交与推送：第 14/15 轮代码提交 `51d9907` 已推送 `origin/main`；第 16–18 轮修复合并为恢复提交 `78865d2`，第 19 轮修复提交 `a520814`，第 20 轮修复提交 `1f211d7` 与审查补充 `13b7aa2`，第 21 轮修复提交 `65097af`，均位于分支 `kettu/review-fix-verify-liangyi`，尚未推送；第 22、23 轮为只读检查，无新提交，审计文档更新随本轮记录提交。`origin/main` 已独立前进到 `4bd81ac`，最终收口需先合并并解决临时目录 helper 与「第 16 轮」文档冲突。

## 环境限制

本机没有已安装的 WSL 发行版和可用 Docker。Windows 原生回归的路径/权限断言与 startServer SQLite 释放问题已修复；Fetch 禁止端口造成的 `bad port` 抖动已由测试夹具迁移规避；R15-01/R15-02 修复后 Windows 全量 1415/1415 通过、0 跳过，当前无环境相关失败。README 要求完整回归在 Linux Node.js 24 环境运行；最终以 Linux CI 结果为准。本机检查日志与复核产物保存在工作区的 `artifacts/audit/`（由 `.gitignore` 排除）。

## 2026-12-11 最终验证状态

本地已合并主线 `4bd81ac`，两份第 16 轮记录按来源保留；helper 统一为 `temp-dir.js`。合并后 `npm run check` 通过，默认并发与串行全量均 1633/1633，合并专项 265/265。构建输入测试因 Windows 符号链接权限受阻，安装器测试因 Python 缺少 POSIX `termios` 中止；本次没有推送。具体命令、日志和 Linux 接续要求见 `docs/FINAL-VALIDATION-2026-12-11.md`。
