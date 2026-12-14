import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { clampNumeric } from "@/app/components/ics/numeric-input-utils";
import { TabBar } from "@/app/components/ics/tab-bar";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { cn } from "@/app/components/ui/utils";
import { instructionBlockTitle } from "@/app/project/action-sequence/instruction-registry";
import { isAxisSet, withoutAxis } from "@/app/project/action-sequence/keyframe-pose";
import { formatRepairItems } from "@/app/project/action-sequence/preset-repair";
import {
  uncontrolledAxesOf,
  type PoseJunction,
  type PoseJunctionKind,
  type ResolvedActionSequence,
  type ResolvedMotionSegment,
} from "@/app/project/action-sequence/resolve-sequence";
import type {
  ActionSequenceConfig,
  KeyframePose,
  ModelPose,
  MotionSegmentSettings,
  PassSpeedMode,
  PoseBlock,
  TimelineBlock,
  TimelineMarker,
} from "@/app/project/action-sequence/types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { RelativeAxisRow } from "../../relative-axis-row";
import { resolveEnabledAxes } from "../motion-profile/motion-profile-status";
import { EmptySelectionState } from "./empty-selection-state";
import { MultiSegmentEditor } from "./multi-segment-editor";
import { PoseAlignTools, SegmentAlignTools } from "./segment-align-tools";
import { PresetBlockFields, presetBlockTitle } from "./preset-block-panel";
import { RepairBand } from "./repair-band";
import { SegmentStatusBadge, segmentStatusOf } from "./segment-editor";
import { SegmentPanel } from "./segment-panel";
import { TransitionDefaultsFields } from "./transition-defaults-fields";
import {
  lookupSequenceSelection,
  segmentEndpointBlockIds,
  type SelectionFocus,
  type SequenceSelection,
} from "../sequence-selection";
import type { PoseAxisWrite } from "../sequence-ops";
import type { PosePreview } from "../action-builder-context-types";
import {
  VIRTUAL_AXIS_IDS,
  formatTime,
  msToSeconds,
  secondsToMs,
  snapTimeMs,
} from "../timeline/timeline-data";
import { clampMarkerName } from "../marker-ops";
import { useActionBuilder } from "../use-action-builder";
import { getVirtualAxisCanonicalUnit } from "../virtual-axis-display";
import {
  AXIS_MODE_TABS,
  intersectAxisRange,
  virtualAxisLabel,
  virtualAxisStep,
  type AxisEditMode,
} from "../virtual-axis-edit";
import { VirtualAxisRow } from "../virtual-axis-row";
import type { VirtualAxisId } from "@/app/project/project-document-types";

export type SequencePropertiesPanelProps = {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  selection: SequenceSelection;
  onReplaceBlock: (block: TimelineBlock) => void;
  onUpdateSegment: (
    fromRef: string,
    toRef: string,
    settings: MotionSegmentSettings,
  ) => void;
  onDeleteBlock: (blockId: string | string[]) => void;
};

/**
 * 返回：清空时间轴上选中的动作块（或标记），物体选中保留，
 * 选着物体时就回到「新建位姿、指令、预设」。
 */
const BackToAddButton = () => {
  const { handleSelectionChange, posePreview, clearPosePreview, channelTransitionDraft } = useActionBuilder();
  if (!handleSelectionChange || channelTransitionDraft) return null;
  return (
    <button
      type="button"
      aria-label="返回"
      title={posePreview ? "返回试调前的属性" : "取消选中的动作块，回到添加位姿、指令"}
      onClick={posePreview ? clearPosePreview : () => handleSelectionChange(null)}
      className="-ml-1.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <ChevronLeft className="h-4 w-4" aria-hidden />
    </button>
  );
};

const PropertiesShell = ({
  title,
  children,
  onDelete,
  plain = false,
  headerStatus,
  actions,
}: {
  title: string;
  children: ReactNode;
  onDelete?: () => void;
  plain?: boolean;
  headerStatus?: ReactNode;
  /** 删除按钮上方的其它操作，如拆解预设 */
  actions?: ReactNode;
}) => (
  <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex h-9 shrink-0 items-center justify-between gap-2 bg-muted px-3">
      <div className="flex min-w-0 items-center gap-1">
        <BackToAddButton />
        <h2 className="truncate text-label-caps text-foreground">{title}</h2>
      </div>
      {headerStatus}
    </div>
    <div
      className={cn(
        "custom-scrollbar min-h-0 flex-1 overflow-y-auto bg-background",
        plain ? "p-2" : "p-4",
      )}
    >
      <div className={cn(!plain && "rounded-md bg-muted p-4")}>
        {children}
        {actions || onDelete ? (
          <div className="mt-4 flex flex-col gap-2">
            {actions}
            {onDelete ? (
              <button
                data-guide="console-action-block-delete"
                type="button"
                onClick={onDelete}
                className="inline-flex h-9 w-full items-center justify-center rounded-md bg-destructive text-body-sm font-semibold text-destructive-foreground hover:bg-destructive/90"
              >
                删除
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  </div>
);

/** 拆解预设：换成各物体的关键点位姿 */
const ExplodePresetsButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="inline-flex h-9 w-full items-center justify-center rounded-md border border-border text-body-sm font-semibold text-foreground hover:bg-accent"
  >
    {label}
  </button>
);

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="mb-3">
    <p className="mb-1 text-body-sm text-muted-foreground">{label}</p>
    {children}
  </div>
);

const poseSelectionKey = (poses: readonly PoseBlock[]): string =>
  poses.map((block) => `${block.id}:${block.pose.v1},${block.pose.v2},${block.pose.v3}`).join("|");

const AxisToggle = ({
  label,
  pressed,
  disabled,
  title,
  children,
  onClick,
}: {
  label: string;
  pressed: boolean;
  disabled?: boolean;
  title: string;
  children: ReactNode;
  onClick: () => void;
}) => (
  <button
    type="button"
    aria-label={label}
    aria-pressed={pressed}
    disabled={disabled}
    title={title}
    onClick={onClick}
    className={cn(
      "h-8 shrink-0 rounded-md px-2 text-body-sm disabled:cursor-not-allowed disabled:opacity-50",
      pressed
        ? "bg-primary font-semibold text-primary-foreground"
        : "border border-border text-foreground hover:bg-accent",
    )}
  >
    {children}
  </button>
);

type PassSpeeds = Partial<Record<VirtualAxisId, number>>;
type PassSpeedModes = Partial<Record<VirtualAxisId, PassSpeedMode>>;

type PoseAxesChange = { pose: KeyframePose; passSpeeds: PassSpeeds; passSpeedModes: PassSpeedModes };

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

const previewValuesForPose = (preview: PosePreview | null | undefined, block: PoseBlock) =>
  preview && snapTimeMs(preview.atMs) === block.atMs &&
  (preview.activeObjectIds === undefined || preview.activeObjectIds.includes(block.objectId))
    ? preview.values.get(block.objectId)
    : undefined;

const PoseAxesEditor = ({
  pose,
  previewValues,
  passSpeeds,
  passSpeedModes,
  passThrough,
  junctions,
  uncontrolledAxes,
  objectId,
  onChange,
}: {
  pose: KeyframePose;
  previewValues?: KeyframePose;
  passSpeeds: PassSpeeds;
  passSpeedModes: PassSpeedModes;
  /** 解析后的位姿：不设定的轴取这一帧的经过值 */
  passThrough: ModelPose | undefined;
  /** 各设定轴在这一帧的经过速度及原因 */
  junctions: Partial<Record<VirtualAxisId, PoseJunction>>;
  /** 该物体在所有位姿上都不设定的轴：序列不控制，没有经过值 */
  uncontrolledAxes: readonly VirtualAxisId[];
  objectId: number;
  onChange: (change: PoseAxesChange) => void;
}) => {
  const { getTimelineObject, getLivePose, handlePreviewPoseAxisWrite } = useActionBuilder();
  const display = useSessionDisplayLengthUnit();
  const object = getTimelineObject(objectId);
  const [mode, setMode] = useState<AxisEditMode>("abs");
  const editingPreview = Boolean(previewValues);
  const shown: ModelPose = {
    v1: previewValues?.v1 ?? pose.v1 ?? passThrough?.v1 ?? 0,
    v2: previewValues?.v2 ?? pose.v2 ?? passThrough?.v2 ?? 0,
    v3: previewValues?.v3 ?? pose.v3 ?? passThrough?.v3 ?? 0,
  };
  const [drafts, setDrafts] = useState<ModelPose>(shown);

  useEffect(() => {
    if (mode === "abs" && !editingPreview) setDrafts({ v1: shown.v1, v2: shown.v2, v3: shown.v3 });
  }, [editingPreview, mode, shown.v1, shown.v2, shown.v3]);

  const handleModeChange = (next: AxisEditMode) => {
    setMode(next);
  };

  const enabledAxes = resolveEnabledAxes(object?.enabledAxes ?? []);
  const setCount = enabledAxes.filter((axis) => isAxisSet(pose, axis)).length;
  const emit = (
    nextPose: KeyframePose,
    nextSpeeds: PassSpeeds = passSpeeds,
    nextModes: PassSpeedModes = passSpeedModes,
  ) => {
    const kept: PassSpeeds = {};
    const keptModes: PassSpeedModes = {};
    for (const axis of VIRTUAL_AXIS_IDS) {
      if (!isAxisSet(nextPose, axis)) continue;
      const speed = nextSpeeds[axis];
      const mode = nextModes[axis];
      if (mode !== undefined) keptModes[axis] = mode;
      else if (speed !== undefined) kept[axis] = speed;
    }
    onChange({ pose: nextPose, passSpeeds: kept, passSpeedModes: keptModes });
  };

  const handleDraftChange = (axis: VirtualAxisId, value: number) => {
    if (previewValues) {
      handlePreviewPoseAxisWrite({ mode: "abs", axis, value });
      return;
    }
    setDrafts((current) => ({ ...current, [axis]: value }));
  };

  const handleCommit = (axis: VirtualAxisId, value: number) => {
    if (previewValues) {
      handlePreviewPoseAxisWrite({ mode, axis, value });
      return;
    }
    const current = pose[axis];
    if (current === undefined) return;
    const range = object?.rangeByAxis?.[axis];
    const nextValue = mode === "rel" ? roundProjectCoordinate(current + value) : value;
    const clamped = clampNumeric(nextValue, range?.min, range?.max);
    if (mode === "abs") setDrafts((drafts) => ({ ...drafts, [axis]: clamped }));
    if (clamped === current) return;
    emit({ ...pose, [axis]: clamped });
  };

  const handleTogglePassThrough = (axis: VirtualAxisId) => {
    if (isAxisSet(pose, axis)) {
      if (setCount <= 1) return;
      emit(withoutAxis(pose, axis));
      return;
    }
    // 重新设定时取这一帧的经过值，轨迹位置不跳；序列原本不控制的轴取实时位置
    const value = uncontrolledAxes.includes(axis)
      ? (getLivePose?.(objectId)?.[axis] ?? shown[axis])
      : shown[axis];
    emit({ ...pose, [axis]: roundProjectCoordinate(value) });
  };

  /** 填了数值就是手填（跟前段 / 跟后段去掉） */
  const handlePassSpeedCommit = (axis: VirtualAxisId, value: number) => {
    const modes = { ...passSpeedModes };
    delete modes[axis];
    emit(pose, { ...passSpeeds, [axis]: roundProjectCoordinate(Math.max(0, value)) }, modes);
  };

  /** 自动（mode 为 null）、跟前段、跟后段：手填的数值去掉 */
  const handlePassSpeedChoice = (axis: VirtualAxisId, mode: PassSpeedMode | null) => {
    const speeds = { ...passSpeeds };
    delete speeds[axis];
    const modes = { ...passSpeedModes };
    if (mode === null) delete modes[axis];
    else modes[axis] = mode;
    emit(pose, speeds, modes);
  };

  const passingAxes = enabledAxes.filter(
    (axis) => !isAxisSet(pose, axis) && !uncontrolledAxes.includes(axis),
  );
  const freeAxes = enabledAxes.filter((axis) => uncontrolledAxes.includes(axis));
  const speedAxes = enabledAxes.filter((axis) => isAxisSet(pose, axis) && junctions[axis]);

  return (
    <div className="mb-3 space-y-2">
      <div className="flex justify-center">
        <TabBar
          tabs={AXIS_MODE_TABS}
          active={mode}
          onChange={handleModeChange}
          className="h-7 w-44 border-b-0 bg-transparent"
        />
      </div>
      {enabledAxes.map((axis) => {
        const range = object?.rangeByAxis?.[axis];
        const passing = !isAxisSet(pose, axis);
        const hasPreview = previewValues?.[axis] !== undefined;
        const onlySet = !passing && setCount <= 1;
        const label = virtualAxisLabel(axis);
        const unit = getVirtualAxisCanonicalUnit(axis, object?.controlType);
        return (
          <div key={axis} className={cn("flex gap-2", mode === "rel" ? "items-start" : "items-center")}>
            <div className="min-w-0 flex-1">
              {mode === "rel" ? (
                <RelativeAxisRow
                  key={display}
                  label={label}
                  unit={unit}
                  step={virtualAxisStep(axis)}
                  disabled={passing && !hasPreview}
                  resetOnCommit
                  onCommit={(value) => handleCommit(axis, value)}
                />
              ) : (
                <VirtualAxisRow
                  axis={axis}
                  value={previewValues ? shown[axis] : drafts[axis]}
                  mixed={uncontrolledAxes.includes(axis) && !hasPreview}
                  unit={unit}
                  min={range?.min}
                  max={range?.max}
                  disabled={passing && !hasPreview}
                  onChange={(value) => handleDraftChange(axis, value)}
                  onCommit={previewValues ? undefined : (value) => handleCommit(axis, value)}
                />
              )}
            </div>
            <AxisToggle
              label={`${label} 经过`}
              pressed={passing}
              disabled={onlySet}
              title={onlySet ? "至少设定一个轴" : "不设定：这一帧不停，按前后设定值之间的曲线经过"}
              onClick={() => handleTogglePassThrough(axis)}
            >
              经过
            </AxisToggle>
          </div>
        );
      })}
      {passingAxes.length > 0 ? (
        <p className="text-body-sm text-muted-foreground">
          经过的轴这一帧不停，显示的是按前后设定值算出的位置
        </p>
      ) : null}
      {freeAxes.length > 0 ? (
        <p className="text-body-sm text-muted-foreground">
          {freeAxes.map(virtualAxisLabel).join("、")} 在所有位姿上都不设定，这条序列不控制它，停在原位
        </p>
      ) : null}
      {speedAxes.length > 0 ? (
        <div className="space-y-1.5 pt-1">
          <p className="text-body-sm text-muted-foreground">经过速度（0 即停在这一帧）</p>
          {speedAxes.map((axis) => {
            const junction = junctions[axis]!;
            const label = virtualAxisLabel(axis);
            // 必须停的（起止、折返、前后不动）不能改；其余可手填，或选自动、跟前段、跟后段
            const editable = !["edge", "reverse", "hold"].includes(junction.kind);
            const status =
              junction.kind === "manual"
                ? junction.speed === 0
                  ? "停"
                  : "手填"
                : editable
                  ? null
                  : JUNCTION_LABEL[junction.kind];
            return (
              <div key={axis} role="group" aria-label={`${label} 经过速度设置`} className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="w-12 shrink-0 text-body-sm text-foreground">{label}</span>
                  <div className="min-w-0 flex-1">
                    <UnitAwareNumericInput
                      aria-label={`${label} 经过速度`}
                      value={roundProjectCoordinate(junction.speed)}
                      unit={`${getVirtualAxisCanonicalUnit(axis, object?.controlType)}/s`}
                      min={0}
                      step={1}
                      precision={1}
                      disabled={!editable}
                      onCommit={(value) => handlePassSpeedCommit(axis, value)}
                      className="w-full border-border border"
                    />
                  </div>
                  {status ? (
                    <span className="w-12 shrink-0 text-body-sm text-muted-foreground">{status}</span>
                  ) : null}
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
                            if (!pressed) handlePassSpeedChoice(axis, choice.mode);
                          }}
                          className={cn(
                            "h-7 flex-1 rounded-md px-1.5 text-body-sm",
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
        </div>
      ) : null}
    </div>
  );
};

/** 一个位姿的编辑：待修复提示、各轴（绝对 / 相对、经过、经过速度）和到达时间 */
const PoseBlockFields = ({
  block,
  resolved,
  onReplaceBlock,
}: {
  block: PoseBlock;
  resolved: ResolvedActionSequence;
  onReplaceBlock: (block: TimelineBlock) => void;
}) => {
  const { getTimelineObject, sequenceIssues, posePreview } = useActionBuilder();
  const resolvedPoint = resolved.poses.find((point) => point.sourceBlockId === block.id);
  return (
    <>
      <RepairBand
        items={formatRepairItems(sequenceIssues ?? [], { blockId: block.id }, {
          objectName: (id) => getTimelineObject(id)?.name,
        })}
      />
      <PoseAxesEditor
        key={block.id}
        pose={block.pose}
        previewValues={previewValuesForPose(posePreview, block)}
        passSpeeds={block.passSpeeds ?? {}}
        passSpeedModes={block.passSpeedModes ?? {}}
        passThrough={resolvedPoint?.pose}
        junctions={resolvedPoint?.junctions ?? {}}
        uncontrolledAxes={uncontrolledAxesOf(resolved, block.objectId)}
        objectId={block.objectId}
        onChange={({ pose, passSpeeds, passSpeedModes }) => {
          const { passSpeeds: _previous, passSpeedModes: _previousModes, ...rest } = block;
          onReplaceBlock({
            ...rest,
            pose,
            ...(Object.keys(passSpeeds).length > 0 ? { passSpeeds } : {}),
            ...(Object.keys(passSpeedModes).length > 0 ? { passSpeedModes } : {}),
          });
        }}
      />
      <Field label="时刻">
        <UnitAwareNumericInput
          aria-label="到达时间"
          value={msToSeconds(block.atMs)}
          unit="s"
          step={0.1}
          precision={1}
          min={0}
          onChange={(seconds) => onReplaceBlock({ ...block, atMs: secondsToMs(seconds) })}
        />
      </Field>
    </>
  );
};

const MultiPoseAxesEditor = ({ poses }: { poses: PoseBlock[] }) => {
  const { getTimelineObject, handleApplyPoseAxisWrite, posePreview, handlePreviewPoseAxisWrite } = useActionBuilder();
  const display = useSessionDisplayLengthUnit();
  const [mode, setMode] = useState<AxisEditMode>("abs");
  const [absDrafts, setAbsDrafts] = useState<Partial<ModelPose>>({});

  const participants = poses.map((block) => {
    const object = getTimelineObject(block.objectId);
    return {
      block,
      object,
      previewValues: previewValuesForPose(posePreview, block),
      enabledAxes: resolveEnabledAxes(object?.enabledAxes ?? []),
    };
  });
  const editingPreview = participants.every(({ previewValues }) => previewValues !== undefined);
  const unionAxes = VIRTUAL_AXIS_IDS.filter((axis) =>
    participants.some((item) => item.enabledAxes.includes(axis)),
  );
  const blockIds = poses.map((block) => block.id);
  const relativeInputKey = `${blockIds.join(",")}:${display}`;
  const selectionKey = poseSelectionKey(poses);
  const posesRef = useRef(poses);
  posesRef.current = poses;

  useEffect(() => {
    if (mode === "rel") return;
    const currentPoses = posesRef.current;
    const next: Partial<ModelPose> = {};
    for (const axis of VIRTUAL_AXIS_IDS) {
      const values = currentPoses
        .filter((block) => {
          const object = getTimelineObject(block.objectId);
          return resolveEnabledAxes(object?.enabledAxes ?? []).includes(axis);
        })
        .map((block) => block.pose[axis]);
      const shared = values[0];
      if (shared !== undefined && values.every((value) => value === shared)) {
        next[axis] = shared;
      }
    }
    setAbsDrafts(next);
  }, [getTimelineObject, mode, selectionKey]);

  const handleModeChange = (next: AxisEditMode) => {
    setMode(next);
  };

  const handleApply = (axis: VirtualAxisId, value: number) => {
    const write: PoseAxisWrite = { mode, axis, value };
    if (editingPreview) {
      handlePreviewPoseAxisWrite(write);
      return;
    }
    if (mode === "abs") {
      setAbsDrafts((current) => ({ ...current, [axis]: value }));
    }
    handleApplyPoseAxisWrite(blockIds, write);
  };

  return (
    <div className="mb-3 space-y-2">
      <div className="flex justify-center">
        <TabBar
          tabs={AXIS_MODE_TABS}
          active={mode}
          onChange={handleModeChange}
          className="h-7 w-44 border-b-0 bg-transparent"
        />
      </div>
      {unionAxes.map((axis) => {
        const writable = participants.filter((item) => item.enabledAxes.includes(axis));
        const values = writable.map((item) => editingPreview
          ? item.previewValues?.[axis] ?? item.block.pose[axis]
          : item.block.pose[axis]);
        const units = writable.map((item) =>
          getVirtualAxisCanonicalUnit(axis, item.object?.controlType),
        );
        const unit =
          units[0] !== undefined && units.every((item) => item === units[0]) ? units[0] : undefined;
        if (mode === "rel") {
          return (
            <RelativeAxisRow
              key={`${axis}:${relativeInputKey}`}
              label={virtualAxisLabel(axis)}
              unit={unit}
              step={virtualAxisStep(axis)}
              disabled={values.every((value) => value === undefined)}
              resetOnCommit
              onCommit={(next) => handleApply(axis, next)}
            />
          );
        }
        const shared = values[0];
        const draft = editingPreview ? undefined : absDrafts[axis];
        const mixed =
          (shared === undefined || values.some((value) => value !== shared)) &&
          draft === undefined;
        const range = intersectAxisRange(
          writable.flatMap((item) => {
            const next = item.object?.rangeByAxis?.[axis];
            return next === undefined ? [] : [next];
          }),
        );
        return (
          <VirtualAxisRow
            key={axis}
            axis={axis}
            value={draft ?? shared ?? 0}
            mixed={mixed}
            unit={unit}
            min={range.min}
            max={range.max}
            onChange={editingPreview
              ? (next) => handleApply(axis, next)
              : (next) => setAbsDrafts((current) => ({ ...current, [axis]: next }))}
            onCommit={editingPreview ? undefined : (next) => handleApply(axis, next)}
          />
        );
      })}
    </div>
  );
};

type MultiTab = "segments" | "poses";

const OTHER_KIND_LABEL: Record<Exclude<TimelineBlock["kind"], "pose">, string> = {
  instruction: "指令",
  "static-preset": "静态预设",
  "dynamic-preset": "动态预设",
  "sequence-ref": "引用序列",
};

/** 多选里不能批量改的块：只报数量 */
const otherKindsSummary = (blocks: readonly TimelineBlock[]): string | null => {
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (block.kind === "pose") continue;
    const label = OTHER_KIND_LABEL[block.kind];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const parts = [...counts].map(([label, count]) => `${label} ${count} 个`);
  return `另有 ${parts.join("、")}，多选时不能修改`;
};

/**
 * 多选：按种类分页签。两端都选中的运动区间是一类（点区间进来先显示它），位姿是一类；
 * 其它块只报数量。
 */
const MultiSelectionProperties = ({
  sequence,
  resolved,
  blocks,
  segments,
  focus,
  onReplaceBlock,
  onUpdateSegment,
  onDeleteBlock,
}: {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  blocks: TimelineBlock[];
  segments: ResolvedMotionSegment[];
  focus?: SelectionFocus;
  onReplaceBlock: (block: TimelineBlock) => void;
  onUpdateSegment: SequencePropertiesPanelProps["onUpdateSegment"];
  onDeleteBlock: (blockId: string | string[]) => void;
}) => {
  const { getTimelineObject, handleExplodePresets } = useActionBuilder();
  const poseBlocks = blocks.filter((block): block is PoseBlock => block.kind === "pose");
  const onePosePerObject =
    poseBlocks.length > 0 &&
    new Set(poseBlocks.map((block) => block.objectId)).size === poseBlocks.length;
  const presetIds = blocks
    .filter((block) => block.kind === "static-preset" || block.kind === "dynamic-preset")
    .map((block) => block.id);
  const explodeAction =
    presetIds.length > 0 ? (
      <ExplodePresetsButton
        label={`拆解所选预设（${presetIds.length}）`}
        onClick={() => handleExplodePresets(presetIds)}
      />
    ) : undefined;
  const tabs: Array<{ id: MultiTab; label: string }> = [
    ...(segments.length > 0
      ? [{ id: "segments" as const, label: `运动区间（${segments.length}）` }]
      : []),
    ...(poseBlocks.length > 0 ? [{ id: "poses" as const, label: `位姿（${poseBlocks.length}）` }] : []),
  ];
  const defaultTab: MultiTab | undefined =
    focus === "segments" && segments.length > 0
      ? "segments"
      : poseBlocks.length > 0
        ? "poses"
        : tabs[0]?.id;
  // 手动切的页签只对这一次选中有效；换了选中回到默认（点区间进来是运动区间，框选是位姿）
  const selectionKey = `${focus ?? ""}:${blocks.map((block) => block.id).join("|")}`;
  const [picked, setPicked] = useState<{ key: string; tab: MultiTab } | null>(null);
  const pickedTab = picked?.key === selectionKey ? picked.tab : undefined;
  const tab = tabs.some((item) => item.id === pickedTab) ? pickedTab : defaultTab;
  const setPickedTab = (next: MultiTab) => setPicked({ key: selectionKey, tab: next });
  const handleDeleteSelected = () => onDeleteBlock(blocks.map((block) => block.id));
  const others = otherKindsSummary(blocks);

  // 只选了一个运动区间（选中的正好是它两端的块）：两端的值和曲线放在一起改，不分页签
  const lone = segments.length === 1 ? segments[0] : undefined;
  const loneEnds = lone ? segmentEndpointBlockIds(resolved, lone) : [];
  if (
    lone &&
    loneEnds.length === blocks.length &&
    blocks.every((block) => loneEnds.includes(block.id))
  ) {
    return (
      <PropertiesShell
        title="运动区间"
        plain
        headerStatus={
          <SegmentStatusBadge status={segmentStatusOf(lone, getTimelineObject(lone.objectId))} />
        }
        onDelete={handleDeleteSelected}
        actions={explodeAction}
      >
        <SegmentPanel
          key={lone.key}
          sequence={sequence}
          resolved={resolved}
          segment={lone}
          onReplaceBlock={onReplaceBlock}
          onUpdateSegment={onUpdateSegment}
        />
      </PropertiesShell>
    );
  }

  if (tab === undefined) {
    return (
      <PropertiesShell title="多选" onDelete={handleDeleteSelected} actions={explodeAction}>
        <p className="text-body-sm text-muted-foreground">已选 {blocks.length} 项</p>
      </PropertiesShell>
    );
  }

  const tabBar =
    tabs.length > 1 ? (
      <TabBar
        tabs={tabs}
        active={tab}
        onChange={setPickedTab}
        variant="filled"
        className="mb-2 h-8 rounded-md"
      />
    ) : null;
  const othersNote = others ? (
    <p className="mt-2 px-1 text-body-sm text-muted-foreground">{others}</p>
  ) : null;

  if (tab === "segments") {
    const single = segments.length === 1 ? segments[0] : undefined;
    const needsCheck = segments.filter(
      (segment) => segmentStatusOf(segment, getTimelineObject(segment.objectId)).label === "需检查",
    ).length;
    const status = single
      ? segmentStatusOf(single, getTimelineObject(single.objectId))
      : needsCheck > 0
        ? { label: `${needsCheck} 段需检查`, className: "text-warning" }
        : { label: "配置有效", className: "text-show" };
    return (
      <PropertiesShell
        title={single ? "运动区间" : "多选运动区间"}
        plain
        headerStatus={<SegmentStatusBadge status={status} />}
        actions={explodeAction}
      >
        {tabBar}
        <SegmentAlignTools segments={segments} />
        {single ? (
          <SegmentPanel
            key={single.key}
            sequence={sequence}
            resolved={resolved}
            segment={single}
            onReplaceBlock={onReplaceBlock}
            onUpdateSegment={onUpdateSegment}
          />
        ) : (
          <MultiSegmentEditor segments={segments} />
        )}
        {othersNote}
      </PropertiesShell>
    );
  }

  return (
    <PropertiesShell
      title="多选位姿"
      plain
      onDelete={handleDeleteSelected}
      actions={explodeAction}
    >
      {tabBar}
      {/* 每个物体只选了一个位姿：挪位姿到同一时刻；否则有区间时按区间同时启动 / 到达 */}
      {onePosePerObject ? (
        <PoseAlignTools poses={poseBlocks} />
      ) : segments.length > 0 ? (
        <SegmentAlignTools segments={segments} />
      ) : null}
      <div className="rounded-md bg-muted p-4">
        <p className="mb-3 text-body-sm text-muted-foreground">已选 {blocks.length} 项</p>
        <MultiPoseAxesEditor poses={poseBlocks} />
      </div>
      {othersNote}
    </PropertiesShell>
  );
};

/** 时间轴标记：一个时改名、改时刻；多个时只能一起删 */
const MarkerProperties = ({ markers }: { markers: TimelineMarker[] }) => {
  const { handleRenameMarker, handleSetMarkerTime, handleDeleteMarkers } = useActionBuilder();
  const marker = markers.length === 1 ? markers[0] : undefined;
  const [draft, setDraft] = useState(marker?.name ?? "");

  useEffect(() => {
    if (marker) setDraft(marker.name);
  }, [marker?.id, marker?.name]);

  if (!marker) {
    return (
      <PropertiesShell
        title="多选标记"
        onDelete={() => handleDeleteMarkers(markers.map((item) => item.id))}
      >
        <p className="text-body-sm text-muted-foreground">已选 {markers.length} 个标记</p>
        <ul className="mt-2 space-y-1">
          {markers.map((item) => (
            <li key={item.id} className="flex justify-between gap-2 text-body-sm text-foreground">
              <span className="truncate">{item.name}</span>
              <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
                {formatTime(item.atMs)} s
              </span>
            </li>
          ))}
        </ul>
      </PropertiesShell>
    );
  }

  const commitName = () => {
    if (draft.trim().length === 0) {
      setDraft(marker.name);
      return;
    }
    handleRenameMarker(marker.id, draft);
  };

  return (
    <PropertiesShell title="标记" onDelete={() => handleDeleteMarkers([marker.id])}>
      <Field label="名称">
        <input
          aria-label="标记名称"
          value={draft}
          onChange={(event) => setDraft(clampMarkerName(event.target.value))}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitName();
            if (event.key === "Escape") setDraft(marker.name);
          }}
          className="h-8 w-full rounded-md border border-border/60 bg-input-background px-2 text-body-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </Field>
      <Field label="时间">
        <UnitAwareNumericInput
          aria-label="标记时间"
          value={msToSeconds(marker.atMs)}
          unit="s"
          step={0.1}
          precision={1}
          min={0}
          onCommit={(seconds) => handleSetMarkerTime(marker.id, secondsToMs(seconds))}
        />
      </Field>
      <p className="text-body-sm text-muted-foreground">标记只是标注，不下发设备</p>
    </PropertiesShell>
  );
};

const EmptyProperties = () => (
  <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex h-9 shrink-0 items-center bg-muted px-3">
      <h2 className="truncate text-label-caps text-foreground">属性</h2>
    </div>
    <EmptySelectionState />
  </div>
);

/**
 * 引用的另一条序列：引用的是哪条、从几秒开始、多长，原序列还在不在、有没有没保存的修改；
 * 能打开原序列，或展开成普通块（之后和原序列不再关联）
 */
const SequenceRefFields = ({
  block,
  onReplaceBlock,
}: {
  block: Extract<TimelineBlock, { kind: "sequence-ref" }>;
  onReplaceBlock: (block: TimelineBlock) => void;
}) => {
  const { sequences, draftSequenceIds, getTimelineObject, handleSequenceSelect } = useActionBuilder();
  const source = sequences?.find((item) => item.id === block.sequenceId);
  const names = block.orderedObjectIds.map((id) => getTimelineObject(id)?.name ?? `模型 ${id}`);
  return (
    <>
      <p className="mb-3 text-body-sm text-muted-foreground">
        {source
          ? draftSequenceIds?.has(source.id)
            ? `「${source.name}」有未保存的修改，保存后这里跟着变`
            : `跟着「${source.name}」走：它保存后这里跟着变`
          : `原序列「${block.content.name}」已删除：照常播放，不再跟着更新`}
      </p>
      <Field label="开始时刻">
        <UnitAwareNumericInput
          aria-label="开始时刻"
          value={msToSeconds(block.atMs)}
          unit="s"
          step={0.1}
          precision={1}
          min={0}
          onChange={(seconds) => onReplaceBlock({ ...block, atMs: secondsToMs(seconds) })}
        />
      </Field>
      <Field label="时长">
        <p aria-label="引用时长" className="font-mono text-mono-sm tabular-nums text-foreground">
          {formatTime(block.durationMs)} s（到 {formatTime(block.atMs + block.durationMs)} s）
        </p>
      </Field>
      <Field label={`物体（${names.length}）`}>
        <p className="text-body-sm text-foreground">{names.join("、")}</p>
      </Field>
      {source ? (
        <button
          type="button"
          onClick={() => handleSequenceSelect(source.id)}
          className="mb-2 inline-flex h-9 w-full items-center justify-center rounded-md border border-border text-body-sm text-foreground hover:bg-accent"
        >
          打开「{source.name}」
        </button>
      ) : null}
    </>
  );
};

export const ChannelTransitionProperties = ({
  sequence, resolved, objectId, onReplaceBlock, onUpdateSegment,
}: Pick<SequencePropertiesPanelProps, "sequence" | "resolved" | "onReplaceBlock" | "onUpdateSegment"> & {
  objectId?: number;
}) => {
  const { getTimelineObject, channelTransitionDraft: channel } = useActionBuilder();
  const segment = resolved.segments.find((item) => item.objectId === objectId);
  const object = objectId !== undefined ? getTimelineObject(objectId) : undefined;
  const interval = channel?.intervals[channel.index];
  return (
    <PropertiesShell
      title={object ? `运动区间 · ${object.name}` : "运动区间"}
      plain
      headerStatus={segment && <SegmentStatusBadge status={segmentStatusOf(segment, object)} />}
    >
      {segment ? (
        <SegmentPanel
          key={segment.key}
          sequence={sequence}
          resolved={resolved}
          segment={segment}
          onReplaceBlock={onReplaceBlock}
          onUpdateSegment={onUpdateSegment}
          fixedEndpoints
        />
      ) : (
        <p className="rounded-md bg-muted p-3 text-body-sm text-muted-foreground">
          {interval?.issues[0] ?? (object ? "首尾相同，速度为 0，无需过渡" : "没有共同控制轴")}
        </p>
      )}
    </PropertiesShell>
  );
};

export const SequencePropertiesPanel = ({
  sequence,
  resolved,
  selection,
  onReplaceBlock,
  onUpdateSegment,
  onDeleteBlock,
}: SequencePropertiesPanelProps) => {
  const { handleExplodePresets, handleExplodeSequenceRefs } = useActionBuilder();
  if (selection === null) {
    return <EmptyProperties />;
  }

  const lookup = lookupSequenceSelection(sequence, selection, resolved);

  if (lookup === null) {
    return <EmptyProperties />;
  }

  if (lookup.kind === "markers") {
    return <MarkerProperties markers={lookup.markers} />;
  }

  if (lookup.kind === "multi-block") {
    return (
      <MultiSelectionProperties
        sequence={sequence}
        resolved={resolved}
        blocks={lookup.blocks}
        segments={lookup.segments}
        focus={lookup.focus}
        onReplaceBlock={onReplaceBlock}
        onUpdateSegment={onUpdateSegment}
        onDeleteBlock={onDeleteBlock}
      />
    );
  }

  const { block } = lookup;
  const transitionDefaults = <TransitionDefaultsFields sequence={sequence} resolved={resolved} blockId={block.id} />;

  if (block.kind === "pose") {
    const poseBlock: PoseBlock = block;
    return (
      <PropertiesShell title="位姿" onDelete={() => onDeleteBlock(poseBlock.id)}>
        <PoseBlockFields block={poseBlock} resolved={resolved} onReplaceBlock={onReplaceBlock} />
        {transitionDefaults}
      </PropertiesShell>
    );
  }

  if (block.kind === "instruction" && block.presetId === "set-enabled") {
    const command = block;
    return (
      <PropertiesShell title={instructionBlockTitle(command)} onDelete={() => onDeleteBlock(command.id)}>
        <Field label="使能">
          <input
            type="checkbox"
            aria-label="使能"
            checked={command.instr.enabled}
            onChange={() =>
              onReplaceBlock({
                ...command,
                instr: { enabled: !command.instr.enabled },
              })
            }
            className="h-4 w-4 accent-primary"
          />
        </Field>
        <Field label="时间">
          <UnitAwareNumericInput
            aria-label="时间"
            value={msToSeconds(command.atMs)}
            unit="s"
            step={0.1}
            precision={1}
            min={0}
            onChange={(seconds) => onReplaceBlock({ ...command, atMs: secondsToMs(seconds) })}
          />
        </Field>
      </PropertiesShell>
    );
  }

  if (block.kind === "sequence-ref") {
    return (
      <PropertiesShell
        title={`引用「${block.label ?? block.content.name}」`}
        onDelete={() => onDeleteBlock(block.id)}
        actions={
          <ExplodePresetsButton
            label="展开成普通块"
            onClick={() => handleExplodeSequenceRefs?.([block.id])}
          />
        }
      >
        <SequenceRefFields block={block} onReplaceBlock={onReplaceBlock} />
        {transitionDefaults}
      </PropertiesShell>
    );
  }

  if (block.kind === "static-preset" || block.kind === "dynamic-preset") {
    return (
      <PropertiesShell
        title={presetBlockTitle(block)}
        onDelete={() => onDeleteBlock(block.id)}
        actions={
          <ExplodePresetsButton
            label="拆解为位姿"
            onClick={() => handleExplodePresets([block.id])}
          />
        }
      >
        <PresetBlockFields
          block={block}
          resolved={resolved}
          onReplaceBlock={onReplaceBlock}
        />
        {transitionDefaults}
      </PropertiesShell>
    );
  }

  return <EmptyProperties />;
};
