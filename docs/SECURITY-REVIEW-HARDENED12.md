# 0.1.1-hardened.12 安全复核与验证

复核日期：2026-12-07。起点为本仓库 `main` 的 `48e46c2acb11fafbcf68d944422ff28186720cfe`；本轮产品提交为 `84821734f2b88f554b06e02267f91d49762f0381`。上游是 `baize-projects/network` 的 `main`，基线提交仍为 `9ec46c492c9a6053019ad5529fa63b96d628b97d`，详见[复刻来源](./UPSTREAM.md)。上一轮记录原样保存在 [HARDENED11](./SECURITY-REVIEW-HARDENED11.md)。

## 三轮复核

1. **复现旧行为**：在已发布 `.11` 源码上，用实际服务模块和真实 Chromium 复现失败读取后的空配置替换、多行 Secret 换行丢失、Worker 上传格式误判；再对照 Cloudflare 官方 SDK 核对 Cron 请求正文。
2. **修复与独立交叉检查**：后端、前端与安装边界分别审查，修复由其他审阅者交叉验证。新增 76 项回归在旧代码上有 67 项失败、9 项通过；成功读取的空数组、完整配置和既有账号/资源身份与写锁继续覆盖。
3. **冻结源码并验收**：记录 210 个源码、测试与部署输入的 SHA256，在固定摘要 Node 24.23.0 容器中完成全量测试；真实 Chromium 检查表单、失败零写入与源码摘要，并从产品提交归档构建镜像验证部署。

## 修复与行为

| 问题与触发条件 | 当前行为 | 主要回归 |
| --- | --- | --- |
| Tunnel 配置读取失败或本地管理时，界面生成空 ingress 并允许全量替换 | 明确保留 `configSrc`；本地管理不请求远程配置。读取失败或畸形结果保持不可编辑；视图与动作双重检查两个配置源字段，失败时不派发 PUT；Token 读取独立可用 | `test/tunnel-configuration-safety.test.js`、`test/frontend-configuration-safety.test.js` |
| Tunnel 更新请求缺少配置，默认补成空 ingress | 写入前要求显式配置对象及 ingress 数组，或显式兼容格式 ingress 数组；无效请求在凭据解析与上游请求前返回 400；已读取的 originRequest、warp_routing 和其他配置字段原样保留 | 同上 |
| Worker Cron 读取失败或返回损坏数据时，被当成空计划并允许覆盖 | 详情使用 `schedules:null` 表示读取失败，显示提示并禁用输入与保存；动作再次拒绝。成功读取的 `[]` 仍可显式提交清空 | `test/worker-schedules-contract.test.js`、`test/frontend-configuration-safety.test.js` |
| Cron 上游 PUT 使用对象包装，与官方数组正文不一致；写入确认异常时回退输入 | 按 `[{cron:...}]` 发送；读取与更新确认要求合法数组及条目，畸形响应返回 502；缺失或无效输入返回 400，不派发写入 | `test/worker-schedules-contract.test.js` |
| 注释或字符串出现 export default 时误判 module；合法导出形式未被识别 | 用 `vm.Script` 仅编译源码：classic 可解析时使用 body_part，否则交给 module 上传；module 文件使用 application/javascript+module。格式检测不执行上传代码，配置、绑定和资产继承继续保留 | `test/worker-script-format.test.js` |
| 单行 Secret 控件移除多行内容的换行 | 默认密码框遮罩，增加显式 JSON 字符串模式，以 `\n`、`\r` 等转义输入原值；严格检查字符串与 Unicode，重绘前采集字段，错误不回显值 | `test/frontend-configuration-safety.test.js` |

Tunnel 配置更新是完整替换，因此成功读取的配置作为整体保留；成功读取的显式空数组仍可提交，上游继续校验具体 ingress 规则。官方契约见 [Tunnel SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/zero-trust/tunnels/cloudflared/configurations.ts) 与 [Cron SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/workers/scripts/schedules.ts)。Worker multipart MIME 见[官方上传接口](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/)；纯编译行为见 [Node vm.Script](https://nodejs.org/docs/latest-v24.x/api/vm.html#class-vmscript)。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 全量 Node.js 回归 | **669/669 通过，0 失败、0 跳过**，524 个顶层测试；固定摘要 Node 24.23.0，禁网、源码与根文件系统只读、运行用户 node |
| 新增回归 | **76 项通过**，计入全量；Worker 后端 23、前端 26、Tunnel 后端 27 项；旧版分别有 19、23、25 项失败 |
| 原生 Chromium | **16/16 场景通过，16 次原生表单提交**；API 网络请求 0、浏览器错误 0；56 个前端 JS 的 SHA256 在运行前后及冻结清单中一致，服务和临时 profile 已清理 |
| 独立交叉验证 | Tunnel 矩阵 **53/53**、相关专项 **126/126**；前端专项 **113/113**；Worker 格式矩阵 **15/15**，含上传代码未执行检查 |
| 构建输入 | Git 提交归档、文件允许列表、源码字节、本地漂移和镜像 pin 失败保护 fixture 通过 |
| 隔离 HTTPS 部署 | **15/15 通过**；本地 CA 校验、初始化与 Secure Cookie、CSRF、TOTP 防重放、加密与重启持久化、回环入口、公网白名单拒绝/允许、新前端模块可用和精确产品镜像检查通过；清理退出码 0，并独立确认临时容器、卷和网络均为空 |
| 镜像源码审计 | `sha256:cd3275adc15433e2cc0bebb632a2de8e296e4f7cea61418b4e067df18ad9b111`；146 个应用文件的 Git blob 与 SHA256 一致，均为 root:root 0644；9 层 DiffID 重算通过，前 4 层匹配固定基础镜像；额外/重复文件、whiteout 与未知成员为 0，运行用户 node |

本轮安装脚本独立检查的 8 项配置边界全部通过。一条安装命令、续装、入口切换与回退说明与实现一致；上一轮 **133 项安装器回归及 45 项真实安装验收**保留在 [.11 记录](./SECURITY-REVIEW-HARDENED11.md)。

在项目根目录运行 `npm run check`、`npm test`、`sh test/build-context.sh`、`bash test/installer.sh` 可复查自动化测试。Cloudflare 写操作使用本地模拟 API；HTTPS 部署验收使用临时容器和合成账号。安装命令见 [README](../README.md#一条命令安装)，升级、备份与回退见[部署文档](../DEPLOYMENT.md)。
