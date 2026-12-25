import type { SingleFrameDeparture } from "@/app/project/action-sequence/single-frame";
import { useOptionalControlledObjects } from "../../../hooks/use-controlled-objects";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import { formatWait } from "../../../hooks/member-occupancy";
import { singleFrameArrival, type SingleFrameArrival } from "../../../hooks/single-frame-arrival";
import { cueClock } from "./channel-cue-time";

/** 准备前只知道几秒出发；准备后才有预计到位时刻和谁已在位 */
export type ChannelDeparture = SingleFrameDeparture | { objectId: number; departMs: number; arriveMs?: number; inPlace?: boolean };

type DepartureGroup = { departMs: number; arriveMs?: number; objectIds: number[]; inPlace: boolean };

/** 同一时刻出发的合成一批 */
export const departureGroups = (departures: readonly ChannelDeparture[]): DepartureGroup[] => {
  const groups = new Map<number, DepartureGroup>();
  for (const { objectId, departMs, arriveMs, inPlace = false } of departures) {
    const group = groups.get(departMs);
    if (!group) {
      groups.set(departMs, { departMs, objectIds: [objectId], inPlace, ...(inPlace ? {} : { arriveMs }) });
      continue;
    }
    group.objectIds.push(objectId);
    group.inPlace &&= inPlace;
    if (!inPlace && arriveMs !== undefined) group.arriveMs = Math.max(group.arriveMs ?? 0, arriveMs);
  }
  return [...groups.values()].sort((left, right) => left.departMs - right.departMs);
};

type DepartureState = "waiting" | "in-place" | SingleFrameArrival;

/** 预计时刻只用于显示进度。同批每台都已停稳且实位符合本次目标，才能显示到位。 */
const stateOf = (
  group: DepartureGroup,
  runMs: number | null,
  arrivals: ReadonlyMap<number, SingleFrameArrival>,
  settled: boolean,
): DepartureState => {
  if (!settled && runMs === null && !group.inPlace) return "waiting";
  const states = group.objectIds.map(id => arrivals.get(id) ?? "unknown");
  if (states.includes("fault")) return "fault";
  if (!settled && !group.inPlace && runMs !== null) {
    if (runMs < group.departMs) return "waiting";
    if (group.arriveMs !== undefined && runMs < group.arriveMs) return "moving";
  }
  if (states.includes("moving")) return "moving";
  if (states.includes("missed")) return "missed";
  if (states.includes("unknown")) return "unknown";
  return group.inPlace ? "in-place" : "arrived";
};

const STATE_TEXT: Record<Exclude<DepartureState, "waiting">, string> = {
  moving: "运行中",
  arrived: "已到位",
  "in-place": "已在位",
  missed: "未到位",
  unknown: "待确认",
  fault: "异常",
};

/** 槽里最多列这么多批，全部在通道选项里 */
const MAX_ROWS = 3;

type ChannelDeparturesProps = {
  departures: readonly ChannelDeparture[];
  task?: ExecCard;
  objectName?: (objectId: number) => string | undefined;
  /** 通道选项里：逐台列出全部 */
  detail?: boolean;
};

/** 单帧没有调速，推子的位置用来看谁几秒走、下一台还有多久 */
export function ChannelDepartures({ departures, task, objectName, detail = false }: ChannelDeparturesProps) {
  const getById = useOptionalControlledObjects()?.getById;
  const runMs = task?.status === "running" && !task.emergencyStopped ? task.run?.runTimeMs ?? 0 : null;
  const atStop = task?.status === "stopped" ? task.arrivalAtStop : undefined;
  const current = new Map<number, SingleFrameArrival>();
  if (!atStop) {
    for (const row of task?.departures ?? departures) {
      if (runMs === null && !row.inPlace) continue;
      current.set(row.objectId, singleFrameArrival("to" in row ? row : undefined, getById?.(row.objectId)));
    }
  }
  const nameOf = (id: number) => objectName?.(id) ?? `模型 ${id}`;
  const rows = (detail
    ? departures.map((item): DepartureGroup => ({ ...item, objectIds: [item.objectId], inPlace: item.inPlace === true }))
    : departureGroups(departures)
  ).map((group) => ({ ...group, state: stateOf(group, runMs, atStop ?? current, !!atStop) }));
  // 逐台列出时同一时刻的几台都是下一批
  const nextMs = runMs === null ? undefined : rows.find((row) => row.state === "waiting")?.departMs;
  // 走完的让位给后面的批次
  const firstOpen = rows.findIndex((row) => row.state !== "arrived" && row.state !== "in-place");
  const start = detail ? 0 : Math.max(0, Math.min(firstOpen < 0 ? rows.length : firstOpen, rows.length - MAX_ROWS));
  const shown = detail ? rows : rows.slice(start, start + MAX_ROWS);
  const later = rows.length - start - shown.length;
  return (
    <ul aria-label="出发顺序" className={detail ? "channel-departures channel-departures-detail" : "channel-departures"}>
      {shown.map((row) => (
        <li key={`${row.departMs}-${row.objectIds[0]}`} data-state={row.state} data-next={(row.state === "waiting" && row.departMs === nextMs) || undefined}
          title={row.objectIds.map(nameOf).join("、")}>
          <span className="truncate">{row.objectIds.length > 1 ? `${row.objectIds.length} 台` : nameOf(row.objectIds[0]!)}</span>
          <b>{row.state !== "waiting" ? STATE_TEXT[row.state]
            : runMs === null ? cueClock(row.departMs, false) : `${formatWait(row.departMs - runMs)} 后`}</b>
        </li>
      ))}
      {later > 0 && <li className="channel-departures-more">另 {later} 批</li>}
    </ul>
  );
}
