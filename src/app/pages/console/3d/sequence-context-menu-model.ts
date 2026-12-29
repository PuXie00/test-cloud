import type { FormationEdge } from "@/app/viz3d/pose-handles/pose-formation";

/** 菜单顶上写作用于谁：右键的那台（多选时带上台数），空白处是选中的几台 */
export const sequenceMenuTitle = (input: { contextName: string | null; selectedCount: number }): string => {
  const { contextName, selectedCount } = input;
  if (contextName) return selectedCount > 1 ? `${contextName} 等 ${selectedCount} 台` : contextName;
  return selectedCount > 0 ? `选中的 ${selectedCount} 台` : "没有选中物体";
};

/** 「看全……的动作」 */
export const focusMotionLabel = (selectedCount: number): string =>
  selectedCount === 0 ? "看全整条动作" : selectedCount === 1 ? "看全这台的动作" : `看全这 ${selectedCount} 台的动作`;

export const FORMATION_EDGES: ReadonlyArray<{ edge: FormationEdge; label: string }> = [
  { edge: "bottom", label: "底边" },
  { edge: "center", label: "中心" },
  { edge: "top", label: "顶边" },
];
