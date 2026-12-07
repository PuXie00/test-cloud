## 概述

📦 开箱即用  
🎯 基于官方的 [template-react-ts](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts), 低侵入性  
🌱 结构清晰，可塑性强  
💪 支持在渲染进程中使用 Electron、Node.js API  
🔩 支持 C/C++ 模块  
🖥 很容易实现多窗口  

## 快速开始

```sh
# install dependency
npm install

# develop
npm run dev
```

## 屏幕版本

`pnpm build:single` 生成单屏安装包，`pnpm build:three` 生成三屏安装包，输出目录分别为 `release/<版本>/single-screen/` 和 `release/<版本>/three-screen/`。使用 `pnpm build` 时，生产环境 `IS_THREE_SCREEN=false` 选择三屏，`true` 或未设置选择单屏。

签发三屏升级包时，给 `pnpm update:pack` 增加 `--screen three`。三屏版的在线升级索引以 `-three-screen.json` 结尾。既有单屏设备仍可使用原索引和升级包。

`pnpm dev:single` 启动单屏开发版。`pnpm dev:three` 启动三屏开发版，默认免检测，只有一块显示器也能打开三个窗口。要联调缺屏回退，可在启动三屏命令时将环境变量 `IGNORE_THREE_SCREEN_DETECTION` 设为 `false`。`pnpm dev` 继续使用现有开发环境配置。

左大屏是主操作窗口，负责登录、打开工程、切换模式。控制页左下显示运行日志，右侧显示 3D。右大屏随模式显示节目执行、动作编排或搭建调试。控制页和动作页的下屏可查看所选物体或电机的「详情」，排练时有手控权限的用户还可切换到「手控」。搭建页下屏显示物体、轴和手控。全局头部只在左大屏显示。

免检测预览按实际屏高开窗。只有一台显示器时，两个全屏窗口共用该屏。下屏窗口与大屏同高、宽为大屏的四分之一。有独立下屏时，该窗口显示在下屏，否则贴在左大屏左边。在 Windows 上可用 `Alt+Tab` 切换重叠的窗口。

三屏安装包在启动时优先读取系统环境变量 `IGNORE_THREE_SCREEN_DETECTION`。设为 `false` 启用现场缺屏检测，设为 `true` 允许调试缺屏布局，未设置时沿用打包值。修改后重新启动整个应用。屏型由安装包确定。


