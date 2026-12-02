type Environment = Record<string, string | undefined>

/** 主进程最早初始化时隔离板卡凭据，普通子进程只会继承清理后的环境。 */
export function capturePanelWorkerEnvironment(env: Environment): () => Environment {
  const authentication: Environment = {}
  for (const key of Object.keys(env)) {
    if (!key.toUpperCase().startsWith('YZ_PANEL_AUTH_')) continue
    authentication[key] = env[key]
    delete env[key]
  }
  return () => ({ ...env, ...authentication })
}
