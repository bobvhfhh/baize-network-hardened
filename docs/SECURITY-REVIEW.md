# 两仪 .14 品牌、改名与兼容复核

复核日期：2026-12-07。起点为本仓库 `main` 的 `3021e08706f74371d81bf9d4f44433aa33ac0f51`（`.13`）；本轮产品提交为 `8060db9eec70094eb4ec84be938c2a35dde739c1`，版本为 **`0.1.1-hardened.14`**。上游仍为 `baize-projects/network` 的 `main`，基线提交 `9ec46c492c9a6053019ad5529fa63b96d628b97d`。来源与许可见 [UPSTREAM.md](./UPSTREAM.md)。

## 品牌与仓库

自有仓库从 `bobvhfhh/baize-network-hardened` 改名为 [bobvhfhh/liangyi-network](https://github.com/bobvhfhh/liangyi-network)，仓库 ID、`main` 分支和源码历史保持。`liangyi` 为“两仪”的拼音，`network` 表示网络管理。

- 侧栏、初始化、登录、浏览器标题与 favicon 使用“两仪”和本地太极 SVG，新绑定的 TOTP 显示名同步更新。
- README、部署文档、需求反馈与包元数据指向新仓库。四张 README 图片由当前界面使用模拟数据重新生成，尺寸均为 1280×720。
- 图标仅含几何形状，无脚本、事件、CSS 或外部引用。参考来源和 CC0 授权见 [ASSETS.md](./ASSETS.md)。

## 本轮补齐的问题

### SVG 构建遗漏

原 `.dockerignore`、提交归档与未跟踪运行文件检测只接收 PNG，直接替换成 SVG 会使正式构建失败或遗漏图标。三个入口现明确接受唯一的 `public/assets/liangyi-icon.svg`，保留原有文件模式与归档约束。

构建 fixture 验证真实归档与捕获 Docker context 中 SVG 的字节一致、未知 SVG 被拒绝，以及被 Git 忽略的未跟踪图标阻止构建且保留先前镜像 pin。两次独立反向检查证明，删除任一新增保护会使测试失败。

### 改名后的升级指向

更换远端 URL 不会自动改变分支跟踪目标。部署文档现明确用 `git pull --ff-only origin main` 更新复刻版，并为 `publication` 远端给出对应命令，避免从保留的上游远端拉取。

已有安装继续在原物理目录升级。Docker 项目、安装所有权标签和标记卷、应用数据卷、数据库、加密密钥、Cookie 名与浏览器模板存储键保持原值。新建安装使用新目录名，已有安装保留旧目录名。

配置 Docker Hub 发布凭据后，工作流的默认镜像名跟随 GitHub 仓库名。需要保留原镜像地址的维护者可显式配置 `DOCKERHUB_REPOSITORY`。

## 第一轮：源码与资产

- **214 个**运行、测试、部署与 CI 输入冻结后与产品提交逐字节匹配。
- SVG 仅 **470 字节、8 个 XML 元素**，正确返回 `image/svg+xml`，沿用 `no-store` 和 `nosniff`。
- 页面渲染与 favicon 指向同一图标；图片从面板自身加载。运行代码不再引用旧蜘蛛图标。
- `.13` 安全记录逐字节保存为 [SECURITY-REVIEW-HARDENED13.md](./SECURITY-REVIEW-HARDENED13.md)。

## 第二轮：回归与跨版本兼容

| 检查 | 结果 |
| --- | --- |
| Node.js 全量回归 | **700/700**，555 个顶层测试，0 失败、0 跳过 |
| 新增品牌与认证测试 | **8/8**；其中认证专项新增 6 项 |
| 认证联合专项 | **29/29** |
| 真实旧版本数据升级 | **11/11** |
| 最终安装器回归 | **185/185**，13 个安装输入前后摘要一致 |
| 构建允许列表 fixture | 通过；两次独立反向检查 **2/2** |
| 文档与安装兼容检查 | **18/18** |
| JavaScript 语法、工作流 actionlint | 通过 |

Node.js 使用固定摘要的 Node 24.23.0 容器，禁网、源码与根文件系统只读、非 root。跨版本检查由原 `.13` Git 源码创建管理员和 Cloudflare 账号，再由本版读取同一数据库与密钥，经真实本地 HTTP 验证旧密码、身份验证器代码与 API Token 可用，验证码重放仍被拒绝。issuer 只影响 TOTP URI 的显示信息，原密文与密钥保持。

## 第三轮：浏览器、镜像与 HTTPS

| 检查 | 结果 |
| --- | --- |
| 真实 Chromium 交互 | **6/6 场景、22 条检查**；初始化、登录与主页面分别覆盖桌面和手机 |
| README 当前页面截图 | **4/4**，逐张检查 JPEG 为 1280×720 |
| 图标 | 自然尺寸 64×64、实际显示 32×32，HTTP 200 且 SVG 解码成功 |
| 浏览器状态 | 错误、实际 API 网络请求、旧图标请求与横向溢出均为 **0** |
| 前端来源 | 56 个 JS、1 个 SVG、4 张 JPEG 摘要匹配；两组检查的全部 90 个 public 文件摘要一致 |
| 隔离 HTTPS Compose | **17/17**，精确版本与产品镜像匹配 |
| 镜像文件与层 | **146 个文件、9 层**全部匹配；前 4 层匹配固定 Node 基础镜像 |
| 临时资源清理 | 退出码 **0**，独立查询容器、卷、网络均为空 |

浏览器使用实际 HTML、CSS、前端入口、事件与 actions，API 由本地合成数据响应；登录、退出及 DNS 备注编辑流程正常，TTL 900 保持。四张截图展示模拟账号、显式优选目标和自有 SaaS 回退源。

HTTPS 验收使用受信任的本次本地 CA，覆盖页面和图标、初始化、新 TOTP 显示名、Secure/HttpOnly Cookie、CSRF、验证码重放、凭据加密、重启持久化、容器权限、回环端口、白名单拒绝和允许。首次切换代理时 Python 探测在 TLS 内部警报处提前退出；保存该次记录后，在验收器原有 30 秒边界内增加该单一握手错误的重试，保留 CA 校验和 HTTP 状态断言。同一产品镜像复测 17 项通过。

本轮精确本地镜像：

```text
sha256:74fadbd7bd6719355215ca73dba433e3d626aa91d6e846c80dabd5ca373f1516
```

镜像的 146 个应用文件逐个匹配产品 Git blob 与 SHA-256，所有者为 `root:root`、模式 0644；应用以 `node` 运行。新 SVG 精确匹配源码，旧 PNG 已移除，审计未发现额外、重复、whiteout 或异常类型成员。

安装器的 Engine 28+ 新装路径通过离线 fixture 验证；本轮真实 HTTPS 验收直接启动隔离应用 Compose。Cloudflare 交互使用本地模拟 API。安装、保留原目录升级和回退方法见 [DEPLOYMENT.md](../DEPLOYMENT.md)。
