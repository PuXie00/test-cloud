import type { ReactNode } from "react";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { cn } from "@/app/components/ui/utils";
import { isAxisSet, withoutAxis } from "@/app/project/action-sequence/keyframe-pose";
import {
  uncontrolledAxesOf,
  type PoseJunctionKind,
  type ResolvedActionSequence,
} from "@/app/project/action-sequence/resolve-sequence";
import type { KeyframePose, PassSpeedMode, PoseBlock, TimelineBlock } from "@/app/project/action-sequence/types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import { resolveEnabledAxes } from "../motion-profile/motion-profile-status";
import { VIRTUAL_AXIS_IDS } from "../timeline/timeline-data";
import { useActionBuilder } from "../use-action-builder";
import { getVirtualAxisMeta } from "../virtual-axis-display";

const JUNCTION_LABEL: Record<PoseJunctionKind, string> = {
  auto: "自动",
  manual: "手填",
  edge: "起止停",
  reverse: "折返停",
  hold: "停留",
  "follow-prev": "跟前段",
  "follow-next": "跟后段",
};

/** 经过速度怎么定：自动、跟前段（前段末尾不变速，加加速用）、跟后段（后段开头不变速，减减速用） */
const PASS_SPEED_CHOICES: ReadonlyArray<{
  kind: PoseJunctionKind;
  mode: PassSpeedMode | null;
  text: string;
  title: string;
}> = [
  { kind: "auto", mode: null, text: "自动", title: "前后两段平均速度的调和平均" },
  { kind: "follow-prev", mode: "prev", text: "跟前段", title: "等于前一段的匀速：前段末尾不变速，后段从这个速度接着加速（加加速）" },
  { kind: "follow-next", mode: "next", text: "跟后段", title: "等于后一段的匀速：后段开头不变速，前段末尾减到这个速度（减减速）" },
];

type PassSpeeds = Partial<Record<VirtualAxisId, number>>;
type PassSpeedModes = Partial<Record<VirtualAxisId, PassSpeedMode>>;

/**
 * 只选一台时另外多出来的设置：每根轴设定还是经过、经过速度多少。
 * toggle 放在每根轴的标题旁边，speeds 单独一块
 */
export const usePoseAxisSettings = ({ resolved, block, singleFrame, onReplaceBlock }: {
  resolved: ResolvedActionSequence;
  block: PoseBlock | null;
  /** 单帧：前后没有别的位姿，不设定的轴停在原位 */
  singleFrame: boolean;
  onReplaceBlock: (block: TimelineBlock) => void;
}): { toggle: (axis: VirtualAxisId) => ReactNode; speeds: ReactNode } => {
  const { getTimelineObject, getLivePose } = useActionBuilder();
  if (!block) return { toggle: () => null, speeds: null };

  const { pose } = block;
  const object = getTimelineObject(block.objectId);
  const labelOf = (axis: VirtualAxisId) => getVirtualAxisMeta(axis, object?.controlType).label;
  const point = resolved.poses.find((item) => item.sourceBlockId === block.id);
  const uncontrolled = uncontrolledAxesOf(resolved, block.objectId);
  const enabledAxes = resolveEnabledAxes(object?.enabledAxes ?? []);
  const setCount = enabledAxes.filter((axis) => isAxisSet(pose, axis)).length;

  const save = (nextPose: KeyframePose, speeds: PassSpeeds, modes: PassSpeedModes) => {
    const passSpeeds: PassSpeeds = {};
    const passSpeedModes: PassSpeedModes = {};
    for (const axis of VIRTUAL_AXIS_IDS) {
      if (!isAxisSet(nextPose, axis)) continue;
      if (modes[axis] !== undefined) passSpeedModes[axis] = modes[axis];
      else if (speeds[axis] !== undefined) passSpeeds[axis] = speeds[axis];
    }
    const { passSpeeds: _speeds, passSpeedModes: _modes, ...rest } = block;
    onReplaceBlock({
      ...rest,
      pose: nextPose,
      ...(Object.keys(passSpeeds).length > 0 ? { passSpeeds } : {}),
      ...(Object.keys(passSpeedModes).length > 0 ? { passSpeedModes } : {}),
    });
  };
  const speeds = block.passSpeeds ?? {};
  const modes = block.passSpeedModes ?? {};

  const togglePass = (axis: VirtualAxisId) => {
    if (isAxisSet(pose, axis)) {
      if (setCount > 1) save(withoutAxis(pose, axis), speeds, modes);
      return;
    }
    // 重新设定时取这一帧的经过值，轨迹位置不跳；序列原本不控制的轴取实时位置
    const through = point?.pose[axis] ?? 0;
    const value = uncontrolled.includes(axis) ? (getLivePose?.(block.objectId)?.[axis] ?? through) : through;
    save({ ...pose, [axis]: roundProjectCoordinate(value) }, speeds, modes);
  };

  const toggle = (axis: VirtualAxisId) => {
    const passing = !isAxisSet(pose, axis);
    const onlySet = !passing && setCount <= 1;
    const text = singleFrame ? "不动" : "经过";
    return (
      <button
        type="button"
        aria-label={`${labelOf(axis)} ${text}`}
        aria-pressed={passing}
        disabled={onlySet}
        title={
          onlySet
            ? "至少设定一个轴"
            : singleFrame
              ? "不设定：这根轴停在原位"
              : "不设定：这一帧不停，按前后设定值之间的曲线经过"
        }
        onClick={() => togglePass(axis)}
        className={cn(
          "h-6 shrink-0 rounded-sm px-2 text-body-sm focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40 any-pointer-coarse:h-10",
          passing ? "bg-primary font-semibold text-primary-foreground" : "bg-input-background text-foreground hover:bg-accent",
        )}
      >
        {text}
      </button>
    );
  };

  /** 填了数值就是手填；选自动、跟前段、跟后段时手填的数值去掉 */
  const setSpeed = (axis: VirtualAxisId, speed: number | null, mode: PassSpeedMode | null = null) => {
    const { [axis]: _speed, ...otherSpeeds } = speeds;
    const { [axis]: _mode, ...otherModes } = modes;
    save(
      pose,
      speed === null ? otherSpeeds : { ...otherSpeeds, [axis]: roundProjectCoordinate(Math.max(0, speed)) },
      mode === null ? otherModes : { ...otherModes, [axis]: mode },
    );
  };

  const junctions = singleFrame ? {} : point?.junctions ?? {};
  const speedAxes = enabledAxes.filter((axis) => isAxisSet(pose, axis) && junctions[axis]);
  const freeAxes = singleFrame ? [] : enabledAxes.filter((axis) => uncontrolled.includes(axis));
  return {
    toggle,
    speeds:
      speedAxes.length === 0 && freeAxes.length === 0 ? null : (
        <div className="mb-2 space-y-1.5 rounded-md bg-muted p-3">
          {speedAxes.length > 0 ? <p className="text-body-sm text-muted-foreground">经过速度（0 即停在这一帧）</p> : null}
          {speedAxes.map((axis) => {
            const junction = junctions[axis]!;
            const label = labelOf(axis);
            // 必须停的（起止、折返、前后不动）不能改；其余可手填，或选自动、跟前段、跟后段
            const editable = !["edge", "reverse", "hold"].includes(junction.kind);
            const status =
              junction.kind === "manual" ? (junction.speed === 0 ? "停" : "手填") : editable ? null : JUNCTION_LABEL[junction.kind];
            return (
              <div key={axis} role="group" aria-label={`${label} 经过速度设置`} className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="w-12 shrink-0 text-body-sm text-foreground">{label}</span>
                  <div className="min-w-0 flex-1">
                    <UnitAwareNumericInput
                      aria-label={`${label} 经过速度`}
                      value={roundProjectCoordinate(junction.speed)}
                      unit={`${getVirtualAxisMeta(axis, object?.controlType).unit}/s`}
                      min={0}
                      step={1}
                      precision={1}
                      disabled={!editable}
                      onCommit={(value) => setSpeed(axis, value)}
                      className="w-full border border-border"
                    />
                  </div>
                  {status ? <span className="w-12 shrink-0 text-body-sm text-muted-foreground">{status}</span> : null}
                </div>
                {editable ? (
                  <div role="group" aria-label={`${label} 经过速度怎么定`} className="ml-14 flex gap-1">
                    {PASS_SPEED_CHOICES.map((choice) => {
                      const pressed = junction.kind === choice.kind;
                      return (
                        <button
                          key={choice.kind}
                          type="button"
                          aria-pressed={pressed}
                          aria-label={choice.mode === null ? `${label} 经过速度改回自动` : `${label} 经过速度${choice.text}`}
                          title={choice.title}
                          onClick={() => {
                            if (!pressed) setSpeed(axis, null, choice.mode);
                          }}
                          className={cn(
                            "h-7 flex-1 rounded-md px-1.5 text-body-sm any-pointer-coarse:h-10",
                            pressed
                              ? "bg-accent font-semibold text-primary"
                              : "border border-border text-foreground hover:bg-accent",
                          )}
                        >
                          {choice.text}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
          {freeAxes.length > 0 ? (
            <p className="text-body-sm text-muted-foreground">
              {freeAxes.map(labelOf).join("、")} 在所有位姿上都不设定，这条序列不控制它，停在原位
            </p>
          ) : null}
        </div>
      ),
  };
};
