import { readBoardProfile } from './auth'
import { openPanelWorker } from './udp'

const parent = process.parentPort
const session = Number(process.env.YZ_PANEL_SESSION)
const worker = openPanelWorker({
  consoleId: process.env.YZ_PANEL_CONSOLE_ID || 'local',
  session: Number.isSafeInteger(session) ? session : Date.now(),
  profile: readBoardProfile(process.env),
  hostPort: 22306,
  boardPort: 22307,
  publish: message => parent.postMessage(message),
  // 留时间把最后的会话状态交给 supervisor。
  closed: () => { setTimeout(() => process.exit(0), 25) },
})

parent.on('message', ({ data }) => worker.handle(data))
process.on('SIGTERM', () => worker.handle({ type: 'shutdown' }))
process.on('SIGINT', () => worker.handle({ type: 'shutdown' }))
