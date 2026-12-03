import { useExecutorSlots } from "../../hooks/use-executor-slots";
import { useExecCards } from "../../hooks/use-exec-cards";
import { formatExecTime } from "../../hooks/sequence-run-status";

export const ChannelReadings = ({ channelIndex }: { channelIndex: number | null }) => {
  const { faderSlots } = useExecutorSlots();
  const { cards } = useExecCards();
  const slot = channelIndex != null ? faderSlots[channelIndex] : faderSlots.find((s) => s.phase === "running")
    ?? faderSlots.find((s) => s.phase === "ready") ?? faderSlots.find((s) => s.sequence);
  const sequence = slot?.sequence;
  const task = sequence && cards.find((card) => card.source.kind === "fader" &&
    card.source.itemKey === slot.itemKey && card.sequenceId === sequence.id);
  const values = [
    ["速度倍率", sequence ? `${task?.speedPercent ?? slot.readySpeedPercent ?? slot.speedPercent}%` : "—"],
    ["轨迹", sequence ? (sequence.trajectoryMode ? "强制" : "非强制") : "—"],
    ["方向", sequence ? ((task?.reverse ?? slot.runOptions.reverse) ? "反向" : "正向") : "—"],
    ["运行时间", task?.run ? formatExecTime(task.run.runTimeMs) : "—"],
  ];
  return (
    <section aria-label="当前通道状态" className="shrink-0 rounded-md bg-card px-4 py-3">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h2 className="truncate text-heading-md">{slot ? `${slot.label} · ${sequence?.name ?? "空通道"}` : "当前通道"}</h2>
        <span className="text-body-sm text-muted-foreground">实体推杆 / 滚轮　待数据</span>
      </header>
      <dl className="grid grid-cols-4 gap-2">{values.map(([label, value]) => (
        <div key={label} className="rounded-sm bg-input-background px-3 py-2">
          <dt className="text-body-sm text-muted-foreground">{label}</dt>
          <dd className="font-mono text-heading-md tabular-nums">{value}</dd>
        </div>
      ))}</dl>
    </section>
  );
};
