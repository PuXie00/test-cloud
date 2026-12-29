import { useEffect, useState, type ReactNode } from "react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { cn } from "@/app/components/ui/utils";
import { instructionBlockTitle } from "@/app/project/action-sequence/instruction-registry";
import { formatRepairItems } from "@/app/project/action-sequence/preset-repair";
import type { ResolvedActionSequence, ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";
import type {
  ActionSequenceConfig,
  MotionSegmentSettings,
  TimelineBlock,
  TimelineMarker,
} from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { sameIdList } from "../../../3d/viz3d-selection-sync";
import { EmptySelectionState } from "./empty-selection-state";
import { MultiSegmentEditor } from "./multi-segment-editor";
import { SegmentAlignTools } from "./segment-align-tools";
import { PresetBlockFields, presetBlockTitle } from "./preset-block-panel";
import { RepairBand } from "./repair-band";
import { SegmentStatusBadge, segmentStatusOf } from "./segment-editor";
import { SegmentPanel } from "./segment-panel";
import { PanelBackButton } from "./panel-back-button";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { usePoseAxisSettings } from "./pose-axis-settings";
import { isEditableBlock, PoseQuickEdit, type EditableBlock } from "./pose-quick-edit";
import { PreviewAxesEditor } from "./preview-axes-editor";
import { RepeatButton } from "./repeat-button";
import { SharedPickPanel } from "./shared-pick-panel";
import { SingleFrameRates } from "./single-frame-rates";
import { pickedObjectIds } from "./stage-card";
import { spanText, useWho, whenText } from "./use-pose-names";
import { TransitionDefaultsFields } from "./transition-defaults-fields";
import {
  lookupSequenceSelection,
  segmentEndpointBlockIds,
  type SelectionFocus,
  type SequenceSelection,
} from "../sequence-selection";
import type { PosePreview } from "../action-builder-context-types";
import { usePoseEdit } from "../pose-edit-store";
import { formatTime, msToSeconds, secondsToMs } from "../timeline/timeline-data";
import { clampMarkerName } from "../marker-ops";
import { useActionBuilder } from "../use-action-builder";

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
  return posePreview ? (
    <PanelBackButton title="放弃调整" onClick={clearPosePreview} />
  ) : (
    <PanelBackButton title="取消选中的动作块，回到添加位姿、指令" onClick={() => handleSelectionChange(null)} />
  );
};

export const PropertiesShell = ({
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
      </div>
    </div>
    {/* 固定在底部：面板再长也够得着，换选中时位置不变 */}
    {actions || onDelete ? (
      <div className="flex shrink-0 flex-col gap-2 bg-background px-2 pb-2 pt-1.5 empty:hidden">
        {actions}
        {onDelete ? (
          <button
            data-guide="console-action-block-delete"
            type="button"
            onClick={onDelete}
            className="inline-flex h-9 w-full items-center justify-center rounded-md bg-destructive text-body-sm font-semibold text-destructive-foreground hover:bg-destructive/90 any-pointer-coarse:h-10"
          >
            删除
          </button>
        ) : null}
      </div>
    ) : null}
  </div>
);

/** 标题右边写什么时候 */
const When = ({ children }: { children: string }) => (
  <span className="shrink-0 font-mono text-mono-sm tabular-nums text-primary">{children}</span>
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

/** 3D 手柄正在试调的就是选着的这几个位姿：右侧改的是还没写进动作的值 */
const trialValuesFor = (preview: PosePreview | null | undefined, blocks: readonly TimelineBlock[]) => {
  const activeIds = preview?.activeObjectIds ?? [...(preview?.values.keys() ?? [])];
  const covered = blocks.length > 0 && blocks.every((block) => block.kind === "pose" && activeIds.includes(block.objectId));
  if (!preview || !covered) return null;
  return new Map(activeIds.flatMap((id) => {
    const values = preview.values.get(id);
    return values ? [[id, values] as const] : [];
  }));
};

/** 选中的位姿、预设：谁、什么时候写在标题上，下面直接改；照样改和删除固定在底部 */
const PoseSelectionProperties = ({ sequence, resolved, blocks, trial, onReplaceBlock, onDelete, before, after, actions }: {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  blocks: readonly EditableBlock[];
  trial: ReadonlyMap<number, VirtualAxisValues> | null;
  onReplaceBlock: (block: TimelineBlock) => void;
  onDelete: () => void;
  before?: ReactNode;
  after?: ReactNode;
  actions?: ReactNode;
}) => {
  const { getTimelineObject, selectedObjectIds, sequenceIssues, handlePreviewPoseAxisWrite } = useActionBuilder();
  const who = useWho(sequence);
  const singleFrame = isSingleFrame(sequence);
  const [first] = blocks;
  const lone = blocks.length === 1 && first?.kind === "pose" ? first : null;
  const axisSettings = usePoseAxisSettings({ resolved, block: lone, singleFrame, onReplaceBlock });
  const objectIds = pickedObjectIds(blocks, selectedObjectIds ?? []);
  return (
    <PropertiesShell
      title={who(objectIds)}
      headerStatus={<When>{whenText(sequence, objectIds, blocks)}</When>}
      plain
      // 试调时底部是“更新位姿”，删除不挨着它
      onDelete={trial ? undefined : onDelete}
      actions={
        <>
          {trial ? null : <RepeatButton blockIds={blocks.map((block) => block.id)} objectCount={objectIds.length} />}
          {actions}
        </>
      }
    >
      {before}
      {lone ? (
        <RepairBand
          items={formatRepairItems(sequenceIssues ?? [], { blockId: lone.id }, {
            objectName: (id) => getTimelineObject(id)?.name,
          })}
        />
      ) : null}
      {trial ? (
        <div className="rounded-md bg-muted p-3">
          <PreviewAxesEditor values={trial} getTimelineObject={getTimelineObject} onWrite={handlePreviewPoseAxisWrite} />
        </div>
      ) : (
        <>
          <PoseQuickEdit
            sequence={sequence}
            resolved={resolved}
            blocks={blocks}
            axisAside={lone ? axisSettings.toggle : undefined}
          />
          {axisSettings.speeds}
          {after}
        </>
      )}
    </PropertiesShell>
  );
};

type MultiTab = "segments" | "poses";

const OTHER_KIND_LABEL: Record<Exclude<TimelineBlock["kind"], EditableBlock["kind"]>, string> = {
  instruction: "指令",
  "sequence-ref": "引用序列",
};

/** 多选里不能批量改的块：只报数量 */
const otherKindsSummary = (blocks: readonly TimelineBlock[]): string | null => {
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (isEditableBlock(block)) continue;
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
  const { getTimelineObject, handleExplodePresets, posePreview } = useActionBuilder();
  const editable = blocks.filter(isEditableBlock);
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
    ...(editable.length > 0 ? [{ id: "poses" as const, label: `位姿（${editable.length}）` }] : []),
  ];
  const defaultTab: MultiTab | undefined =
    focus === "segments" && segments.length > 0
      ? "segments"
      : editable.length > 0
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
    <PoseSelectionProperties
      sequence={sequence}
      resolved={resolved}
      blocks={editable}
      trial={trialValuesFor(posePreview, blocks)}
      onReplaceBlock={onReplaceBlock}
      onDelete={handleDeleteSelected}
      before={tabBar}
      after={othersNote}
      actions={explodeAction}
    />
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

export const SequencePropertiesPanel = ({
  sequence,
  resolved,
  selection,
  onReplaceBlock,
  onUpdateSegment,
  onDeleteBlock,
}: SequencePropertiesPanelProps) => {
  const { handleExplodePresets, handleExplodeSequenceRefs, posePreview, selectedObjectIds } = useActionBuilder();
  const lastShared = usePoseEdit((state) => state.shared);
  // 之后又从别处换了人，就不再是那一次点选
  const shared = lastShared && sameIdList(lastShared.objectIds, selectedObjectIds ?? []) ? lastShared : null;
  const who = useWho(sequence);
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
    return (
      <PoseSelectionProperties
        sequence={sequence}
        resolved={resolved}
        blocks={[block]}
        trial={trialValuesFor(posePreview, [block])}
        onReplaceBlock={onReplaceBlock}
        onDelete={() => onDeleteBlock(block.id)}
        after={
          <div className="rounded-md bg-muted p-3 empty:hidden">
            {/* 单帧的速度就是默认过渡那个设置 */}
            {isSingleFrame(sequence) ? <SingleFrameRates sequence={sequence} block={block} /> : transitionDefaults}
          </div>
        }
      />
    );
  }

  // 只点了共用的预设里的几台、或引用里的一下
  if (shared?.blockId === block.id && block.kind !== "instruction") {
    return (
      <PropertiesShell
        title={who(shared.objectIds)}
        headerStatus={<When>{spanText(shared.startMs, shared.endMs)}</When>}
        plain
      >
        <SharedPickPanel sequence={sequence} shared={shared} block={block} />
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
      <PoseSelectionProperties
        sequence={sequence}
        resolved={resolved}
        blocks={[block]}
        trial={null}
        onReplaceBlock={onReplaceBlock}
        onDelete={() => onDeleteBlock(block.id)}
        after={
          <div className="rounded-md bg-muted p-3">
            <p className="mb-3 text-body-sm text-foreground">{presetBlockTitle(block)}</p>
            <PresetBlockFields block={block} resolved={resolved} onReplaceBlock={onReplaceBlock} />
            {transitionDefaults}
          </div>
        }
        actions={<ExplodePresetsButton label="拆解为位姿" onClick={() => handleExplodePresets([block.id])} />}
      />
    );
  }

  return <EmptyProperties />;
};
