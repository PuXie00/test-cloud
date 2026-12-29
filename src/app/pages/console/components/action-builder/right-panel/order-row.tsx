import type { ReactNode } from "react";
import { cn } from "@/app/components/ui/utils";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { batchTimes } from "../batch-ops";
import { orderLabel } from "../pose-edit-ops";
import { batchKey, usePoseEditStore } from "../pose-edit-store";
import { ringFromMiddle, stageGrid, type StageOrder, type StagePoint } from "../stage-points";
import type { BatchEdit } from "../use-batch-edit";
import { ReadoutInput } from "./readout-input";
import { OrderIcon } from "./stage-map-icons";

/** 方向差这么多度以内算同一个方向 */
const SAME_DIRECTION_DEG = 4;

const sameOrder = (current: StageOrder | null, choice: StageOrder): boolean => {
  if (!current || current.kind !== choice.kind) return false;
  if (current.kind === "sweep" && choice.kind === "sweep") {
    return Math.abs(((((current.deg - choice.deg) % 360) + 540) % 360) - 180) <= SAME_DIRECTION_DEG;
  }
  if (current.kind === "ring" && choice.kind === "ring") {
    return Boolean(current.flat) === Boolean(choice.flat) && Boolean(current.inward) === Boolean(choice.inward);
  }
  return true;
};

const randomSeed = () => 1 + Math.floor(Math.random() * 1_000_000);

/** 谁先到：八种次序点一下就排，现在是哪种哪个亮着；每批隔几秒可以直接填 */
export const OrderRow = ({ sequence, blockIds, points, order, edit, departs }: {
  sequence: ActionSequenceConfig;
  blockIds: readonly string[];
  points: readonly StagePoint[];
  order: StageOrder | null;
  edit: BatchEdit;
  /** 单帧：时刻是出发 */
  departs: boolean;
}) => {
  const store = usePoseEditStore();
  const { columns, rows } = stageGrid(points);
  const times = batchTimes(sequence, blockIds);
  const spanMs = times.at(-1)! - times[0]!;
  const choices: { order: StageOrder; icon: ReactNode; enabled: boolean }[] = [
    { order: { kind: "sweep", deg: 0 }, icon: <OrderIcon kind="sweep" />, enabled: columns.length > 1 },
    { order: { kind: "sweep", deg: 180 }, icon: <OrderIcon kind="sweep" className="rotate-180" />, enabled: columns.length > 1 },
    { order: { kind: "sweep", deg: 270 }, icon: <OrderIcon kind="sweep" className="-rotate-90" />, enabled: rows.length > 1 },
    { order: { kind: "sweep", deg: 90 }, icon: <OrderIcon kind="sweep" className="rotate-90" />, enabled: rows.length > 1 },
    { order: ringFromMiddle(points, { flat: true }), icon: <OrderIcon kind="out" />, enabled: columns.length > 2 },
    { order: ringFromMiddle(points, { flat: true, inward: true }), icon: <OrderIcon kind="in" />, enabled: columns.length > 2 },
    { order: ringFromMiddle(points), icon: <OrderIcon kind="ring" />, enabled: rows.length > 1 && columns.length > 1 },
    { order: { kind: "random", seed: 1 }, icon: <OrderIcon kind="random" />, enabled: true },
  ];
  const arrange = (choice: StageOrder) => {
    const next: StageOrder = choice.kind === "random" ? { kind: "random", seed: randomSeed() } : choice;
    if (edit.commit(edit.ops.arrange(next), blockIds)) store.set({ order: { key: batchKey(blockIds), order: next } });
  };
  return (
    <div className="mt-2">
      <div className="mb-1 flex items-center justify-between text-body-sm text-muted-foreground">
        <span>{departs ? "谁先走" : "谁先到"}</span>
        <span className="inline-flex items-center gap-1">
          隔
          <ReadoutInput
            label="每批隔多久"
            unit="s"
            digits={1}
            value={times.length > 1 ? spanMs / (times.length - 1) / 1000 : 0}
            disabled={times.length < 2}
            onCommit={(seconds) => edit.commit(edit.ops.gap(Math.max(0, seconds) * 1000), blockIds)}
          />
        </span>
      </div>
      <div role="group" aria-label={departs ? "谁先走" : "谁先到"} className="grid grid-cols-8 gap-1 any-pointer-coarse:grid-cols-4">
        {choices.map((choice) => {
          const label = choice.order.kind === "ring" && !choice.order.flat ? "从一点往外散" : orderLabel(choice.order);
          const current = sameOrder(order, choice.order);
          return (
            <button
              key={label}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={current}
              disabled={!choice.enabled}
              onClick={() => arrange(choice.order)}
              className={cn(
                "inline-flex h-7 items-center justify-center rounded-sm bg-input-background hover:bg-accent focus-visible:outline-ring disabled:opacity-25 any-pointer-coarse:h-10",
                current && "bg-accent text-primary",
              )}
            >
              {choice.icon}
            </button>
          );
        })}
      </div>
    </div>
  );
};
