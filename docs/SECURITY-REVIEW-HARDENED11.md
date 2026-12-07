# 0.1.1-hardened.11 安全复核与验证

复核日期：2026-12-07。起点为本仓库 `main` 的 `9259db46082424b03873250a120135f9404706c2`；本轮产品提交为 `dc076e0b2d5f51e3962934df42673dac38ac75a7`。上游为 `baize-projects/network` 的 `main`，基线提交 `9ec46c492c9a6053019ad5529fa63b96d628b97d`，详见[复刻来源](./UPSTREAM.md)。上一轮记录原样保存在 [HARDENED10](./SECURITY-REVIEW-HARDENED10.md)。

## 三轮复核

1. **复现旧行为**：在已发布 `.10` 代码上，用本地模拟 API 复现 KV/R2/Tunnel 写入错误的正文回显、R2 错误响应被当成成功、同名 Worker 创建覆盖等问题。使用真实本地 TLS 服务，确认原 curl 参数在首次握手关闭时以 35/000 退出，立即再次请求则通过 CA 校验并返回 200。
2. **修复并独立交叉检查**：分别修订敏感写入与成功确认、Worker 创建和编辑语义、本地 HTTPS 就绪探测，再由其他审阅者交叉核对。新写入测试在旧代码上得到 25 项失败、8 项通过；另选 3 项 Worker 关键回归均复现旧缺陷。
3. **冻结提交并验收**：固定 205 个源码、测试与部署输入；以固定摘要 Node 24.23.0 容器在禁网、源码与根文件系统只读、非 root 环境运行全部测试，完成安装回归、真实 Docker 安装、TLS、构建与配置检查。

## 修复与行为

| 问题与触发条件 | 当前行为 | 主要回归 |
| --- | --- | --- |
| KV 值、R2 内容或 Tunnel 配置写入失败，上游错误正文回显提交内容 | 启用敏感错误模式；非成功原始响应先取消流，保留 HTTP 错误状态并返回固定文案；HTTP 响应与操作历史不保留回显正文 | `test/resource-write-confirmation.test.js` |
| R2 HTTP 200 携带 `success:false`、HTML 或损坏响应，原逻辑仍显示完成 | KV/R2 读取完整 JSON 确认；要求 `success === true`；R2 要求对象类型 result 及合法可选 ETag，从 `result.etag` 返回元数据 | 同上及 `test/developer-resources.test.js` |
| 创建 Worker 使用更新接口，可能覆盖同名脚本；编辑无代码时部署默认模板；编辑已删除脚本时重新创建 | 创建专用入口拒绝同名并返回 409；编辑缺少、null、空白代码返回 400，不存在返回 404；以上均不上传脚本 | `test/worker-create-safety.test.js` |
| 本地 CA 已生成，但代理首次 TLS 握手仍短暂失败 | 本地安装与 `panel.sh apply` 共用 30 秒总预算、最多 30 次、单次最多 5 秒的 CA 校验探测；短暂传输失败可恢复；错 CA 立即拒绝，HTTP 500/302 交给严格状态检查拒绝 | `test/installer.sh`、真实 TLS 探针 |

Worker 的存在性检查与写入在本面板单进程的同账号、同 Worker 队列内执行；并发创建、创建与编辑或删除共用此队列，失败后释放。Cloudflare 上传接口尚未应用已核实的跨客户端原子创建前置条件，与其他工具同时操作同名脚本时需协调写入。[官方上传 API](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/) 与 [TypeScript SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/workers/scripts/scripts.ts) 为契约核对来源。

R2 上传确认按[官方上传接口](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/objects/methods/upload/)及[官方 SDK](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/r2/buckets/objects.ts)核对。响应体超时仍返回 504、中断返回 502，取消与中止检查保留。公网 ACME 证书申请保留原有等待循环。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 全量 Node.js 回归 | **593/593 通过，0 失败、0 跳过**；固定摘要 Node 24.23.0，禁网、只读源码及根文件系统、运行用户 node |
| 新增资源写入回归 | **33 项通过**，计入全量；含三类资源各四种错误的真实 HTTP/历史检查、R2 格式、超时、中断与流取消 |
| 新增 Worker 回归 | **16 项通过**，计入全量；含创建冲突、缺失资源与代码、模式字段伪造、并发队列、失败释放与前端草稿保留 |
| 安装器回归 | **133/133 场景通过**；新增本地安装与 apply 的握手恢复、持续失败、错 CA、500 和 302 |
| 真实 Docker 安装 | **45/45 通过**。从干净的产品提交检出，校验本地 CA 和 HTTPS，确认跨目录安装被拒且原资源保持不变、配置损坏后可恢复、apply 仅重建代理、重跑保留数据与密钥卷。结束后复查临时容器、卷、网络和安装归属卷均已清理 |
| 真实 TLS 与独立交叉 | **5/5 + 5/5 通过**；首次握手失败后恢复，持续失败约 30 秒内退出，错 CA 单次拒绝，HTTP 500/302 单次保留；独立模拟确认剩余预算收紧单次超时 |
| 本地镜像 | `sha256:402b05642b02539ced5d706327a4208244ba3b34fda1b76142cfecc080b01067`；145 个应用文件 SHA256、Git blob、root:root 0644 全部匹配产品提交；9 层 DiffID 重算通过，前 4 层匹配固定 Node 基础镜像；额外、重复文件及 whiteout 为 0，运行用户 node |
| 构建与配置 | 提交归档 fixture、JavaScript 逐文件语法、8 个 shell 文件语法、Python AST、actionlint、本地/公网 Compose 配置、补丁空白检查通过 |

首次 Docker 验收停在容器快照比较。首轮仅保存摘要，具体差异字段无法追溯。另行检查发现 Docker 返回的挂载数组顺序会变化。验收脚本按挂载目标和来源排序后，使用同一产品提交重跑，45 项全部通过。脚本保留挂载字段、镜像、配置、容器标识与启动和重启状态的比较。

在项目根目录运行 `npm run check`、`npm test`、`bash test/installer.sh`、`sh test/build-context.sh` 可复查自动化测试。Cloudflare 写操作使用本地模拟 API。安装与恢复步骤见 [README](../README.md#一条命令安装) 和[部署文档](../DEPLOYMENT.md)。
