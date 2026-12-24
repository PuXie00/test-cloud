export { WIZARD_STEPS } from "./wizard-state";
export {
  CONTROL_TYPE_DEFINITIONS,
  defaultShapeDimensions,
  MOTION_DEFAULTS,
  PALETTE_SHAPE_DEFINITIONS,
  SHAPE_DEFINITIONS,
  SHAPE_FIELD_KEYS,
  ensureMinimumAxes,
  getShapeFieldKeys,
  toEngineDimensions,
} from "./config-descriptors";

/** @deprecated 驱动轴均为升降吊点；key 现为物体内索引字符串，勿再用语义预设 */
export const MANUAL_AXIS_PRESETS: { key: string; label: string }[] = [];

/** 第一个是没配颜色时的灰。其余用来分组认物体：色觉障碍也分得开，不和绿 / 黄 / 红这些状态色混 */
export const OBJECT_COLORS = [
  "#869398",
  "#2286ee",
  "#d0bd03",
  "#8e5cbc",
  "#008a7e",
  "#f360b4",
  "#a15a16",
  "#5aa20d",
];
