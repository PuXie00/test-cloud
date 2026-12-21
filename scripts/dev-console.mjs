import { fileURLToPath } from 'node:url'

const [screen, ...viteArgs] = process.argv.slice(2)
if (!['pc', 'single', 'three'].includes(screen)) {
  throw new Error('开发模式只接受 pc、single 或 three')
}

process.env.IS_HARDWARE = screen === 'pc' ? 'false' : 'true'
process.env.IS_THREE_SCREEN = screen === 'three' ? 'false' : 'true'
if (screen === 'three') process.env.IGNORE_THREE_SCREEN_DETECTION ??= 'true'

// Use the same Vite CLI as pnpm dev, including its arguments and shutdown handlers.
const viteCli = new URL('./bin/vite.js', import.meta.resolve('vite/package.json'))
process.argv = [process.execPath, fileURLToPath(viteCli), '--mode', 'development', ...viteArgs]
await import(viteCli.href)
