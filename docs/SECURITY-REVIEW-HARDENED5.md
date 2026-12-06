# 安全复核与验证记录

日期：2026-12-06。版本：`0.1.1-hardened.5`。

上游基线为 [`baize-projects/network` 的 `main@9ec46c492c9a6053019ad5529fa63b96d628b97d`](https://github.com/baize-projects/network/commit/9ec46c492c9a6053019ad5529fa63b96d628b97d)。本轮从已发布的加固版提交 `aa0d34a4c61781a4e76bf986364e2a03b29dfd87` 继续复核，变更发布到本仓库 `main`。

## 三轮复核

1. **定位与复现**：分别检查身份认证、Cloudflare 写入、密钥恢复与部署流程。为确认的问题建立本地模拟 API、临时 SQLite 或 HTTP 回归用例，核对修复前的错误行为。
2. **修复与交叉检查**：对每项问题做局部修复，再由另一位审阅者检查数据保留、错误处理及权限边界。Worker 上传设置的异常结构是在这一轮发现并补充校验的。
3. **集成验证**：运行完整测试集、逐文件语法检查、Actions 与 Compose 配置检查，并在独立 Compose 项目中通过 HTTPS 验证初始化、认证、重启和访问限制。

## 本轮修复

| 问题 | 变更后的行为 | 主要回归文件 |
| --- | --- | --- |
| 所选 Cloudflare 账号被删除后，会话管理也返回 404 | 可退出、重新认证或明确选择有效账号；业务请求继续拒绝失效选择 | `session-recovery.test.js` |
| Worker Secret 名称被转成大写，可能操作另一个 Secret | 新增、编辑、删除均保留精确大小写；变量文本保留空白 | `worker-secret-identity.test.js` |
| 只保存代码时没有保留原绑定、兼容日期与 flags | 读取原设置，以 `keep_bindings` 保留全部既有绑定类型；继承兼容设置 | `worker-upload-settings.test.js` |
| 上传前把异常设置响应归一化为空配置 | 对原始结果与显式字段类型做校验，异常返回 502 并停止上传；仅查询 404 允许走新建流程 | `worker-upload-settings.test.js` |
| 旧数据库缺少密钥时生成替代密钥，错误密钥可能到登录时才失败 | 在迁移和监听前校验全部已有密文；拒绝生成替代密钥；恢复原密钥后可重新启动 | `encryption-key-recovery.test.js` |
| 已存在的初始化口令文件保留 0644 权限 | 写入新口令前将文件描述符权限设为 0600 | `env-auth.test.js` |
| 初始化账号数组含 `null` 等条目时抛出 500 | 整批输入先检查，返回 400，不插入部分账号 | `env-auth.test.js` |
| MX 简写优先级 0、1 被识别为布尔值 | 保留原优先级；所有记录先通过本地校验，再开始批量写入 | `dns-write-validation.test.js` |
| 页面规则开关重建原规则；相同表达式可能接管用户防火墙规则 | 页面规则仅修改状态；防火墙只管理带面板描述标识的规则 | `automation-rule-preservation.test.js` |
| 加速域名查询错误被吞掉，或主机名删除失败前 DNS 已被删除 | 非 404 查询错误中止操作；主机名删除成功后才删除匹配的面板 DNS | `speed-delete-safety.test.js` |
| KV 只显示首批键，丢弃后续游标 | 支持加载后页及空页后的键，保留精确键名；错误可重试，重复游标停止，切换资源后的旧响应不再写入当前详情 | `kv-pagination.test.js` |

Cloudflare 写入行为通过本地模拟 API 验证，测试中使用合成账号与凭据。完整测试、镜像和部署记录见下方结果。

## 来源与构建核对

`package.json` 没有第三方运行依赖或安装脚本。应用与浏览器源码中未发现 `eval`、`new Function` 或创建系统进程的调用。源码中的 HTTP(S) 地址用于 Cloudflare、配置的本地来源、示例与问题反馈；本版反馈入口指向本仓库。

基础镜像继续固定 index 摘要 `sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54`。对 Docker 官方 Registry 的 index、linux/amd64 manifest、config 逐层计算摘要，并与本机 config、RootFS diff IDs 和实际运行版本对照一致；实际内容为 Node.js `24.23.0`、Alpine `3.25.0`。Dockerfile 的可读版本标签已同步，固定摘要保持不变。

Worker 配置保留及字段类型依据：

- [Cloudflare Worker 脚本上传 API](https://developers.cloudflare.com/api/python/resources/workers/subresources/scripts/methods/update/)
- [Cloudflare 官方 SDK 的 settings 响应定义](https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/workers/scripts/script-and-version-settings.ts)
- [Wrangler 构建上传表单的实现](https://github.com/cloudflare/workers-sdk/blob/main/packages/deploy-helpers/src/deploy/helpers/create-worker-upload-form.ts)

## 重现方法

在 Node.js 24 环境运行：

```bash
npm run check
npm test
```

部署验证使用 Linux/amd64、Docker Compose v5.8.1、随机项目名与回环端口、合成管理员和 API Token、本地 CA 证书校验。验证结束后按项目标签删除并核对临时容器、卷和网络。日常部署、数据备份及回退步骤见 [DEPLOYMENT.md](../DEPLOYMENT.md)。

## 验证结果

2026-12-06 的最终候选版本完成以下验证：

| 验证 | 结果 |
| --- | --- |
| 全量 Node.js 回归 | 169 项通过，0 失败，含子测试；Node.js 24.23.0，容器禁网、源码只读、非 root |
| JavaScript 与配置 | 逐文件语法检查、actionlint、本地及公网两套 Compose 原生解析、补丁空白检查通过 |
| 实际 HTTPS Compose | 13 项全部通过；包版本核对为 `0.1.1-hardened.5`；未允许来源及伪造转发头返回 403，允许来源返回 200 |
| 浏览器资源键 | Chromium 140.0.7339.16 下，36 种键、108 次真实点击保持原键；混合 CR/NUL/LF 键通过 FormData JSON 往返 |
| 清理 | 本次随机 Compose 项目的容器、卷和网络均已删除，并按项目标签复核 |

本地测试镜像 ID 为 `sha256:e18385b7195330ff7b323db47712c93efd0db8c3cb10fc363686c657e69ea3c7`。该镜像构建自提交前的本轮源码，其 revision 标签为 `aa0d34a4c61781a4e76bf986364e2a03b29dfd87-modified`。
