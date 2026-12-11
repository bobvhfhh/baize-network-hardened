# 最终全量验证与主线合并记录

日期：2026-12-11。工作分支：`kettu/review-fix-verify-liangyi`。合并前 HEAD：`a0b7947`；合入主线：`4bd81ac`。

## 结果

Windows 与美东 Linux 全量验证均已通过，Claude 完成合并 diff 复核。当前提交已推送到 `origin/main`。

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
| 美东 Linux `npm run check` | 退出 0 | `artifacts/final/linux/check.log` |
| 美东 Linux `npm test` | 退出 0，1633/1633，0 失败/取消/跳过 | `artifacts/final/linux/npm-test.log` |
| 美东 Linux `node --test --test-concurrency=1 test/*.test.js` | 退出 0，1633/1633，0 失败/取消/跳过 | `artifacts/final/linux/serial-test.log` |
| 美东 Linux 合并专项 8 文件 | 退出 0，265/265，0 失败/取消/跳过 | `artifacts/final/linux/targeted.log` |
| 美东 Linux `sh test/build-context.sh` | 退出 0，PASS | `artifacts/final/linux/build-context.log` |
| 美东 Linux `bash test/installer.sh` | 退出 0，185 项通过 | `artifacts/final/linux/installer.log` |
| 美东 Linux `git show --check HEAD` | 退出 0；验证目录工作区干净 | `artifacts/final/linux/git-check.log`、`summary.log` |

美东主机为 Debian Linux x86_64，验证使用 Node.js `v24.24.0`、npm `11.21.3`，提交哈希为 `d8999a731628179dcd1822b3f7253784b0548831`。

Claude 只读复核结论：合并提交为 `4bd81ac` 的合法后代；回滚按 `written.id` 归属并确认 DELETE 响应 ID，DNS 删除保留快照校验，临时目录 helper 统一且无旧引用，分层缓存更新继续使用共享 Zone 队列；未发现新的可验证问题。

## 推送记录

推送前已再次 `git fetch origin`，确认 `origin/main` 仍为 `4bd81ac681c4ceceedeb65e53c73fb0b0e922211`；未提交 `.env`、密钥或本地配置。随后执行 `git push origin HEAD:refs/heads/main`，远端从 `4bd81ac` 快进到 `d8999a7`。推送后 `git ls-remote origin refs/heads/main` 返回 `d8999a731628179dcd1822b3f7253784b0548831`。

本次不部署、不构建发布镜像；GitHub Actions 是否随后运行由仓库现有 workflow 处理。

提交内容限定为历轮审查修改、主线冲突整合、相关测试与文档。日志保存在忽略目录 `artifacts/final/`；密钥、`.env` 和本地配置不进入本次提交。
