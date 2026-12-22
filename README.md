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

## 发行与升级

| 发行版本 | target | 构建命令 | 在线索引（以 x64 为例） |
|---|---|---|---|
| 电脑版，单屏，无实体按键 | `win-pc` | `pnpm build:win` | `latest-win32-x64.json` |
| 单屏控台版，有实体按键 | `linux-single` | `pnpm build:linux:single` | `latest-linux-x64.json` |
| 三屏控台版，有实体按键 | `linux-three` | `pnpm build:linux:three` | `latest-linux-x64-three-screen.json` |

1. 修改 `package.json` 的 `version`。在 Windows x64 编译电脑版，在目标架构的 Linux 编译机上编译控台版。可以用 `pnpm build:linux:all` 依次构建两个控台版。同一工作目录中请串行构建，各版本共用 Vite 中间目录。
2. 将平台运行资源按下面的布局放置。从 Windows 拷入 WSL 的 `YXZ` 和 `Runtime/YzRuntime` 即使没有执行权限也可打包。脚本在控台产物内将两个程序设为 `0755`，并在归档解压后复查。没有对应平台子目录时，沿用项目根目录下的同名资源。只要子目录存在就使用其中整套资源。打包脚本会检查平台、架构、文件过滤结果和安装包完整性。

   ```text
   build-resources/
     windows-x64/  Runtime/YzRuntime.exe 及依赖、YXZ.exe
     linux-x64/    Runtime/YzRuntime 及依赖、YXZ
     linux-arm64/  Runtime/YzRuntime 及依赖、YXZ
   ```

3. 按上表构建。正式产物和对应的 `build-info.json` 位于 `release/<版本>/<target>/`。例如 `pnpm build:staging --target linux-single` 生成测试版，存放在 `release/staging/<版本>/<target>/`，不能签发为正式升级包。

### 首次部署

下表列出 v1.2.0 在 x64 设备上的交付文件。

| 发行目录 | 首次部署 | 交给签发机的文件（另附同目录的 `build-info.json`） |
|---|---|---|
| `release/1.2.0/win-pc/` | 运行 NSIS 安装程序 | `yzapp-win-pc_1.2.0_x64.exe` |
| `release/1.2.0/linux-single/` | 拷贝整个 `linux-unpacked/` | `yzapp-linux-single_1.2.0_x64.tar.gz` |
| `release/1.2.0/linux-three/` | 拷贝整个 `linux-unpacked/` | `yzapp-linux-three_1.2.0_x64.tar.gz` |

两款控台都免安装，无需 deb。用运行软件的账号将完整目录复制到现场选定的位置，保留执行权限和相对符号链接。以下为单屏控台首次部署示例，目标目录需尚未创建。

```sh
dest="$HOME/YueZhong2"
mkdir -- "$dest" &&
  cp -a -- release/1.2.0/linux-single/linux-unpacked/. "$dest/" &&
  (cd "$dest" && ./yzapp)
```

若 U 盘不能保留执行权限或符号链接，传输同目录的 `.tar.gz`，在控台上解压到新的空目录。归档内直接包含 `yzapp`、`Runtime/` 和 `resources/` 等文件，外面没有额外目录。已有部署请通过软件导入 `.yzupd`，避免手工覆盖现场文件。

### 签发与更新

在签发机使用与构建版本一致的源码和已有发布私钥。异机签发时按上表一并拷贝两个文件并保留原文件名，额外指定 `--installer <.exe 或 .tar.gz 的路径>`。以下命令按需执行。

```sh
pnpm update:pack --target win-pc --key ../keys/yz-update-key.pem --notes notes.txt
pnpm update:pack --target linux-single --key ../keys/yz-update-key.pem --notes notes.txt
pnpm update:pack --target linux-three --key ../keys/yz-update-key.pem --notes notes.txt
```

签发后得到 `yzapp-<target>_<版本>_<架构>.yzupd` 和对应在线索引。仅发布需要更新的机型。先上传 `.yzupd`，再替换在线索引，二者放在 `YZ_UPDATE_URL` 指向的同一目录。离线可将多个机型的升级包一起拷到 U 盘。在「系统设置 → 软件更新」选「扫描 U 盘」，指定包所在文件夹，确认推荐的新版后导入。升级包的签名清单和在线索引必须包含 `target`、`product`、`platform` 和 `arch`。缺少发行标识的旧包和内含 deb 的旧包无法用于升级或回退。

控台需要可写、可执行的程序目录、可用的 `tar` 工具，以及容纳归档副本、解压目录和旧程序备份的空间。点「升级」后，更新助手在原目录中替换程序文件，保留工程、授权和现场配置，并从原路径重启。若替换或试启动失败，助手会尝试自动恢复原版本。恢复未完成时保留原目录及 `.yz-update/previous/` 供排查。正常结束后临时备份会清理。日常回退请通过「选择升级包」导入同机型旧版，并提前保存工程备份。

机型、实体按键、更新通道随发行版本固定。三屏控台版自动检测屏幕，缺屏回退或按键板掉线都不改变机型。控台编号、板卡鉴权和更新地址仍由现场配置。

## 开发预览

`pnpm dev:pc` 预览电脑版。`pnpm dev:single` 和 `pnpm dev:three` 分别预览带实体按键的单屏和三屏控台。三屏开发预览默认允许在一块屏上开三个窗口，设 `IGNORE_THREE_SCREEN_DETECTION=false` 可联调缺屏回退。`pnpm dev` 沿用本机开发环境配置。

左大屏是主操作窗口，负责登录、打开工程、切换模式。控制页左下显示运行日志，右侧显示 3D。右大屏随模式显示节目执行、动作编排或搭建调试。控制页和动作页的下屏可查看所选物体或电机的「详情」，排练时有手控权限的用户还可切换到「手控」。搭建页下屏显示物体、轴和手控。全局头部只在左大屏显示。

免检测预览按实际屏高开窗。只有一台显示器时，两个全屏窗口共用该屏。下屏窗口与大屏同高、宽为大屏的四分之一。有独立下屏时，该窗口显示在下屏，否则贴在左大屏左边。在 Windows 上可用 `Alt+Tab` 切换重叠的窗口。
