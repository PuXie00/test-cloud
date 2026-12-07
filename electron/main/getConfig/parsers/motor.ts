import type { MotorModelConfig } from '../../../../shared/config'
import {
  filterDefaultAttrs,
  filterVariableDisplayAttrs,
  filterVariableOperationAttrs,
  isRecord,
  readDeviceMeta,
} from './shared'

export const parseMotorDescription = (
  raw: unknown,
  fileBaseName: string,
): MotorModelConfig | null => {
  if (!isRecord(raw)) return null
  const attribute = raw.Attribute
  if (!isRecord(attribute)) return null

  const meta = readDeviceMeta(raw)
  if (!meta) return null

  const hardware = isRecord(raw.HardwareParameters) ? { ...raw.HardwareParameters } : {}
  const configurationAttributes = Array.isArray(attribute.configurationAttributes)
    ? attribute.configurationAttributes
    : attribute.configAttributes

  return {
    id: meta.id,
    name: meta.name,
    configPath: `/motors/${fileBaseName}`,
    hardware,
    variableConfig: filterVariableDisplayAttrs(configurationAttributes),
    variableStateAttri: filterVariableDisplayAttrs(attribute.stateAttributes),
    configAttributes: filterDefaultAttrs(configurationAttributes),
    stateAttributes: filterDefaultAttrs(attribute.stateAttributes),
    variableOperation: filterVariableOperationAttrs(raw.Operation),
    supportsAxisDiagnostics: Array.isArray(raw.Monitoring) && raw.Monitoring.some(
      (operation: unknown) => isRecord(operation)
        && operation.id === 'readAxisDiagnosticsPolling'
        && operation.transport === 'udp'
        && Number(operation.addr) === 0x0031,
    ),
  }
}
