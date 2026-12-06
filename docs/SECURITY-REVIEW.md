# 0.1.1-hardened.10 安全复核与验证

复核日期：2026-12-06。起点为本仓库 `main` 的 `5649d7ad4effced480b8a4278f512693fef0cdf2`；本轮产品提交为 `8a39167e4e8382f1ca0f05c05b79a71c968f2a6c`。上游为 `baize-projects/network` 的 `main`，基线提交 `9ec46c492c9a6053019ad5529fa63b96d628b97d`，详见[复刻来源](./UPSTREAM.md)。上一轮源码、镜像与供应链验证原样保存在 [HARDENED9](./SECURITY-REVIEW-HARDENED9.md)。

## 三轮复核

1. **复现与契约检查**：检查安装中断恢复、部署归属、配置更新和 D1 SQL 校验。临时 SQLite 实际复现旧只读门禁放行 DELETE、UPDATE、INSERT 和堆叠 DELETE，保留修复前记录。
2. **独立交叉检查**：安装器复核补出重复停止返回失败、重新枚举后停止未经验证容器、无归属旧卷缺少实际挂载证明等问题；修复后逐项验证。SQL 校验改用识别引号与真实注释的扫描器，并验证默认只读与显式写入模式。
3. **冻结代码并验收**：保存 203 个源码、测试和部署输入的摘要；禁网、只读源码、非 root 环境运行全量 Node 测试；再执行安装 fixture、构建上下文、语法、Compose 与实际安装检查。

## 修复与行为

| 问题与触发条件 | 当前行为 | 主要回归 |
| --- | --- | --- |
| 两个 checkout 安装固定 Compose 项目，或续装目录面对外来容器、卷、网络 | 物理项目路径的 SHA256 写入所有权卷；声明后重新核验资源，其他目录在构建及启动前拒绝；同名但缺少 Compose 标签的卷、网络也核验 | `test/installer.sh`、`scripts/deployment-common.sh` |
| 同目录旧安装缺少 owner 标签 | 先核对 Compose 容器工作目录，再逐项核对卷的实际 Mounts 和网络的完整 NetworkID；缺少关联证明的孤立旧资源拒绝，已有命名数据卷保持 | 同上 |
| 安装配置或镜像配置缺失、损坏后无法查看故障或停止 | `status`、`logs`、`stop` 直接按已验证的 Docker 项目资源工作；核对所有容器后操作同一组 ID；重复停止成功 | 同上 |
| 固定镜像被清理、首次构建中断 | 安装器从已核实提交重建丢失镜像；构建失败保留旧 pin 和原目录归属；管理命令提供具体重建提示 | 同上 |
| 修改 Caddyfile 后普通启动沿用旧容器配置 | `bash scripts/panel.sh apply` 以 `--no-deps --force-recreate` 更新代理，验证 CA/域名 TLS 与实际状态接口 | `test/installer.sh`、`scripts/panel.sh` |
| 已开启 D1 控制台时，字符串内的注释符号隐藏后续写操作 | 按单引号、双引号、反引号、方括号标识符和真实注释扫描；默认拒绝写操作；仅允许一条语句，拒绝 NUL 和未闭合输入 | `test/sql-safety.test.js`、`test/developer-resources.test.js` |

D1 控制台默认关闭。启用 `ENABLE_D1_SQL_CONSOLE=true` 后仍保持只读；写入须再显式启用 `ENABLE_D1_SQL_MUTATIONS=true`。HTTP 回归核对隐藏写操作及堆叠语句在请求 Cloudflare 之前被拒绝，字符串内的普通注释符号、分号及写关键词仍可查询。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 全量 Node.js 回归 | **544/544 通过，0 失败**；固定摘要 Node 24.23.0 容器，网络禁用、源码只读、非 root |
| D1 专项 | **59/59 通过**，计入全量；合法查询在内存 SQLite 执行，合成写操作验证显式开启时确实修改数据、默认模式阻止执行 |
| 安装器回归 | **123/123 场景通过**；含 PTY 交互、共享 daemon 并发、旧部署采纳、外来资源拒绝、坏配置管理、缺镜像恢复、代理 HTTPS 成功与失败路径 |
| 实际安装 | **45/45 检查通过**；全新 checkout 的本地 HTTPS、跨目录拒绝、坏配置恢复、代理更新、重复运行及数据/密钥卷保留，临时资源已清理 |
| 本地镜像 | `sha256:eacb5b41a05c3dedce18f4f79824b1536181fadc3203b422ba147c02b7b08613`；145 个应用文件及 Git blob 与产品提交匹配，9 层 DiffID 重算通过、前 4 层匹配固定 Node 基础镜像；应用 root 所有，运行用户 node |
| 构建与配置 | 提交归档 fixture、7 个 shell 文件语法、Python fixture 语法、JavaScript 逐文件语法、actionlint、本地/公网 Compose 配置、补丁空白检查通过 |

真实安装使用 Linux/amd64、Compose v5.8.1 和上述产品提交，镜像 revision 精确匹配。HTTPS 就绪探测最长 30 秒，全程校验原 CA 并要求状态接口实际返回 200。前两次验收分别遇到完整 inspect 中健康检查时间变化、启动后立即请求的瞬时 TLS EOF；保留原失败记录后，仅调整验收脚本为稳定字段比较和有界就绪等待，同一产品提交完成全部检查。两次失败及最终成功的临时容器、卷、网络和所有权卷均已清理。

复现：`npm run check`、`npm test`、`bash test/installer.sh`、`sh test/build-context.sh`；实际安装入口与管理命令见 [README](../README.md#一条命令安装) 和 [部署文档](../DEPLOYMENT.md)。Cloudflare 操作使用本地模拟 API；实际安装验收使用临时本地 HTTPS 部署。
