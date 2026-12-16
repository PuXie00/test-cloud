import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function readPanelSetting<T>(file: string, parse: (raw: unknown) => T | null): T | null {
  try {
    return parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return null
  }
}

/** 校准提交时同目录原子替换。写入失败时，保留上一次磁盘配置和当前采样参数。 */
export function savePanelSetting(file: string, value: object): boolean {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(temp, JSON.stringify(value), { flag: 'wx' })
    renameSync(temp, file)
    return true
  } catch {
    try { unlinkSync(temp) } catch { /* 临时文件可能未创建。 */ }
    return false
  }
}
