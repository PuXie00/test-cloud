/// <reference types="vite-electron-plugin/electron-env" />

declare namespace NodeJS {
  interface ProcessEnv {
    VSCODE_DEBUG?: 'true'
    /** true：调试包，保留 console，C++ 运行时开控制台窗口 */
    IS_DEBUG?: string
    /** true：开发态。运动学程序用项目目录，C++ 运行时用项目 Runtime；否则都用安装目录 */
    IS_DEV?: string
    IS_HARDWARE?: string
    YZ_PANEL_CONSOLE_ID?: string
    APP_ROOT: string
    /** /dist/ or /public/ */
    VITE_PUBLIC: string
    YZ_CPP_WS_URL?: string
    YZ_PROJECT_ROOT?: string
    /** 在线更新目录（latest.json + .yzupd），见 main/update */
    YZ_UPDATE_URL?: string
    YZ_AI_HTTP_PORT?: string
    /** 本机用户数据文件，默认在用户数据目录的 users.json */
    YZ_USERS_FILE?: string
  }
}

/** 打包时从 .env.[mode] 读到的 YZ_*，见 vite.config.ts、main/app-env.ts */
declare const __YZ_ENV__: Record<string, string>
