import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  describeLinuxInstallExit,
  launchLinuxInstall,
  LINUX_INSTALL_EXIT,
  LINUX_INSTALL_HELPER,
  linuxInstallUnsupportedReason,
  type LinuxInstallRequest,
} from '../electron/main/update/installers'

describe('控台免安装目录的更新条件', () => {
  const app = path.resolve('现场 控台', 'yzapp')
  const resourcesPath = path.join(app, 'resources')
  const helper = path.join(resourcesPath, LINUX_INSTALL_HELPER)
  const reason = (paths: string[], updatesRoot = path.resolve('cache')) =>
    linuxInstallUnsupportedReason({
      execPath: path.join(app, 'yzapp'),
      resourcesPath,
      updatesRoot,
      canAccess: file => paths.includes(file),
    })

  it('可写的自定义程序目录、有更新助手和 tar 就可以更新', () => {
    expect(reason([app, helper, '/usr/bin/tar'])).toBeNull()
    expect(reason([app, helper, '/bin/tar'])).toBeNull()
    expect(reason([helper, '/bin/tar'])).toContain('程序目录不可写')
    expect(reason([app, '/usr/bin/tar'])).toContain('缺少更新助手')
    expect(reason([app, helper])).toContain('tar')
    expect(reason([app, helper, '/bin/tar'], path.join(app, 'Updates'))).toContain('程序目录外')
  })

  it('分别说明更新准备、原程序退出、替换、目标启动和恢复失败', () => {
    expect(describeLinuxInstallExit(LINUX_INSTALL_EXIT.prepare)).toContain('未替换')
    expect(describeLinuxInstallExit(LINUX_INSTALL_EXIT.appStillRunning)).toContain('没有按时退出')
    expect(describeLinuxInstallExit(LINUX_INSTALL_EXIT.replaceFailed)).toContain('替换失败')
    expect(describeLinuxInstallExit(LINUX_INSTALL_EXIT.startupFailed)).toContain('已自动恢复原版本')
    expect(describeLinuxInstallExit(LINUX_INSTALL_EXIT.recoveryFailed)).toContain('自动恢复未完成')
    expect(describeLinuxInstallExit(99)).toContain('退出码 99')
  })
})

describe('更新助手与主进程握手', () => {
  let tmp: string
  let request: LinuxInstallRequest
  let helper: string

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'yz-portable-'))
    request = {
      appPid: process.pid,
      execPath: process.execPath,
      resourcesPath: path.join(tmp, 'resources'),
      packageDir: path.join(tmp, 'packages', '1.2.0'),
      archiveSize: 1024,
      version: '1.2.0',
      target: 'linux-three',
      arch: 'x64',
      resultFile: path.join(tmp, 'install-result.txt'),
      logFile: path.join(tmp, 'install.log'),
      relaunchArgs: ['--some-flag', 'x y', '现场'],
      environment: { ...process.env, YZ_PANEL_AUTH_SECRET: 'mock-auth' },
      motionBlock: () => null,
    }
    helper = path.join(request.resourcesPath, LINUX_INSTALL_HELPER)
    await fs.mkdir(path.dirname(helper), { recursive: true })
  })

  afterEach(async () => {
    // 分离进程传回结果后还需释放工作目录的文件句柄。
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  })

  const recordHandshake = async () => {
    await fs.writeFile(helper, `
      const args = JSON.parse(process.argv[2])
      const fs = require("node:fs")
      if (fs.existsSync(args.resultFile)) throw Error("stale update result")
      let input = ""
      process.stdin.on("data", chunk => input += chunk)
      process.stdin.on("end", () => fs.writeFileSync(args.logFile, JSON.stringify({
        args, input, cwd: process.cwd(), node: process.env.ELECTRON_RUN_AS_NODE,
        credentials: process.env.YZ_PANEL_AUTH_SECRET === "mock-auth"
      })))
      process.stdout.write("REA")
      setImmediate(() => process.stdout.write("DY\\n"))
    `)
  }

  const readHandshake = async () => {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const text = await fs.readFile(request.logFile, 'utf8').catch(() => '')
      if (text) return JSON.parse(text)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    throw new Error('未收到助手记录')
  }

  it('助手在程序目录外准备、接收 GO，保留重启参数，凭据只通过环境传递', async () => {
    await recordHandshake()
    await fs.writeFile(request.resultFile, '22')
    await launchLinuxInstall(request)
    const result = await readHandshake()
    expect(result).toMatchObject({
      input: 'GO\n', cwd: tmp, node: '1', credentials: true,
      args: {
        appDir: path.dirname(process.execPath), appPid: process.pid, version: '1.2.0', target: 'linux-three',
        packageDir: request.packageDir, relaunchArgs: request.relaunchArgs, arch: request.arch,
      },
    })
    expect(JSON.stringify(result.args)).not.toContain('mock-auth')
  })

  it('解包后发现轴正在运动时拒绝提交安装', async () => {
    await recordHandshake()
    await expect(launchLinuxInstall({ ...request, motionBlock: () => '运动中' })).rejects.toMatchObject({
      code: 'AXIS_MOVING', message: '运动中',
    })
    expect((await readHandshake()).input).toBe('')
  })

  it('空间不足时在启动助手前报错', async () => {
    await expect(launchLinuxInstall({ ...request, archiveSize: Number.MAX_SAFE_INTEGER })).rejects.toThrow('磁盘空间不足')
  })

  it('向界面传回助手返回的具体原因，未就绪或超时均不放行', async () => {
    await fs.writeFile(helper, 'console.log("ERROR 升级包校验不通过")')
    await expect(launchLinuxInstall(request)).rejects.toThrow('升级包校验不通过')
    await fs.writeFile(helper, 'process.exit(10)')
    await expect(launchLinuxInstall(request)).rejects.toThrow('意外退出')
    await fs.writeFile(helper, 'process.stdin.resume()')
    await expect(launchLinuxInstall({ ...request, prepareTimeoutMs: 20 })).rejects.toThrow('准备超时')
  })
})
