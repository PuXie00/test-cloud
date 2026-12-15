import type { SafetyGroupConfig } from "./project-document-types";

export type SafetyGroupRemovalImpact = {
  updated: string[];
  deleted: string[];
};

/** 删除模型或改为无控制时，用同一份计算结果预告影响、清理所有关联组。 */
export const removeSafetyGroupMembers = (
  groups: readonly SafetyGroupConfig[] | undefined,
  removedIds: ReadonlySet<number>,
): { groups: SafetyGroupConfig[]; impact: SafetyGroupRemovalImpact } | undefined => {
  if (!groups?.length) return;
  const impact: SafetyGroupRemovalImpact = { updated: [], deleted: [] };
  const remaining: SafetyGroupConfig[] = [];
  for (const group of groups) {
    const modelList = group.modelList.filter((id) => !removedIds.has(id));
    if (modelList.length === group.modelList.length) {
      remaining.push(group);
    } else if (modelList.length) {
      impact.updated.push(group.name);
      remaining.push({ ...group, modelList });
    } else {
      impact.deleted.push(group.name);
    }
  }
  if (!impact.updated.length && !impact.deleted.length) return;
  return { groups: remaining, impact };
};
