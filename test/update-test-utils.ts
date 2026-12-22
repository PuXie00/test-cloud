import { sign } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/** 构造旧格式或字段冲突但签名有效的样本，不给发布脚本加跳过校验的选项。 */
export async function resignManifest(directory: string, privateKeyPem: string, changes: Record<string, unknown>): Promise<void> {
  const file = path.join(directory, 'manifest.json')
  const original = JSON.parse(await fs.readFile(file, 'utf8'))
  const bytes = Buffer.from(JSON.stringify({ ...original, ...changes }))
  await fs.writeFile(file, bytes)
  await fs.writeFile(path.join(directory, 'manifest.sig'), sign(null, bytes, privateKeyPem).toString('base64'))
}
