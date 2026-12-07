# 图片与图标说明

## 两仪标识

- 文件：[`public/assets/liangyi-icon.svg`](../public/assets/liangyi-icon.svg)。
- 几何参考：[Wikimedia Commons — Taijitu (CW).svg](https://commons.wikimedia.org/wiki/File:Taijitu_(CW).svg)，作者 **Who R you?**，原作日期 2011-10-29。
- 参考图授权：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)。本仓库的几何重绘也以 CC0 1.0 提供。
- 处理：用圆与半圆重绘为 64×64 的方形 SVG，使用深色与白色实心填充，适配侧栏、登录页和浏览器 favicon。

文件仅包含 SVG 几何形状，没有脚本、事件处理器、字体、嵌入图片或外部引用。运行时从面板自身加载，构建不访问 Wikimedia。

## 界面截图

`docs/screenshots/` 下的四张 JPG 由本仓库的两仪界面生成，使用本地模拟账号、域名与记录，分别展示域名列表、DNS 记录、一键加速和 Worker 优选。

## 上游来源

原始面板与功能实现来自 `baize-projects/network` 的 `main` 分支。源码许可、作者署名与基线说明见 [UPSTREAM.md](./UPSTREAM.md)；本次品牌替换保留原项目的 MIT 许可正文。
