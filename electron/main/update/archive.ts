import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { open, type Entry, type ZipFile } from 'yauzl'
import {
  UPDATE_MANIFEST_FILE,
  UPDATE_SIGNATURE_FILE,
  type UpdateManifest,
  type UpdateResult,
} from '../../../shared/update/types'

const listEntries = (zip: ZipFile) => new Promise<Map<string, Entry>>((resolve, reject) => {
  const entries = new Map<string, Entry>()
  zip.once('error', reject)
  zip.on('entry', (entry: Entry) => {
    entries.set(entry.fileName, entry)
    zip.readEntry()
  })
  zip.once('end', () => resolve(entries))
  zip.readEntry()
})

const readEntry = (zip: ZipFile, entry: Entry) =>
  new Promise<Readable>((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream))
  })

// 未压缩条目使用 fd-slicer 的旧式流，异步迭代可能等不到结束信号。
async function readMetadata(zip: ZipFile, entry: Entry): Promise<Buffer> {
  const chunks: Buffer[] = []
  await pipeline(await readEntry(zip, entry), new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk)
      done()
    },
  }))
  return Buffer.concat(chunks)
}

/**
 * 扫描时只读 ZIP 目录、清单和签名，避免复制 U 盘上的每个安装程序。
 * 确认导入时在本地副本上重新验签，只写入清单指定的三个普通文件。
 */
export async function readUpdateArchive(
  file: string,
  verify: (bytes: Buffer, signature: string) => UpdateResult<UpdateManifest>,
  output?: string,
): Promise<UpdateResult<UpdateManifest>> {
  let zip: ZipFile | undefined
  try {
    zip = await new Promise<ZipFile>((resolve, reject) => {
      open(file, { autoClose: false, lazyEntries: true }, (err, archive) => err ? reject(err) : resolve(archive))
    })
    if (zip.entryCount !== 3) return { ok: false, code: 'BAD_PACKAGE', message: '升级包文件数量不对' }
    const entries = await listEntries(zip)
    const json = entries.get(UPDATE_MANIFEST_FILE)
    const sig = entries.get(UPDATE_SIGNATURE_FILE)
    if (!json || !sig || json.uncompressedSize > 1024 * 1024 || sig.uncompressedSize > 4096) {
      return { ok: false, code: 'BAD_PACKAGE', message: '升级包清单或签名缺失或过大' }
    }
    const bytes = await readMetadata(zip, json)
    const signature = await readMetadata(zip, sig)
    const checked = verify(bytes, signature.toString('utf8'))
    if (!checked.ok) return checked
    const { installer } = checked.data
    const payload = entries.get(installer.file)
    if (!payload || payload.uncompressedSize !== installer.size) {
      return { ok: false, code: 'BAD_INSTALLER', message: '升级包中的安装程序缺失或大小不匹配' }
    }
    if (output) {
      await fs.mkdir(output)
      await fs.writeFile(path.join(output, UPDATE_MANIFEST_FILE), bytes)
      await fs.writeFile(path.join(output, UPDATE_SIGNATURE_FILE), signature)
      await pipeline(await readEntry(zip, payload), createWriteStream(path.join(output, installer.file), { flags: 'wx' }))
    }
    return checked
  } catch {
    return { ok: false, code: 'BAD_PACKAGE', message: '无法读取升级包，请检查文件是否完整' }
  } finally {
    zip?.close()
  }
}
