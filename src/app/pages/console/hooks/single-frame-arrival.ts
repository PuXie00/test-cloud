import { axisDelta } from "@/app/project/action-sequence/entry-model";
import { singleFrameAxisNear } from "@/app/project/action-sequence/initial-pose-gate";
import type { SingleFrameDeparture } from "@/app/project/action-sequence/single-frame";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { isIdleModelStatus, isMovingModelStatus } from "../components/monitor-grid/monitor-status";
import { positionsToAxisValues } from "./go-ready";

type Feedback = Pick<ControlledObjectSnapshot, "live" | "modelStatus" | "positions">;
export type ReadModelFeedback = (id: number) => Feedback | undefined;
export type SingleFrameArrival = "arrived" | "moving" | "missed" | "unknown" | "fault";

/** 出发表与任务结算共用。只认准备时指定的目标轴和当前实位，缺轴不能用 0 或上次读数补。 */
export const singleFrameArrival = (
  departure: SingleFrameDeparture | undefined, snapshot: Feedback | undefined,
): SingleFrameArrival => {
  if (!snapshot) return "unknown";
  if (!snapshot.live) return "fault";
  if (snapshot.modelStatus == null) return "unknown";
  if (isMovingModelStatus(snapshot.modelStatus)) return "moving";
  if (!isIdleModelStatus(snapshot.modelStatus)) return "fault";
  if (!departure) return "unknown";

  const actual = positionsToAxisValues(snapshot.positions);
  let hasTarget = false;
  for (const [index, axis] of (["v1", "v2", "v3"] as const).entries()) {
    const target = departure.to[axis];
    if (target === undefined) continue;
    hasTarget = true;
    const value = actual[axis];
    if (value === undefined || !Number.isFinite(value) || !Number.isFinite(target)) return "unknown";
    if (!singleFrameAxisNear(departure, axis, axisDelta(value - target, departure.periods[index]))) return "missed";
  }
  return hasTarget ? "arrived" : "unknown";
};
