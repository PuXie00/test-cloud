import { useMemo, useState } from "react";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { useProjectDocument } from "@/app/project/use-project-document";
import { axisMotionCruiseSpeed } from "@/app/project/action-sequence/axis-motion";
import { resolveActionSequence, segmentAxisMotion, uncontrolledAxesOf } from "@/app/project/action-sequence/resolve-sequence";
import { useSelection } from "../../hooks/use-selection";
import { useExecCards } from "../../hooks/use-exec-cards";
import { useExecutorSlots } from "../../hooks/use-executor-slots";
import { useSequencePreview } from "../../hooks/use-sequence-preview";
import { previewPhaseAt } from "../../hooks/sequence-preview-timeline";
import { VIRTUAL_AXIS_IDS } from "../action-builder/timeline/timeline-data";
import { getVirtualAxisCanonicalUnit } from "../action-builder/virtual-axis-display";
import { lookupSequenceSelection } from "../action-builder/sequence-selection";
import { useActionBuilder } from "../action-builder/use-action-builder";
import { formatMonitorDimension } from "../monitor-grid/monitor-display";

const seconds = (ms: number) => `${Number((ms / 1000).toFixed(3))} s`;

/** 参数表沿用时间轴的曲线解析。排练取草稿，控制取工程中实际能执行的版本。 */
export const ActionParameterTable = ({ editing, channelIndex }: { editing: boolean; channelIndex: number | null }) => {
  const builder = useActionBuilder();
  const program = useProjectDocument();
  const preview = useSequencePreview();
  const { cards } = useExecCards();
  const { faderSlots } = useExecutorSlots();
  const { selectedId, select } = useSelection();
  const unit = useSessionDisplayLengthUnit();
  const [picked, setPicked] = useState<number | null>(null);
  const saved = program?.motion.actionSequences ?? [];
  const available = editing ? builder.sequences : saved;
  const activeCard = cards.find((card) => card.status === "running" || card.status === "paused" || card.status === "stopping");
  const autoId = (channelIndex != null ? faderSlots[channelIndex]?.sequence?.id : null)
    ?? preview.sequenceId ?? activeCard?.sequenceId ?? faderSlots.find((slot) => slot.sequence)?.sequence?.id;
  const sequence = editing ? builder.sequence : saved.find((entry) => entry.id === picked)
    ?? saved.find((entry) => entry.id === autoId) ?? saved[0];
  const resolved = useMemo(() => {
    if (!sequence) return null;
    try { return resolveActionSequence(sequence); } catch { return null; }
  }, [sequence]);
  const selectedSegment = useMemo(() => {
    if (!editing || !sequence || !resolved) return null;
    const selection = lookupSequenceSelection(sequence, builder.selection, resolved);
    return selection?.kind === "multi-block" ? selection.segments : null;
  }, [editing, sequence, resolved, builder.selection]);
  const run = cards.find((card) => card.sequenceId === sequence?.id && card.run);
  const previewPhase = preview.sequenceId === sequence?.id && preview.timeline
    ? previewPhaseAt(preview.timeline, preview.cursorMs) : null;
  const cursor = editing ? builder.cursorMs : previewPhase?.phase === "program" ? previewPhase.programMs : run?.run?.runTimeMs ?? 0;
  const rows = builder.timelineObjects.flatMap((object) => {
    if (!resolved) return [];
    const poses = resolved.posesByObject.get(object.id);
    if (!poses?.length) return [];
    const segments = resolved.segments.filter((segment) => segment.objectId === object.id);
    const segment = selectedSegment?.find((entry) => entry.objectId === object.id)
      ?? segments.find((entry) => entry.endMs > cursor) ?? segments.at(-1);
    const target = segment?.toPose ?? poses[0].pose;
    const ignored = uncontrolledAxesOf(resolved, object.id);
    const axes = (object.enabledAxes ?? VIRTUAL_AXIS_IDS).filter((axis) => !ignored.includes(axis));
    return [{ object, segment, target, axes, atMs: segment?.startMs ?? poses[0].atMs }];
  });
  const selected = rows.find((row) => row.object.id === selectedId);
  return (
    <section className="custom-scrollbar h-full overflow-auto bg-card p-2" aria-label="动作参数表">
      {editing ? <h3 className="mb-2 text-heading-md">{sequence?.name ?? "请选择动作序列"}</h3> :
        <select className="mb-2 h-10 w-full bg-input-background px-2" aria-label="参数表动作" value={picked != null && available.some((s) => s.id === picked) ? picked : ""}
          onChange={(event) => setPicked(event.target.value ? Number(event.target.value) : null)}>
          <option value="">跟随执行器{sequence ? ` · ${sequence.name}` : ""}</option>
          {available.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>}
      {sequence && !resolved && <p role="status" className="text-warning">动作曲线无法解析，请检查序列</p>}
      {rows.length > 0 ? <table className="w-full table-fixed text-body-sm">
        <thead className="text-left text-muted-foreground"><tr><th className="w-2/5 p-1">物体</th><th>目标</th></tr></thead>
        <tbody>{rows.map(({ object, target, axes }) => (
          <tr key={object.id} className={selectedId === object.id ? "bg-accent text-primary" : "odd:bg-input-background"}
            onClick={() => select(object.id)}>
            <td className="p-1"><button type="button" className="min-h-9 w-full truncate text-left" aria-pressed={selectedId === object.id}>{object.name}</button></td>
            <td className="py-1 font-mono">{axes.map((axis) => (
              <div key={axis}>{axis.toUpperCase()} {formatMonitorDimension(target[axis], getVirtualAxisCanonicalUnit(axis, object.controlType), unit)}</div>
            ))}</td>
          </tr>
        ))}</tbody></table> : resolved && <p className="text-muted-foreground">动作中暂无物体位姿</p>}
      {selected && <dl className="mt-3 grid grid-cols-[auto_1fr] gap-2 rounded-md bg-muted p-2 text-body-sm">
        <dt className="col-span-2 font-semibold">{selected.object.name}</dt>
        <dt>起始</dt><dd className="text-right font-mono">{seconds(selected.atMs)}</dd>
        {selected.segment && <>
          <dt>时长</dt><dd className="text-right font-mono">{seconds(selected.segment.durationMs)}</dd>
          {selected.axes.map((axis) => <div key={axis} className="contents">
            <dt>{axis.toUpperCase()} 匀速</dt>
            <dd className="text-right font-mono">{formatMonitorDimension(axisMotionCruiseSpeed(segmentAxisMotion(selected.segment!, axis)), getVirtualAxisCanonicalUnit(axis, selected.object.controlType) + "/s", unit)}</dd>
          </div>)}
        </>}
      </dl>}
    </section>
  );
};
