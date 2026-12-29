import { useEffect, useMemo } from "react";
import { cn } from "@/app/components/ui/utils";
import { departsSeparately, isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import type { ActionSequenceConfig, KeyframePose, TimelineBlock } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { usePoseEditStore } from "../pose-edit-store";
import { poseMoments } from "../timeline/pose-moments";
import { formatTime, VIRTUAL_AXIS_IDS } from "../timeline/timeline-data";
import { useActionBuilder } from "../use-action-builder";
import type { BatchEdit } from "../use-batch-edit";
import { liftValuesOf } from "./use-stage-group";

type Shape = {
  key: string;
  name: string;
  values: ReadonlyMap<number, KeyframePose>;
  heights: number[];
  /** 正选着的这一下 */
  current: boolean;
};
type ShapeGroup = { id: number; name: string; shapes: Shape[] };

const THUMB_WIDTH = 84;
const THUMB_HEIGHT = 46;
const MANY_OBJECTS = 40;

/** 存过的造型：单帧，而且一起走 */
const isSavedShape = (sequence: ActionSequenceConfig): boolean => isSingleFrame(sequence) && !departsSeparately(sequence);

const poseValuesOf = (blocks: readonly TimelineBlock[]): Map<number, KeyframePose> =>
  new Map<number, KeyframePose>([
    ...liftValuesOf(blocks).map(({ objectId, value }) => [objectId, { v1: value }] as const),
    ...blocks.flatMap((block) => (block.kind === "pose" ? [[block.objectId, block.pose] as const] : [])),
  ]);

/** 造型：这几台在各条动作里摆过的样子，画成从台口看的小图，点一个就照着改，时刻不变 */
export const ShapeGallery = ({ sequence, blocks, objectIds, edit }: {
  sequence: ActionSequenceConfig;
  blocks: readonly TimelineBlock[];
  objectIds: readonly number[];
  edit: BatchEdit;
}) => {
  const { sequences } = useActionBuilder();
  const store = usePoseEditStore();
  const { context, pointOf } = edit;
  const blockIds = blocks.map((block) => block.id);

  const groups = useMemo((): ShapeGroup[] => {
    const picked = new Set(blocks.map((block) => block.id));
    const others = sequences.filter((item) => item.id !== sequence.id);
    const ordered = [sequence, ...others.filter(isSavedShape), ...others.filter((item) => !isSavedShape(item))];
    return ordered.flatMap((item): ShapeGroup[] => {
      const seen = new Set<string>();
      const shapes = poseMoments(item, objectIds).flatMap((moment): Shape[] => {
        const ids = new Set(moment.blocks.map((block) => block.id));
        const values = poseValuesOf(item.blocks.filter((block) => ids.has(block.id)));
        // 有哪台没有升降值，就摆不成这个样子
        if (objectIds.some((id) => values.get(id)?.v1 === undefined)) return [];
        const look = objectIds.map((id) => VIRTUAL_AXIS_IDS.map((axis) => values.get(id)![axis] ?? "").join("/")).join();
        const current = item.id === sequence.id && moment.blocks.some((block) => picked.has(block.id));
        // 一条动作里一模一样的只列一次
        if (seen.has(look) && !current) return [];
        seen.add(look);
        return [{
          key: `${item.id}:${moment.blocks[0]!.id}`,
          name: moment.name ?? (isSingleFrame(item) ? "造型" : `${formatTime(moment.startMs)} s`),
          values,
          heights: objectIds.map((id) => context.baseHeight(id) + (context.liftSign(id) ?? 0) * values.get(id)!.v1!),
          current,
        }];
      });
      return shapes.length > 0 ? [{ id: item.id, name: item.name, shapes }] : [];
    });
  }, [sequence, sequences, blocks, objectIds, context]);

  // 离开这一页、换了选中：指着看的不留着
  useEffect(() => () => store.set({ trial: null }), [store, blocks]);

  const allHeights = groups.flatMap((group) => group.shapes.flatMap((shape) => shape.heights));
  const [low, high] = [Math.min(...allHeights), Math.max(...allHeights)];
  const us = objectIds.map((id) => pointOf(id)?.u ?? 0);
  const [left, right] = [Math.min(...us), Math.max(...us)];
  const x = (u: number) => 8 + ((u - left) / Math.max(1, right - left)) * (THUMB_WIDTH - 16);
  const y = (height: number) => THUMB_HEIGHT - 7 - ((height - low) / Math.max(1, high - low)) * (THUMB_HEIGHT - 14);

  return (
    <div
      className="custom-scrollbar max-h-64 space-y-2 overflow-y-auto"
      onPointerLeave={() => store.set({ trial: null })}
    >
      {groups.map((group) => (
        <section key={group.id} aria-label={group.name}>
          <p className="mb-1 truncate text-body-sm text-muted-foreground">{group.name}</p>
          <div className="grid grid-cols-3 gap-1">
            {group.shapes.map((shape) => (
              <button
                key={shape.key}
                type="button"
                aria-label={`照着 ${group.name} ${shape.name}`}
                aria-pressed={shape.current}
                disabled={shape.current}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "mouse") return;
                  store.set({ trial: new Map(objectIds.map((id) => [id, { ...shape.values.get(id) } as VirtualAxisValues])) });
                }}
                onClick={() => {
                  store.set({ trial: null });
                  edit.commit(edit.ops.shape(shape.name, (id) => shape.values.get(id)), blockIds);
                }}
                className={cn(
                  "rounded-sm bg-input-background pb-1 hover:bg-accent focus-visible:outline-ring",
                  shape.current && "ring-1 ring-primary",
                )}
              >
                <svg viewBox={`0 0 ${THUMB_WIDTH} ${THUMB_HEIGHT}`} className="block w-full" aria-hidden>
                  {objectIds.map((id, i) => {
                    const { v2, v3 } = shape.values.get(id)!;
                    const [cx, cy] = [x(us[i]!), y(shape.heights[i]!)];
                    const color = shape.current ? "var(--primary)" : "var(--foreground)";
                    // 会摆动的画成一条，看得出往哪边斜
                    return v2 !== undefined && v3 !== undefined ? (
                      <path
                        key={id}
                        d="M-7 0H7"
                        transform={`translate(${cx} ${cy}) rotate(${-v2})`}
                        stroke={color}
                        strokeWidth="2.2"
                        strokeLinecap="round"
                      />
                    ) : (
                      <circle key={id} cx={cx} cy={cy} r={objectIds.length > MANY_OBJECTS ? 1.4 : 2.2} fill={color} opacity=".85" />
                    );
                  })}
                </svg>
                <span
                  className={cn(
                    "block truncate px-1 text-center text-[11px] leading-3",
                    shape.current ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {shape.name}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};
