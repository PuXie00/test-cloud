import { fileURLToPath } from 'node:url'

const [screen, ...viteArgs] = process.argv.slice(2)
if (screen !== 'single' && screen !== 'three') {
  throw new Error('开发屏型只接受 single 或 three')
}

process.env.IS_THREE_SCREEN = screen === 'three' ? 'false' : 'true'
if (screen === 'three') process.env.IGNORE_THREE_SCREEN_DETECTION ??= 'true'

// Use the same Vite CLI as pnpm dev, including its arguments and shutdown handlers.
const viteCli = new URL('./bin/vite.js', import.meta.resolve('vite/package.json'))
process.argv = [process.execPath, fileURLToPath(viteCli), '--mode', 'development', ...viteArgs]
await import(viteCli.href)
