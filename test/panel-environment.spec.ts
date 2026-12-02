import { expect, it } from 'vitest'

it('硬件鉴权变量从其它子进程的共享环境清除，仅按键板首次启动和重启时传入', async () => {
  const { capturePanelWorkerEnvironment } = await import('../electron/main/panel/worker-env')
  const shared: Record<string, string> = {
    PATH: 'tools', YZ_PANEL_AUTH_SECRET: 'test-only', YZ_PANEL_AUTH_DIGEST: 'binary', YZ_PANEL_KEY_GO: '35',
  }
  const hardwareEnv = capturePanelWorkerEnvironment(shared)
  expect(shared).toEqual({ PATH: 'tools', YZ_PANEL_KEY_GO: '35' })
  expect(hardwareEnv()).toEqual({ ...shared, YZ_PANEL_AUTH_SECRET: 'test-only', YZ_PANEL_AUTH_DIGEST: 'binary' })
  const previous = hardwareEnv()
  previous.YZ_PANEL_AUTH_SECRET = ''
  shared.PATH = 'new tools'
  expect(hardwareEnv()).toMatchObject({ PATH: 'new tools', YZ_PANEL_AUTH_SECRET: 'test-only' })
})

it('构建默认值不含按键板部署和校准参数', async () => {
  const { buildMainDefaults } = await import('../vite.config')
  expect(buildMainDefaults({
    IS_HARDWARE: 'true', YZ_PANEL_AUTH_SECRET: 'mock', YZ_PANEL_KEY_GO: '35', YZ_PANEL_FUTURE_KEY: '2',
    YZ_PANEL_CONSOLE_ID: 'build-machine', YZ_UPDATE_URL: 'kept', YZ_PROJECT_SCHEMA_VERSION: '1',
  })).toEqual({ IS_HARDWARE: 'true', YZ_UPDATE_URL: 'kept' })
})
