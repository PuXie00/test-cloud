import type { CppAckResult, CppEnvelope } from './csocket/types'

export type TimecodeFrame = { timecode: string; fps: number }
type Edge = 'enter' | 'exit'
export type SignalCondition =
  | { type: 'timecode'; condition: TimecodeFrame }
  | { type: 'dmx512'; condition: { channel: number; min: number; max: number; edge: Edge } }
  | {
      type: 'psn'
      condition: {
        trackerId: number
        bounds: Partial<Record<'x' | 'y' | 'z', { min?: number; max?: number }>>
        edge: Edge
        holdMs: number
      }
    }

export type SignalRule = SignalCondition & { ruleId: number; enabled: boolean }
export type SignalTarget = { programId: string; chapterId: string; entryId: string; sequenceId: number }
export type ExternalSignalRule = SignalRule & { target: SignalTarget }
export type SignalRuleSet = { ruleSetId: string; rules: SignalRule[] }
export type SignalTrigger = {
  ruleSetId: string
  ruleId: number
  messageId: string
  timestamp: number
  projectId?: string
}
export type SignalExecutionResult = { status: 'started' | 'skipped' | 'failed'; reason?: string }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function only(value: object, keys: string[]) {
  return Object.keys(value).every(key => keys.includes(key))
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function isTimecode(value: unknown): value is TimecodeFrame {
  if (!record(value) || typeof value.timecode !== 'string' || typeof value.fps !== 'number') return false
  return only(value, ['timecode', 'fps']) && value.fps >= 1 && value.fps <= 100 &&
    /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d[:;]\d\d$/.test(value.timecode) &&
    Number(value.timecode.slice(-2)) < Math.ceil(value.fps)
}

export function signalConditionError(value: SignalCondition): string | null {
  if (!record(value) || !record(value.condition)) return '缺少信号条件'
  if (value.type === 'timecode') {
    return isTimecode(value.condition) ? null : '请检查时码格式、帧号和帧率'
  }
  if (value.type !== 'dmx512' && value.type !== 'psn') return '未知信号类型'
  if (!['enter', 'exit'].includes(value.condition.edge)) return '请选择进入或离开'
  if (value.type === 'dmx512') {
    const { channel, min, max } = value.condition
    if (!only(value.condition, ['channel', 'min', 'max', 'edge'])) return '未知 DMX 条件'
    if (!integer(channel, 1, 512)) return '通道应为 1–512 的整数'
    if (!integer(min, 0, 255) || !integer(max, 0, 255) || min > max) return '请检查 DMX 范围（0–255）'
    return null
  }
  const { trackerId, holdMs, bounds } = value.condition
  if (!only(value.condition, ['trackerId', 'bounds', 'edge', 'holdMs'])) return '未知 PSN 条件'
  if (!integer(trackerId)) return '追踪器 ID 应为非负整数'
  if (!integer(holdMs)) return '保持时间应为非负整数毫秒'
  if (!record(bounds) || !only(bounds, ['x', 'y', 'z']) || !Object.keys(bounds).length) return '请设置至少一轴的范围'
  for (const range of Object.values(bounds)) {
    if (!record(range) || !only(range, ['min', 'max'])) return '请检查坐标范围'
    const { min, max } = range
    if (min === undefined && max === undefined) return '每轴至少设置一个边界'
    if ((min !== undefined && !Number.isFinite(min)) || (max !== undefined && !Number.isFinite(max))) return '坐标应为有限数值'
    if (min !== undefined && max !== undefined && min > max) return '坐标下限不能大于上限'
  }
  return null
}

function validRule(value: unknown): value is SignalRule {
  return record(value) && integer(value.ruleId, 1, 65535) && typeof value.enabled === 'boolean' &&
    signalConditionError(value as SignalCondition) === null
}

export function isExternalSignalRule(value: unknown): value is ExternalSignalRule {
  if (!validRule(value) || !('target' in value) || !record(value.target)) return false
  const { programId, chapterId, entryId, sequenceId } = value.target
  return identifier(programId) && identifier(chapterId) && identifier(entryId) && integer(sequenceId, 1, 65535)
}

export function isSignalRuleSet(value: unknown): value is SignalRuleSet {
  if (!record(value) || !only(value, ['ruleSetId', 'rules']) || !identifier(value.ruleSetId) || !Array.isArray(value.rules)) return false
  const ids = new Set<number>()
  for (const rule of value.rules) {
    if (!validRule(rule) || !only(rule, ['ruleId', 'enabled', 'type', 'condition']) || ids.has(rule.ruleId)) return false
    ids.add(rule.ruleId)
  }
  return true
}

export function readTimecode(result: CppAckResult | undefined): TimecodeFrame | null {
  if (result?.success !== true || !Array.isArray(result.data) || result.data.length !== 1) return null
  const sample = result.data[0]
  if (!record(sample)) return null
  // C++ 上报可附带 userData 等字段，显示和「取当前时码」只使用时码与帧率。
  const frame = { timecode: sample.timecode, fps: sample.fps }
  return isTimecode(frame) ? frame : null
}

export function readSignalTrigger(envelope: CppEnvelope): SignalTrigger | null {
  const { OptCmd, result, messageId, timestamp, projectId } = envelope
  if (OptCmd !== 'Info|signalTrigger' || result?.success !== true ||
    !Array.isArray(result.data) || result.data.length !== 1 ||
    !identifier(messageId) || !integer(timestamp, 1) || (projectId !== undefined && !identifier(projectId))) return null
  const hit: unknown = result.data[0]
  if (!record(hit) || !identifier(hit.ruleSetId) || !integer(hit.ruleId, 1, 65535)) return null
  return { ruleSetId: hit.ruleSetId, ruleId: hit.ruleId, messageId, timestamp, projectId }
}
