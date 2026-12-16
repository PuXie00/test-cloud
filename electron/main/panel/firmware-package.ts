import { stat } from 'node:fs/promises'
import { PANEL_FIRMWARE_FILE, type PanelFirmwarePackage } from '../../../shared/panel/types'

/** 升级前核对工控机上的升级包。空文件按未就位处理，其它读取错误交由中间层应答。 */
export async function inspectPanelFirmwarePackage(file = PANEL_FIRMWARE_FILE): Promise<PanelFirmwarePackage> {
  try {
    const info = await stat(file)
    return info.isFile() && info.size > 0 ? { state: 'found', modifiedAt: info.mtimeMs } : { state: 'missing' }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unknown' }
  }
}
