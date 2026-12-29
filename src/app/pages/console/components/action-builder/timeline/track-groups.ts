import { sameIdList } from "../../../3d/viz3d-selection-sync";
import { OBJECT_COLORS } from "../../right-sidebar/config-wizard/config-wizard-constants";

export type TrackGroup = { key: string; name: string; color: string | undefined; objectIds: number[] };

type GroupObject = { id: number; name: string; color?: string };
/** 存过的快捷分组 */
export type NamedGroup = { name: string; objectIds: readonly number[] };

/** 「球-01」「球 12」去掉编号 */
const baseName = (name: string): string => name.replace(/[-_ ]*\d+$/, "") || name;

/**
 * 轨道分组：按物体颜色，没配颜色的按名字（去掉编号）；顺序沿用原来的轨道顺序。
 * 组名：成员一样的快捷分组用它的名字，名字只差编号的用共同的部分。
 */
export const trackGroups = (
  objectIds: readonly number[],
  objectsById: ReadonlyMap<number, GroupObject>,
  named: readonly NamedGroup[],
): TrackGroup[] => {
  const nameOf = (id: number) => objectsById.get(id)?.name ?? `模型 ${id}`;
  const groups = new Map<string, TrackGroup>();
  for (const id of objectIds) {
    const color = objectsById.get(id)?.color?.toLowerCase();
    const key = color && color !== OBJECT_COLORS[0] ? color : `name:${baseName(nameOf(id))}`;
    const group = groups.get(key);
    if (group) group.objectIds.push(id);
    else groups.set(key, { key, name: "", color: objectsById.get(id)?.color, objectIds: [id] });
  }
  for (const group of groups.values()) {
    const saved = named.find((item) => sameIdList(item.objectIds, group.objectIds));
    const bases = new Set(group.objectIds.map((id) => baseName(nameOf(id))));
    const first = nameOf(group.objectIds[0]!);
    group.name = saved?.name ?? (group.objectIds.length === 1 ? first : bases.size === 1 ? [...bases][0]! : `${first} 等`);
  }
  return [...groups.values()];
};

export type TrackRow =
  /** 一组一行；saved 是存过的快捷分组，只含这组里的几台，排在这组下面，不能展开 */
  | { kind: "group"; group: TrackGroup; expanded: boolean; saved: boolean }
  /** 一台一行；nested 是组展开以后的 */
  | { kind: "object"; objectId: number; nested: boolean };

/** 超过这么多台一屏放不下，按组收起 */
export const COLLAPSE_TRACK_COUNT = 6;

/** 一屏放不下时的行：一组一行，toggled 里的组展开看单台 */
export const trackRows = (
  groups: readonly TrackGroup[],
  named: readonly NamedGroup[],
  toggled: ReadonlySet<string>,
): TrackRow[] =>
  groups.flatMap((group): TrackRow[] => {
    const single = group.objectIds.length < 2;
    const members = group.objectIds.map((objectId): TrackRow => ({ kind: "object", objectId, nested: !single }));
    if (single) return members;
    const expanded = toggled.has(group.key);
    const saved = named
      .filter(
        (item) =>
          item.objectIds.length > 1 &&
          item.objectIds.length < group.objectIds.length &&
          item.objectIds.every((id) => group.objectIds.includes(id)),
      )
      .map((item): TrackRow => ({
        kind: "group",
        saved: true,
        expanded: false,
        group: { key: `saved:${item.name}`, name: item.name, color: group.color, objectIds: [...item.objectIds] },
      }));
    return [{ kind: "group", group, expanded, saved: false }, ...saved, ...(expanded ? members : [])];
  });

/** 每台在第几行：组收起时是组那一行 */
export const trackRowIndexOf = (rows: readonly TrackRow[]): Map<number, number> => {
  const indexOf = new Map<number, number>();
  rows.forEach((row, index) => {
    if (row.kind === "object") indexOf.set(row.objectId, index);
    else if (!row.expanded && !row.saved) row.group.objectIds.forEach((id) => indexOf.set(id, index));
  });
  return indexOf;
};
