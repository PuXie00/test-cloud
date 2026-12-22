export type ReleaseTarget = 'win-pc' | 'linux-single' | 'linux-three'
export const RELEASE_TARGETS: Readonly<Record<ReleaseTarget, {
  label: string
  platform: 'win32' | 'linux'
  product: string
  threeScreen: boolean
  hardware: boolean
}>>
export function isReleaseTarget(value: unknown): value is ReleaseTarget
export function latestIndexName(target: ReleaseTarget, arch: string): string
/** 升级包中的程序文件名。电脑版为 .exe，控台为免安装程序目录归档 .tar.gz。 */
export function installerFileName(target: ReleaseTarget, version: string, arch: string): string
