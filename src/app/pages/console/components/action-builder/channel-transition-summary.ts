import { useMemo } from "react";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { SequenceValidationContext } from "@/app/project/action-sequence/validate-sequence";
import { setupObjectToTimelineObject } from "@/app/project/motion-adapters";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import type { ProjectMotion, ProjectSetup } from "@/app/project/project-document-types";
import { sequenceValidationContextFromSetup } from "@/app/project/project-motion-readiness";
import { planChannelTransition } from "./channel-transition-plan";
import type { ControlledObject } from "./timeline/timeline-data";

/** 通道里的一条节目条目。reverse 是这一次编排的反向运行选项。 */
export type ChannelEntryRef = { entryId: string; sequenceId: number; reverse?: boolean };

/** 相邻两条之间的过渡。时长和问题与保存、按 C 运行时的规划和校验一致。 */
export type ChannelTransitionSummary = {
  fromEntryId: string;
  toEntryId: string;
  durationMs: number;
  /** 这一对有手动调整过的区间 */
  custom: boolean;
  /** 前后两条共同控制的模型，含首尾同位的 */
  objectCount: number;
  /** 只有后一条控制的模型，运行时从实位按默认速度接入，实际时长以现场位置为准 */
  onlyTo: number[];
  issue?: string;
  /** 来源序列已删除或为空，由条目本身的「待修复」提示 */
  unavailable?: boolean;
  /** 后一条是单帧，从设备现在的位置起步，没有过渡可编排 */
  toSingleFrame?: boolean;
};

type PairPlan = Pick<ChannelTransitionSummary, "durationMs" | "objectCount" | "onlyTo" | "issue">;

type SetupScope = {
  objectOf: (objectId: number) => ControlledObject | undefined;
  validation: SequenceValidationContext;
  pairs: WeakMap<ActionSequenceConfig, WeakMap<ActionSequenceConfig, Map<string, PairPlan>>>;
};

// 工程里的序列和搭建配置都整份替换，按对象身份缓存。换序、增删条目时只规划新出现的相邻对。
const scopes = new WeakMap<ProjectSetup, SetupScope>();
const libraries = new WeakMap<readonly ActionSequenceConfig[], Map<number, ActionSequenceConfig>>();

const scopeOf = (setup: ProjectSetup): SetupScope => {
  const cached = scopes.get(setup);
  if (cached) return cached;
  const objects = new Map<number, ControlledObject | undefined>();
  const scope: SetupScope = {
    objectOf: (objectId) => {
      if (!objects.has(objectId)) {
        const config = setup.controlledObjects.find((item) => item.id === objectId);
        objects.set(objectId, config && setupObjectToTimelineObject(config, setup.motors));
      }
      return objects.get(objectId);
    },
    validation: sequenceValidationContextFromSetup({ setup }),
    pairs: new WeakMap(),
  };
  scopes.set(setup, scope);
  return scope;
};

const libraryOf = (sequences: readonly ActionSequenceConfig[]) => {
  let library = libraries.get(sequences);
  if (!library) {
    library = new Map(sequences.map((item) => [item.id, item]));
    libraries.set(sequences, library);
  }
  return library;
};

const planPair = (
  scope: SetupScope,
  from: ActionSequenceConfig,
  to: ActionSequenceConfig,
  fromReverse: boolean,
  toReverse: boolean,
  config: ChannelTransitionConfig | undefined,
): PairPlan => {
  let byTarget = scope.pairs.get(from);
  if (!byTarget) scope.pairs.set(from, byTarget = new WeakMap());
  let byKey = byTarget.get(to);
  if (!byKey) byTarget.set(to, byKey = new Map());
  // 规划只用到时长和曲线，与条目 ID 无关。
  const key = `${Number(fromReverse)}${Number(toReverse)}${config ? JSON.stringify([config.durationMs, config.profilesByObject]) : ""}`;
  let plan = byKey.get(key);
  if (!plan) {
    try {
      const result = planChannelTransition({
        from, to, fromReverse, toReverse, config, objectOf: scope.objectOf, validation: scope.validation,
      });
      plan = {
        durationMs: result.durationMs,
        objectCount: result.objects.length,
        onlyTo: result.onlyTo,
        ...(result.issues[0] !== undefined && { issue: result.issues[0] }),
      };
    } catch {
      plan = { durationMs: 0, objectCount: 0, onlyTo: [], issue: "无法解析来源动作，请检查序列" };
    }
    byKey.set(key, plan);
  }
  return plan;
};

/** 按通道内的出场顺序，逐对计算相邻条目之间的过渡；configs 可以是已保存的，也可以是编辑中的。 */
export function summarizeChannelTransitions(
  source: { sequences: readonly ActionSequenceConfig[]; setup: ProjectSetup },
  channelIndex: number,
  entries: readonly ChannelEntryRef[],
  configs: readonly ChannelTransitionConfig[] | undefined,
): ChannelTransitionSummary[] {
  const scope = scopeOf(source.setup);
  const library = libraryOf(source.sequences);
  return entries.slice(1).map((to, index): ChannelTransitionSummary => {
    const from = entries[index]!;
    const config = configs?.find((item) =>
      item.channelIndex === channelIndex && item.fromEntryId === from.entryId && item.toEntryId === to.entryId);
    const pair = { fromEntryId: from.entryId, toEntryId: to.entryId, custom: Boolean(config) };
    const fromSource = library.get(from.sequenceId);
    const toSource = library.get(to.sequenceId);
    if (!fromSource?.blocks.length || !toSource?.blocks.length) {
      return { ...pair, durationMs: 0, objectCount: 0, onlyTo: [], unavailable: true };
    }
    if (isSingleFrame(toSource)) {
      return { ...pair, custom: false, durationMs: 0, objectCount: 0, onlyTo: [], toSingleFrame: true };
    }
    return { ...pair, ...planPair(scope, fromSource, toSource, Boolean(from.reverse), Boolean(to.reverse), config) };
  });
}

/** 只在条目组成变化时重算，渲染时新建的条目数组不会触发重新规划。 */
export function useChannelTransitionSummaries(
  document: { motion: Pick<ProjectMotion, "actionSequences">; setup: ProjectSetup } | null | undefined,
  channelIndex: number,
  entries: readonly ChannelEntryRef[] | null,
  configs: readonly ChannelTransitionConfig[] | undefined,
): ChannelTransitionSummary[] | null {
  const sequences = document?.motion.actionSequences;
  const setup = document?.setup;
  const key = entries?.map(({ entryId, sequenceId, reverse }) => `${entryId}:${sequenceId}:${Number(Boolean(reverse))}`).join("|");
  return useMemo(
    () => (sequences && setup && entries && entries.length > 1
      ? summarizeChannelTransitions({ sequences, setup }, channelIndex, entries, configs)
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- entries 按内容比较
    [sequences, setup, channelIndex, key, configs],
  );
}

export type ProgramTransitionIssue = { message: string };

const programIssues = new WeakMap<ProjectMotion, WeakMap<ProjectSetup, Map<string, ProgramTransitionIssue[]>>>();

/** 节目里所有不可用的通道过渡，并入节目的「待修复」，避免到演出按 C 时才发现。 */
export function getProgramTransitionIssues(
  document: { motion: ProjectMotion; setup: ProjectSetup },
  programId: string,
): ProgramTransitionIssue[] {
  const { motion, setup } = document;
  let bySetup = programIssues.get(motion);
  if (!bySetup) programIssues.set(motion, bySetup = new WeakMap());
  let byProgram = bySetup.get(setup);
  if (!byProgram) bySetup.set(setup, byProgram = new Map());
  const cached = byProgram.get(programId);
  if (cached) return cached;

  const issues: ProgramTransitionIssue[] = [];
  const program = motion.programs.find((item) => item.id === programId);
  for (const chapter of program?.chapters ?? []) {
    const channels = new Map<number, ChannelEntryRef[]>();
    for (const item of chapter.items) {
      const entries = channels.get(item.channelIndex) ?? [];
      entries.push({ entryId: item.entryId, sequenceId: item.refId, reverse: item.runOptions?.reverse });
      channels.set(item.channelIndex, entries);
    }
    for (const [channelIndex, entries] of [...channels].sort(([a], [b]) => a - b)) {
      const summaries = summarizeChannelTransitions(
        { sequences: motion.actionSequences, setup }, channelIndex, entries, chapter.channelTransitions,
      );
      summaries.forEach(({ issue }, index) => {
        if (issue) {
          issues.push({ message: `${chapter.name} · F${channelIndex + 1} 第 ${index + 1}→${index + 2} 条过渡：${issue}` });
        }
      });
    }
  }
  byProgram.set(programId, issues);
  return issues;
}
