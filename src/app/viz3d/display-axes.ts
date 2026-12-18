/**
 * 界面上的 X / Y / Z。
 *
 * 场景（Babylon）是 y 朝上；界面按 PLC 的叫法 z 朝上：界面 Y = 场景 z（前后），界面 Z = 场景 y（高度）。
 * 工程数据、引擎和 PLC 换算都按场景分量存取，只有显示和输入换字母：表单绑定 `scene`，显示 `letter`。
 * 颜色跟字母走（X 红、Y 绿、Z 蓝），3D 坐标轴和手柄的颜色见 helpers/axes-config。
 */
export type SceneAxis = "x" | "y" | "z";

export type DisplayAxis = {
  /** 工程数据和引擎里的分量 */
  readonly scene: SceneAxis;
  /** 界面上的字母 */
  readonly letter: "X" | "Y" | "Z";
  readonly name: "左右" | "前后" | "高度";
  /** 字母前缀的颜色（行内 style 用） */
  readonly color: string;
  /** 同一颜色的文字类名 */
  readonly colorClass: string;
};

const X: DisplayAxis = { scene: "x", letter: "X", name: "左右", color: "var(--destructive)", colorClass: "text-destructive" };
const Y: DisplayAxis = { scene: "z", letter: "Y", name: "前后", color: "var(--show)", colorClass: "text-show" };
const Z: DisplayAxis = { scene: "y", letter: "Z", name: "高度", color: "var(--primary)", colorClass: "text-primary" };

/** 界面顺序：X、Y、Z */
export const DISPLAY_AXES: readonly DisplayAxis[] = [X, Y, Z];

/** 场景分量 → 界面上的轴 */
export const DISPLAY_AXIS_BY_SCENE: Readonly<Record<SceneAxis, DisplayAxis>> = { x: X, y: Z, z: Y };

/** 只取给定的场景分量，按界面顺序排 */
export const displayAxesOf = (sceneAxes: readonly SceneAxis[]): DisplayAxis[] =>
  DISPLAY_AXES.filter((axis) => sceneAxes.includes(axis.scene));
