import { resolveActionSequence, type ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { nearestImage } from "@/app/project/action-sequence/nearest-start";
import { pythonMod } from "@/app/project/action-sequence/algorithm-params";
import { sequenceShape } from "@/app/project/action-sequence/sequence-shape";
import { canSetTransitionDefaults } from "@/app/project/action-sequence/transition-defaults";
import type { ActionSequenceConfig, AxisMotionProfiles, KeyframePose } from "@/app/project/action-sequence/types";
import { validateActionSequence, type SequenceValidationContext } from "@/app/project/action-sequence/validate-sequence";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { profileFromRates, trapezoidRatesOf } from "./motion-profile/phase-rates";
import { referencePlan, referenceRates, type SegmentRampAxis } from "./motion-profile/segment-presets";
import { objectRateLimits } from "./right-panel/segment-retime";
import { TIME_STEP_MS, VIRTUAL_AXIS_IDS, type ControlledObject } from "./timeline/timeline-data";

type TransitionObject = {
  objectId: number;
  from: KeyframePose;
  to: KeyframePose;
  profiles: AxisMotionProfiles;
  /** 新增轴按实位过渡更久时，已编排轴仍在各自原定时间到位。 */
  durationByAxis?: Partial<Record<VirtualAxisId, number>>;
};

export type ChannelTransitionPlan = {
  durationMs: number;
  objects: TransitionObject[];
  /** 后一条才控制的物体或轴，编辑时没有起始位置，运行时从实位接入。 */
  onlyTo: number[];
  issues: string[];
  sequence: ActionSequenceConfig;
};

type PlanOptions = {
  to: ActionSequenceConfig;
  objectOf: (objectId: number) => ControlledObject | undefined;
  validation?: SequenceValidationContext;
  config?: ChannelTransitionConfig;
  /**
   * 结果写成动作序列时（双选两条序列生成过渡）转台按原角度走：序列里的角度不取模，
   * 只有运行时从实位接入（按 C）才换成最近的像走短弧。
   */
  literalRotation?: boolean;
};

type Ramp = SegmentRampAxis & { axis: VirtualAxisId; object: TransitionObject };

/** 提示里按模型名称呼，与总览、时间轴一致；没有名字时才用编号。 */
const modelSubject = (model: ControlledObject | undefined, objectId: number) =>
  model?.name ? `「${model.name}」` : `模型 ${objectId} `;

// 用现有「默认速度」参考时长和区间编辑器的变速时间取整规则。多个模型共享最晚到达时刻。
const defaultProfiles = (
  ramps: Ramp[], issues: string[], minimumMs: number, objectOf: PlanOptions["objectOf"],
): number => {
  let durationMs = minimumMs;
  for (const ramp of ramps) {
    const reference = referencePlan([ramp], "default");
    if (!reference) {
      const { objectId } = ramp.object;
      issues.push(`${modelSubject(objectOf(objectId), objectId)}缺少可用的默认速度或加减速度`);
      return 0;
    }
    durationMs = Math.max(durationMs, reference.durationMs);
  }
  // 阶段时间按 0.1 s 取整后可能略超默认值，按时间轴步长延后再取参考曲线。
  for (let step = 0; step <= 5; step++, durationMs += TIME_STEP_MS) {
    const fits = ramps.every(({ axis, distance, limits, object }) => {
      const rates = referenceRates(limits, "default")!;
      const profile = profileFromRates({
        distance, durationMs, acceleration: rates.acceleration, deceleration: rates.acceleration,
      });
      if (profile?.kind !== "trapezoid" || profile.params.accelMs + profile.params.decelMs >= durationMs) return false;
      const actual = trapezoidRatesOf(profile, distance, durationMs);
      if (!actual || actual.cruiseSpeed > rates.speed + 1e-8 ||
        Math.max(actual.acceleration, actual.deceleration) > rates.acceleration + 1e-8) return false;
      object.profiles[axis] = profile;
      return true;
    });
    if (fits) return durationMs;
  }
  issues.push("无法按默认参数安排过渡，请检查运动参数");
  return 0;
};

/** 临时端点仅用于预览、编辑与复用原有校验。不会写入序列库，也不包含源动作指令。 */
const endpointSequence = (objects: TransitionObject[], durationMs: number): ActionSequenceConfig => {
  const sequence: ActionSequenceConfig = {
    id: -1, name: "通道过渡", trajectoryMode: true, blocks: [], segments: [],
  };
  for (const { objectId, from, to, profiles, durationByAxis } of objects) {
    const fromRef = `from-${objectId}`;
    sequence.blocks.push({ id: fromRef, kind: "pose", atMs: 0, objectId, pose: from });
    if (!durationMs) continue;
    const ends = new Map<number, KeyframePose>();
    for (const axis of VIRTUAL_AXIS_IDS) {
      if (to[axis] === undefined) continue;
      const time = durationByAxis?.[axis] ?? durationMs;
      const pose = ends.get(time) ?? {};
      pose[axis] = to[axis];
      ends.set(time, pose);
    }
    for (const [atMs, pose] of ends) {
      const toRef = atMs === durationMs ? `to-${objectId}` : `to-${objectId}-${atMs}`;
      sequence.blocks.push({ id: toRef, kind: "pose", atMs, objectId, pose });
      sequence.segments.push({ fromRef, toRef, settings: { profiles } });
    }
  }
  return sequence;
};

/** 每次只看相邻两项，绝不从更早的引用推测缺失的起始位置。 */
export const planChannelPoses = (input: PlanOptions & {
  start: ReadonlyMap<number, KeyframePose>;
  target: ReadonlyMap<number, KeyframePose>;
  resolvedTo: ResolvedActionSequence;
  /** 运行时 start 已补齐实时位，仍按原端点区分新增轴和编排好的轴。 */
  programmedStart?: ReadonlyMap<number, KeyframePose>;
}): ChannelTransitionPlan => {
  const { config, objectOf, start, target, resolvedTo } = input;
  const objects: TransitionObject[] = [];
  const onlyTo: number[] = [];
  const issues: string[] = [];
  const ramps: Ramp[] = [];
  const wrappedObjects = new Set<number>();
  for (const [objectId, end] of target) {
    const model = objectOf(objectId);
    if (!model) {
      issues.push(`找不到模型 ${objectId}`);
      continue;
    }
    const axes = model.enabledAxes ?? VIRTUAL_AXIS_IDS;
    const source = start.get(objectId);
    const limits = objectRateLimits(model);
    const rates = input.to.transitionDefaultsByObject?.[objectId];
    if (rates && canSetTransitionDefaults(resolvedTo, { id: objectId, enabledVirtualAxes: axes })) {
      limits.v1 = { ...limits.v1, defaultSpeed: rates.speed, defaultAccel: rates.acceleration };
    }
    const object: TransitionObject = {
      objectId, from: {}, to: {},
      profiles: { v1: { kind: "idle" }, v2: { kind: "idle" }, v3: { kind: "idle" } },
    };
    for (const axis of axes) {
      let to = end[axis];
      if (to === undefined) continue;
      let from = source?.[axis];
      if (from === undefined) {
        if (!onlyTo.includes(objectId)) onlyTo.push(objectId);
        continue;
      }
      if (axis === "v1" && model.controlType === "continuousRotation" && !input.literalRotation) {
        const period = model.rotationPeriod;
        if (!period) {
          issues.push(`${modelSubject(model, objectId)}的旋转周期无效`);
          continue;
        }
        const range = model.rangeByAxis?.v1;
        const min = range?.min ?? 0;
        from = min + pythonMod(from - min, period);
        const image = nearestImage(from, to, period);
        if (range && (to < range.min || to > range.max || from > range.max)) {
          issues.push(`${modelSubject(model, objectId)}的过渡端点超出旋转行程`);
        } else if (range && (image < range.min || image > range.max)) {
          if (range.max - range.min < period) issues.push(`${modelSubject(model, objectId)}的过渡会越过旋转行程`);
          else wrappedObjects.add(objectId);
        }
        to = image;
      }
      object.from[axis] = from;
      object.to[axis] = to;
      if (from === to) continue;
      ramps.push({
        object, axis, distance: Math.abs(to - from), limits: limits[axis] ?? {},
        durationMs: 0, profile: { kind: "idle" },
      });
    }
    if (Object.keys(object.to).length) objects.push(object);
  }
  const programmed = input.programmedStart ?? start;
  const automatic = ramps.filter(({ object, axis }) => !config || programmed.get(object.objectId)?.[axis] === undefined);
  const minimumMs = config && automatic.length < ramps.length ? config.durationMs : 0;
  const durationMs = automatic.length ? defaultProfiles(automatic, issues, minimumMs, objectOf) : minimumMs;
  if (config) {
    for (const ramp of ramps) {
      if (automatic.includes(ramp)) continue;
      const { object, axis, distance, limits } = ramp;
      const subject = modelSubject(objectOf(object.objectId), object.objectId);
      const profile = config.profilesByObject[object.objectId]?.[axis];
      if (profile?.kind !== "trapezoid") {
        issues.push(`${subject}的过渡端点已变化，请重设区间`);
        continue;
      }
      object.profiles[axis] = profile;
      if (config.durationMs !== durationMs) {
        object.durationByAxis ??= {};
        object.durationByAxis[axis] = config.durationMs;
      }
      const rates = trapezoidRatesOf(profile, distance, config.durationMs);
      if (!rates || profile.params.accelMs + profile.params.decelMs >= config.durationMs ||
          rates.cruiseSpeed > (limits.maxSpeed ?? 0) + 1e-8 ||
          Math.max(rates.acceleration, rates.deceleration) > (limits.maxAccel ?? 0) + 1e-8) {
        issues.push(`${subject}的过渡时长或速度超出可用范围`);
      }
    }
  }
  const sequence = endpointSequence(objects, durationMs);
  if (input.validation && !issues.length && objects.length) {
    // 完整一圈的转台，端点已按原始角度核对行程。短弧预览的等价角度可能超出一圈。
    // 仅排除该端点的位置提示，区间速度、加速度及实轴校验仍按短弧进行。
    const wrappedEnds = new Set(sequence.blocks
      .filter((block) => block.kind === "pose" && block.atMs > 0 && block.pose.v1 !== undefined &&
        wrappedObjects.has(block.objectId))
      .map((block) => block.id));
    const issue = validateActionSequence(sequence, input.validation).find((entry) =>
      entry.severity === "error" &&
      !(entry.code === "limit-exceeded" && entry.blockId && wrappedEnds.has(entry.blockId)),
    );
    if (issue) issues.push(issue.message);
  }
  return { durationMs, objects, onlyTo, issues, sequence };
};

export const planChannelTransition = (input: PlanOptions & {
  from: ActionSequenceConfig;
  fromReverse?: boolean;
  toReverse?: boolean;
}): ChannelTransitionPlan => {
  const resolvedTo = resolveActionSequence(input.to);
  return planChannelPoses({
    ...input, resolvedTo,
    start: sequenceShape(resolveActionSequence(input.from), input.fromReverse ? "start" : "end"),
    target: sequenceShape(resolvedTo, input.toReverse ? "end" : "start"),
  });
};
