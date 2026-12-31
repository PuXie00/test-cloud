import type {
  ControlType,
  ProgramItemRunOptions,
  VirtualAxisId,
} from "@/app/project/project-document-types";
import type { RotaryAxisId } from "@/app/project/rotary-travel";
import { UNBOUND_V1_MAX_VELOCITY } from "@/app/project/virtual-axis-max-velocity";
import { reconcileChannelTransitions, type ChannelTransitionConfig, type ProgramEntryPlacement } from "@/app/project/program-channels";

export const VIRTUAL_AXIS_IDS: VirtualAxisId[] = ["v1", "v2", "v3"];

export const VIRTUAL_AXIS_META: Record<VirtualAxisId, { label: string; unit: string }> = {
  v1: { label: "升降/旋转", unit: "mm" },
  v2: { label: "摆动 X", unit: "°" },
  v3: { label: "摆动 Y/偏转", unit: "°" },
};

export type ControlledObject = {
  id: number;
  name: string;
  /** 物体颜色 #rrggbb */
  color?: string;
  currentPosition: number;
  unit: string;
  axisLabel: string;
  enabled: boolean;
  enabledAxes?: VirtualAxisId[];
  rangeByAxis?: Partial<Record<VirtualAxisId, { min: number; max: number }>>;
  /** 校验和显示用的速度上限；没绑电机时没有 v1，估算用 planningMaxSpeed */
  maxSpeedByAxis?: Partial<Record<VirtualAxisId, number>>;
  /** 一台电机都没绑：不查虚轴 1 的速度和加减速度，也不能按「最快」走 */
  motorless?: boolean;
  minAccelTimeByAxis?: Partial<Record<VirtualAxisId, number>>;
  /** 搭建里设的默认速度、加速度（运动参数 speed、acceleration）：区间的起步收尾档位和参考时长用 */
  defaultSpeedByAxis?: Partial<Record<VirtualAxisId, number>>;
  defaultAccelByAxis?: Partial<Record<VirtualAxisId, number>>;
  controlType?: ControlType;
  /** 虚轴 1 是升降时，升高一毫米它变多少：1 或 −1（按模型运行方向）。只会转的没有 */
  liftSign?: 1 | -1;
  /** 没有行程尽头的转动轴；sign 是数值增大时俯视的方向，1 顺时针，-1 逆时针 */
  rotary?: { axis: RotaryAxisId; sign: 1 | -1 };
};

/** 虚轴 1 没绑电机，不查速度和加减速度 */
export const isSpeedUnchecked = (object: ControlledObject | undefined, axis: VirtualAxisId): boolean =>
  axis === "v1" && object?.motorless === true;

/** 过渡时长、预设动作这些估算用的速度上限：没绑电机的虚轴 1 按 UNBOUND_V1_MAX_VELOCITY */
export const planningMaxSpeed = (
  object: ControlledObject | undefined,
  axis: VirtualAxisId,
): number | undefined =>
  isSpeedUnchecked(object, axis) ? UNBOUND_V1_MAX_VELOCITY : object?.maxSpeedByAxis?.[axis];

export type ProgramNode = (
  | ({ type: "sequence" } & ProgramEntryPlacement)
  | { type: "program" | "chapter"; entryId?: never; channelIndex?: never }
) & {
  id: string;
  name: string;
  children?: ProgramNode[];
  channelNotes?: string[];
  channelTransitions?: ChannelTransitionConfig[];
  /** 节目、章节或本次动作条目的备注。 */
  note?: string;
  /** sequence 节点：节目条目的推子槽运行选项，动作页改节目时原样带回 */
  runOptions?: ProgramItemRunOptions;
};

export const PIXELS_PER_SECOND = 16;
/**
 * 连续缩放：状态为 px/s（秒为单位）。
 * − 增大 px/s → 块变宽；+ 减小 px/s → 块变窄。
 * 刻度间隔由 computeNiceTimeTicks 自适应，不绑死档位。
 */
export const TIMELINE_PX_PER_SECOND_DEFAULT = 16;
export const TIMELINE_PX_PER_SECOND_MIN = 2;
export const TIMELINE_PX_PER_SECOND_MAX = 200;
export const TIMELINE_ZOOM_FACTOR = 1.25;

export const clampTimelinePxPerSecond = (value: number): number =>
  Math.min(
    TIMELINE_PX_PER_SECOND_MAX,
    Math.max(TIMELINE_PX_PER_SECOND_MIN, value),
  );

/** @deprecated 使用 timelinePxPerSecond；保留别名避免残留引用编译失败 */
export type TimelineZoom = number;

export const ACTION_BUILDER_SIDE_WIDTH = 188;
export const TRACK_LABEL_WIDTH = ACTION_BUILDER_SIDE_WIDTH;
/** 右列时间区左内边，保证 t=0 的游标/菱形/0 刻度完整可见 */
export const TIMELINE_PAD_LEFT = 8;
export const MIN_BLOCK_MS = 500;

export const TIME_STEP_MS = 100;

export const snapTimeMs = (ms: number): number =>
  Math.max(0, Math.round(ms / TIME_STEP_MS) * TIME_STEP_MS);

export const msToSeconds = (ms: number): number => ms / 1000;

export const secondsToMs = (seconds: number): number => snapTimeMs(seconds * 1000);

export const formatTime = (ms: number): string => msToSeconds(ms).toFixed(1);

/** 列表里的时长：秒，一位小数，带单位 */
export const formatDurationSeconds = (ms: number): string => `${formatTime(ms)} s`;

export const msToPx = (ms: number, pxPerSecond: number = PIXELS_PER_SECOND): number =>
  (ms / 1000) * pxPerSecond;

export const pxToMs = (px: number, pxPerSecond: number = PIXELS_PER_SECOND): number =>
  Math.round((px / pxPerSecond) * 1000);

export const findControlledObjectById = (
  objects: ControlledObject[],
  id: number,
): ControlledObject | undefined => objects.find((object) => object.id === id);

export const countSequenceBlocks = (sequence: { blocks: readonly unknown[] }): number =>
  sequence.blocks.length;

/** 让编辑中的节目树与工程写回保持一致，避免重排后又恢复已失效的过渡。 */
export const reconcileProgramTransitions = (programs: ProgramNode[]): ProgramNode[] => {
  const next = programs.map((program) => {
    const children = program.children;
    if (!children?.some((chapter) => chapter.channelTransitions)) return program;
    const chapters = children.map((chapter) =>
      chapter.channelTransitions
        ? reconcileChannelTransitions(chapter, (chapter.children ?? []).filter((item) => item.type === "sequence"))
        : chapter,
    );
    return chapters.every((chapter, index) => chapter === children[index]) ? program : { ...program, children: chapters };
  });
  return next.every((program, index) => program === programs[index]) ? programs : next;
};

/** 从节目树去掉对指定动作序列的引用，避免落盘时悬空 ref。 */
export const stripSequenceFromProgramTree = (
  programs: ProgramNode[],
  sequenceId: number,
): ProgramNode[] => {
  const dropId = String(sequenceId);
  const strip = (nodes: ProgramNode[]): ProgramNode[] => {
    let changed = false;
    const next: ProgramNode[] = [];
    for (const node of nodes) {
      if (node.type === "sequence" && node.id === dropId) {
        changed = true;
        continue;
      }
      if (!node.children || node.children.length === 0) {
        next.push(node);
        continue;
      }
      const children = strip(node.children);
      if (children === node.children) {
        next.push(node);
        continue;
      }
      changed = true;
      next.push({ ...node, children });
    }
    return changed ? next : nodes;
  };
  return reconcileProgramTransitions(strip(programs));
};

/** 节目树里引用该序列的节点改名，与动作序列库保持一致 */
export const renameSequenceInProgramTree = (
  programs: ProgramNode[],
  sequenceId: number,
  name: string,
): ProgramNode[] => {
  const targetId = String(sequenceId);
  const rename = (nodes: ProgramNode[]): ProgramNode[] => {
    let changed = false;
    const next = nodes.map((node) => {
      const children = node.children ? rename(node.children) : node.children;
      const renamed = node.type === "sequence" && node.id === targetId && node.name !== name;
      if (!renamed && children === node.children) return node;
      changed = true;
      return { ...node, ...(renamed ? { name } : {}), ...(children ? { children } : {}) };
    });
    return changed ? next : nodes;
  };
  return rename(programs);
};
