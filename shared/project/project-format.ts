/** 打包时由 vite.config.ts 从 .env 的 YZ_PROJECT_SCHEMA_VERSION 写进来 */
declare const __YZ_PROJECT_SCHEMA_VERSION__: string | undefined

/** .env 里的版本号；没配是 1，不是正整数直接报错 */
export const parseProjectSchemaVersionSetting = (raw: string | undefined): number => {
  const value = raw?.trim() || '1'
  const version = readFormatVersion(value)
  if (version === null) throw new Error(`YZ_PROJECT_SCHEMA_VERSION 必须是正整数：${value}`)
  return version
}

/** 当前格式版本（.env 的 YZ_PROJECT_SCHEMA_VERSION） */
export const PROJECT_FORMAT_VERSION = parseProjectSchemaVersionSetting(
  typeof __YZ_PROJECT_SCHEMA_VERSION__ === 'undefined' ? undefined : __YZ_PROJECT_SCHEMA_VERSION__,
)

/** 格式版本 → 文件里的 schemaVersion */
export const toStoredSchemaVersion = (version: number): string => String(version)

/** 文件里的 schemaVersion → 格式版本；认不出来返回 null */
export function readFormatVersion(schemaVersion: unknown): number | null {
  if (typeof schemaVersion !== 'string' || !/^[1-9]\d*$/.test(schemaVersion)) return null
  const version = Number(schemaVersion)
  return Number.isSafeInteger(version) ? version : null
}
