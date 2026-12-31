import type { ControlledObjectStatus } from "../../monitor-grid/monitor-data";
import { OBJECT_STATUS_LABEL } from "../../monitor-grid/object-status-badge";

/** 手动控制面板里的操作；主操作沿用状态条按钮的 id */
export const MANUAL_OPERATIONS = [
  "couple",
  "enable",
  "reset",
  "stop",
  "home",
  "jog",
  "jogSettings",
  "dimension",
  "go",
  "savePose",
] as const;

export type ManualOperation = (typeof MANUAL_OPERATIONS)[number];

/** 所选物体处于这些状态时禁用的操作；按状态加规则只改这里 */
const BLOCKED_OPERATIONS_BY_STATUS: Partial<
  Record<ControlledObjectStatus, readonly ManualOperation[]>
> = {
  // 离线编程：影子只改目标、位姿只写工程，都不下发指令；其余要等连上主控
  offline: MANUAL_OPERATIONS.filter((operation) => operation !== "dimension" && operation !== "savePose"),
};

/** 要整个模型一起动的操作，电机还分着时做不了 */
const WHOLE_MODEL_OPERATIONS: ReadonlySet<ManualOperation> = new Set([
  "home", "jog", "jogSettings", "dimension", "go",
]);

export const NO_SELECTION_NOTICE = "请先选择受控物体";

/** 正在预览动作序列：预览接管 3D 里的物体，手动操作一律不可用 */
export type ManualControlPreview = {
  /** 预览的序列名，没有时只提示在预览 */
  name?: string;
};

const previewText = (name?: string): string => name ? `正在预览「${name}」` : "正在预览动作序列";

export const formatPreviewNotice = (name?: string): string => `${previewText(name)}，无法操作`;

/** 面板没显示时按键板用不了，除了原因还要写明怎么退出。三屏里「返回」键只认有焦点的那块屏，不提按键 */
export const formatPreviewExit = (name: string | undefined, singleScreen: boolean): string =>
  `${previewText(name)}，${singleScreen ? "按「返回」" : "退出预览"}后可操作`;

export type ManualControlTarget = {
  name: string;
  status: ControlledObjectStatus;
};

export type ManualControlAvailability = {
  /** 有物体状态不满足时的原因，如「升降灯架-01 离线，只能调影子、存位姿」（离线的只给按键板用，屏幕上不写）；未选物体时为 NO_SELECTION_NOTICE */
  notice: string | null;
  allowed: (operation: ManualOperation) => boolean;
};

/** 有未耦合的物体：整体动作不可用。editingPose 时维度控制改的是工程里的位姿，照常可用 */
export const withoutWholeModelOperations = (
  availability: ManualControlAvailability,
  editingPose: boolean,
): ManualControlAvailability => ({
  ...availability,
  allowed: (operation) =>
    availability.allowed(operation) &&
    (!WHOLE_MODEL_OPERATIONS.has(operation) || (editingPose && operation === "dimension")),
});

const formatStatusReason = (status: ControlledObjectStatus, names: readonly string[]): string => {
  const label = OBJECT_STATUS_LABEL[status];
  if (names.length > 1) return `${names[0]} 等 ${names.length} 台${label}`;
  return `${names[0]} ${label}`;
};

/** 多选时任一物体不满足即整体禁用该操作，避免一组物体只动了一部分 */
export const resolveManualControlAvailability = (
  targets: readonly ManualControlTarget[],
  preview?: ManualControlPreview | null,
): ManualControlAvailability => {
  if (preview) {
    return { notice: formatPreviewNotice(preview.name), allowed: () => false };
  }
  if (targets.length === 0) {
    return { notice: NO_SELECTION_NOTICE, allowed: () => false };
  }
  const blocked = new Set<ManualOperation>();
  const namesByStatus = new Map<ControlledObjectStatus, string[]>();
  for (const target of targets) {
    const operations = BLOCKED_OPERATIONS_BY_STATUS[target.status];
    if (!operations || operations.length === 0) continue;
    for (const operation of operations) blocked.add(operation);
    namesByStatus.set(target.status, [...(namesByStatus.get(target.status) ?? []), target.name]);
  }
  if (blocked.size === 0) return { notice: null, allowed: () => true };
  const reasons = [...namesByStatus].map(([status, names]) => formatStatusReason(status, names));
  const effect = blocked.size === MANUAL_OPERATIONS.length ? "无法操作"
    : namesByStatus.has("offline") ? "只能调影子、存位姿" : "部分操作不可用";
  return {
    notice: `${reasons.join("；")}，${effect}`,
    allowed: (operation) => !blocked.has(operation),
  };
};
