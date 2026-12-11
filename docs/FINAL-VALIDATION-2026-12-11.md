# 最终全量验证与主线合并记录

日期：2026-12-11。工作分支：`kettu/review-fix-verify-liangyi`。合并前 HEAD：`a0b7947`；合入主线：`4bd81ac`。

## 结果

JavaScript 语法检查、默认并发全量、串行全量与合并专项全部通过。构建输入检查和安装器检查因本机 Windows 环境受阻，未达到全部验证通过的推送条件。本次只保存本地合并提交，没有推送 main。

## 合并处理

- 保留主线 `032f364` 的分层缓存共享队列、DNS/证书/防火墙/页面规则删除确认，以及加速域名删除前 DNS 快照校验。
- 自定义主机名回滚保留审查分支的 `written.id` 归属与当前配置比较，再在实际 DELETE 路径确认响应 ID；不恢复主线较早的按名称查找后直接删除逻辑。
- 主线回滚删除测试补充已确认写入信息，并让夹具支持按资源 ID 回读，适配经审查的回滚契约。错误 ID、匹配 ID、缺省 ID 与空响应均有回归覆盖。
- 清理 helper 统一为 `test/helpers/temp-dir.js`，保留异步/同步 API 与 10 次、100 ms 重试；主线重复 helper 已移入 Windows 回收站。测试中的所有 import 均指向保留的 helper。
- 两份第 16 轮审计记录分别标记为审查分支记录、主线并行记录，保留其证据与历史结果；C1–C18 清单合入主线覆盖信息。

## 实际命令与结果

运行环境：Windows，Node.js `v24.21.0`，npm `11.19.0`，Git Bash。PowerShell 使用 `npm.cmd` 调用 npm。

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `git fetch origin` | 退出 0，主线仍为 `4bd81ac` | Git 输出 |
| `git merge --no-commit --no-ff origin/main` | 产生合并冲突；已按上述方式解决 | Git 输出与本次合并 diff |
| `npm.cmd run check` | 退出 0 | `artifacts/final/check.log` |
| `node --test test/automation-tiered-concurrency.test.js test/resource-delete-confirmation.test.js test/speed-delete-safety.test.js test/speed-delete-dns-consistency.test.js test/dns-delete-confirmation.test.js test/speed-hostname-rollback-concurrency.test.js test/speed-deploy-write-recovery.test.js test/temp-dir.test.js` | 退出 0，265/265，0 失败/取消/跳过 | `artifacts/final/targeted.log` |
| `npm.cmd test` | 退出 0，1633/1633，0 失败/取消/跳过 | `artifacts/final/npm-test.log` |
| `node --test --test-concurrency=1 test/*.test.js` | 退出 0，1633/1633，0 失败/取消/跳过 | `artifacts/final/serial-test.log` |
| Git Bash：`sh test/build-context.sh` | 退出 1，`Unexpected build success: committed symlink` | `artifacts/final/build-context.log` |
| 设置进程环境 `MSYS=winsymlinks:nativestrict` 后，Git Bash：`sh test/build-context.sh` | 退出 1，`ln: failed to create symbolic link ... Operation not permitted` | `artifacts/final/build-context-native-symlinks.log` |
| Git Bash：`bash test/installer.sh` | 退出 1，Python 导入 `pty` 时缺少 `termios` | `artifacts/final/installer.log` |
| `git diff --check` | 退出 0 | Git 输出 |
| `wsl --list --quiet` | 未列出已安装发行版 | 环境检查输出 |
| Kettu `list_targets` | 只有当前 Windows 主机，没有配对 Linux 主机 | 工具结果 |

## 环境阻塞与接续要求

Git Bash 默认 `ln -s` 使用复制行为，构建输入测试因而不能创建需要 Git 识别的符号链接；切换原生符号链接后，本机权限明确拒绝创建。安装器测试依赖 POSIX PTY，Windows Python 没有 `termios`。本机没有可用 WSL 发行版或 Docker，也没有配对 Linux 主机，无法完成这两项及 Linux Node.js 24 全量验证。

在可用 Linux Node.js 24 环境对本地合并提交运行 `npm run check`、`npm test`、串行全量、上述专项、`sh test/build-context.sh` 和 `bash test/installer.sh`。全部通过并复核合并 diff 后，再次 fetch；若 main 前进则合并并重跑验证，最后正常推送 `HEAD:main`。本次未发起 GitHub CI 或镜像发布。

提交内容限定为历轮审查修改、主线冲突整合、相关测试与文档。日志保存在忽略目录 `artifacts/final/`；密钥、`.env` 和本地配置不进入本次提交。
