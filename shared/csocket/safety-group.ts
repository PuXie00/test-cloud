export type SafetyGroupWriteItem = {
  groupId: number
  enable: number
  modelList: number[]
}

/** 空成员列表会删除指定组，不能把缺失或无效的成员数据转换成空列表。 */
export const isSafetyGroupWrite = (items: unknown): items is SafetyGroupWriteItem[] => {
  if (!Array.isArray(items) || !items.length) return false
  const groups = new Set<number>()
  for (const item of items) {
    if (!item || typeof item !== 'object') return false
    const { groupId, enable, modelList } = item
    if (!Number.isSafeInteger(groupId) || groupId < 1 || groups.has(groupId)) return false
    if (enable !== 0 && enable !== 1) return false
    if (!Array.isArray(modelList) || (!modelList.length && enable !== 0)) return false
    const members = new Set<number>()
    for (const id of modelList) {
      if (!Number.isInteger(id) || id < 1 || id > 65535 || members.has(id)) return false
      members.add(id)
    }
    groups.add(groupId)
  }
  return true
}
