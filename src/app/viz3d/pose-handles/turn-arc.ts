import type { SceneObjectConfig, Vec3, VirtualAxisValues } from "../types";
import type { Matrix } from "@babylonjs/core/Maths/math.vector";
import { angularRateOf, headingRateOf, toFullAxisValues, type PoseKinematics } from "./pose-handle-kinematics";
import { projectPolyline, ringPoint, type CellProjector } from "./pose-handle-layout";
import { distancePt, type Pt } from "./pose-handle-math";
import { poseHandleModel } from "./pose-handle-model";

/** 转动轴这次怎么转：从现在的角度起，画一段带箭头的弧，多转几圈就绕几圈 */
export type TurnArc = {
  objectId: string;
  kind: "yaw" | "heading";
  /** 物体所在的姿态，转动轴写起点的角度 */
  values: VirtualAxisValues;
  /** 带正负的总转角，按虚轴数值 */
  travel: number;
  /** 箭头旁的字，如「↻ 270°」；台数多时不写 */
  label?: string;
};

export type TurnArcLayout = { strokes: Pt[][]; head: Pt[] | null; label: { at: Pt; text: string } | null };

const RAD = Math.PI / 180;
/** 画得下、数得清的圈数，再多的看文字 */
const MAX_DRAWN_TURNS = 4;
/** 每圈往外绕开多少（按半径的比例） */
const TURN_SPREAD = 0.14;
const HEAD_PX = 13;
const HEAD_HALF_PX = 7;
const LABEL_GAP_PX = 18;
const LABEL_CHAR_PX = 7.5;
const LABEL_PADDING_PX = 12;

/** 度数写在弧线外侧，不压着中间的读数和手柄 */
const labelSpot = (tip: Pt, center: Pt | null, text: string): Pt => {
  const distance = center ? distancePt(center, tip) : 0;
  const dir = center && distance > 1
    ? { x: (tip.x - center.x) / distance, y: (tip.y - center.y) / distance } : { x: 1, y: 0 };
  const width = text.length * LABEL_CHAR_PX + LABEL_PADDING_PX;
  return { x: tip.x + dir.x * LABEL_GAP_PX - (width * (1 - dir.x)) / 2, y: tip.y + dir.y * LABEL_GAP_PX };
};

export const layoutTurnArc = (
  arc: TurnArc, config: SceneObjectConfig, parentWorld: Matrix | null, projector: CellProjector,
): TurnArcLayout | null => {
  const input: PoseKinematics = { config, values: toFullAxisValues(arc.values), parentWorld };
  const model = poseHandleModel(arc.kind, input);
  if (!model || model.kind === "lift" || arc.travel === 0) return null;
  const rate = arc.kind === "yaw" ? angularRateOf(input, "v1")?.rate : headingRateOf(input, model.rotationAxis);
  if (!rate) return null;
  // 圈数太多时只画最后几圈，两头的朝向不变
  const extra = Math.max(0, Math.ceil(Math.abs(arc.travel) / 360) - MAX_DRAWN_TURNS) * 360;
  const drawn = Math.sign(arc.travel) * (Math.abs(arc.travel) - extra);
  const total = drawn * rate;
  const turns = Math.abs(drawn) / 360;
  const pointAt = (t: number): Vec3 =>
    ringPoint(model, model.radius * (1 + TURN_SPREAD * Math.max(0, turns - 1) * t), total * t);
  const steps = Math.max(8, Math.ceil(Math.abs(total) / (5 * RAD)));
  const tip = projector.project(pointAt(1));
  // 箭头按屏幕大小画：往回找到离箭头尖一个箭头长的地方，弧线画到那里为止
  let end = steps;
  let base: Pt | null = null;
  if (tip) {
    for (let index = steps - 1; index >= 0; index -= 1) {
      const point = projector.project(pointAt(index / steps));
      if (!point) break;
      base = point;
      end = index;
      if (distancePt(point, tip) >= HEAD_PX) break;
    }
  }
  const strokes = projectPolyline(projector, Array.from({ length: end + 1 }, (_, index) => pointAt(index / steps)));
  let head: Pt[] | null = null;
  if (tip && base) {
    const length = distancePt(base, tip);
    if (length > 1) {
      const dir = { x: (tip.x - base.x) / length, y: (tip.y - base.y) / length };
      const back = { x: tip.x - dir.x * HEAD_PX, y: tip.y - dir.y * HEAD_PX };
      head = [
        tip,
        { x: back.x - dir.y * HEAD_HALF_PX, y: back.y + dir.x * HEAD_HALF_PX },
        { x: back.x + dir.y * HEAD_HALF_PX, y: back.y - dir.x * HEAD_HALF_PX },
      ];
    }
  }
  return {
    strokes,
    head,
    label: tip && arc.label ? { at: labelSpot(tip, projector.project(model.center), arc.label), text: arc.label } : null,
  };
};
