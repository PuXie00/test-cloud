import type { Disposable, SlotRect, ViewportCellId, VirtualAxisId } from "../types";
import { viz3dAxisCssColor } from "../helpers/axes-config";
import type { HandleLayout } from "./pose-handle-layout";
import type { Pt } from "./pose-handle-math";
import type { PoseHandleKind } from "./pose-handle-types";
import type { TurnArcLayout } from "./turn-arc";
import {
  circlePath,
  LABEL_STYLE,
  num,
  polylinePath,
  px,
  setAttr,
  setStyle,
  SVG_NS,
  svgPath,
} from "./overlay-svg";

export type HandleVisualState = "idle" | "hover" | "active" | "blocked";

export type OverlayHandle = {
  layout: HandleLayout;
  state: HandleVisualState;
  /** 拖到行程端点时，手柄变色 */
  atLimit: "min" | "max" | null;
};

export type OverlayDrag = {
  /** 拖到行程限位时的提示 */
  limitLabel: { at: Pt; text: string } | null;
  /** 摆动轴吸附到水平时的提示 */
  levelLabel: { at: Pt; text: string } | null;
  /** 转过的扇形 */
  sweep: Pt[] | null;
};

/** 手柄旁的虚轴切换的一格（画布坐标） */
export type OverlaySwitchChip = {
  axis: VirtualAxisId;
  text: string;
  /** 正出着这根轴的手柄 */
  active: boolean;
  hover: boolean;
  rect: SlotRect;
};

export type OverlayCell = {
  id: ViewportCellId;
  /** 画布坐标 */
  rect: SlotRect;
  handles: OverlayHandle[];
  drag: OverlayDrag | null;
  switcher: OverlaySwitchChip[];
  issueOutlines: Pt[][];
  turnArcs: TurnArcLayout[];
};

type HandleElements = {
  group: SVGGElement;
  outline: SVGPathElement;
  stroke: SVGPathElement;
  fill: SVGPathElement;
};

type CellLayer = {
  root: HTMLDivElement;
  svg: SVGSVGElement;
  issueOutline: SVGPathElement;
  arcOutline: SVGPathElement;
  arcStroke: SVGPathElement;
  arcHeads: SVGPathElement;
  arcLabels: HTMLDivElement;
  sweep: SVGPathElement;
  handles: Map<string, HandleElements>;
  limitLabel: HTMLDivElement;
  levelLabel: HTMLDivElement;
  switcher: HTMLDivElement;
};

const SWITCH_STYLE: Partial<CSSStyleDeclaration> = {
  position: "absolute",
  boxSizing: "border-box",
  borderRadius: "4px",
  fontSize: "11px",
  lineHeight: "18px",
  textAlign: "center",
  whiteSpace: "nowrap",
  overflow: "hidden",
  pointerEvents: "none",
  boxShadow: "0 1px 3px rgba(0, 0, 0, 0.35)",
};

/** 手柄颜色：摆动弧按它摆动的世界轴着色（和坐标轴一致），升降、旋转、偏转用主题主色 */
const handleColor = (kind: PoseHandleKind): string => {
  if (kind === "tiltX") return viz3dAxisCssColor("x");
  if (kind === "tiltY") return viz3dAxisCssColor("z");
  return "var(--primary)";
};

/**
 * 位姿手柄叠加层：每个可见格各画一份，和测量标尺一样画在模型上面、不被遮挡，
 * DOM 按格 / 按手柄复用，只在值变了时写属性。
 */
export class PoseHandleOverlay implements Disposable {
  private readonly root: HTMLDivElement;
  private readonly cells = new Map<ViewportCellId, CellLayer>();

  constructor(host: HTMLElement) {
    this.root = document.createElement("div");
    this.root.dataset.testid = "pose-handle-overlay";
    Object.assign(this.root.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "10",
      overflow: "hidden",
    });
    host.appendChild(this.root);
  }

  render(cells: readonly OverlayCell[]): void {
    const visible = new Set(cells.map((cell) => cell.id));
    for (const [id, layer] of this.cells) {
      if (!visible.has(id)) setStyle(layer.root, "display", "none");
    }
    for (const cell of cells) this.renderCell(cell);
  }

  dispose(): void {
    this.cells.clear();
    this.root.remove();
  }

  private renderCell(cell: OverlayCell): void {
    const layer = this.ensureCell(cell.id);
    const show = cell.handles.length > 0 || cell.drag !== null || cell.issueOutlines.length > 0 || cell.turnArcs.length > 0;
    setStyle(layer.root, "display", show ? "block" : "none");
    const offset: Pt = { x: cell.rect.left, y: cell.rect.top };
    this.renderSwitcher(layer.switcher, show ? cell.switcher : [], offset);
    setAttr(layer.issueOutline, "d", cell.issueOutlines.map((edge) => polylinePath(edge, offset)).join(" "));
    this.renderTurnArcs(layer, show ? cell.turnArcs : [], offset, cell.rect);
    if (!show) {
      // 收起时把手柄也去掉：下次出来的是新的一组，不留旧的
      for (const elements of layer.handles.values()) elements.group.remove();
      layer.handles.clear();
      return;
    }
    setStyle(layer.root, "left", px(cell.rect.left));
    setStyle(layer.root, "top", px(cell.rect.top));
    setStyle(layer.root, "width", px(cell.rect.width));
    setStyle(layer.root, "height", px(cell.rect.height));

    const live = new Set<string>();
    for (const handle of cell.handles) {
      live.add(handle.layout.key);
      this.renderHandle(layer, handle, offset);
    }
    for (const [key, elements] of layer.handles) {
      if (live.has(key)) continue;
      elements.group.remove();
      layer.handles.delete(key);
    }

    const drag = cell.drag;
    setAttr(layer.sweep, "d", drag?.sweep ? polylinePath(drag.sweep, offset, true) : "");
    this.renderLabel(layer.limitLabel, drag?.limitLabel ?? null, offset, cell.rect);
    this.renderLabel(layer.levelLabel, drag?.levelLabel ?? null, offset, cell.rect);
  }

  /** 转动轴这次怎么转：弧线、箭头和旁边的度数，标签按下标复用 */
  private renderTurnArcs(layer: CellLayer, arcs: readonly TurnArcLayout[], offset: Pt, rect: SlotRect): void {
    const lines = arcs.flatMap((arc) => arc.strokes.map((points) => polylinePath(points, offset))).join(" ");
    const heads = arcs.flatMap((arc) => (arc.head ? [polylinePath(arc.head, offset, true)] : [])).join(" ");
    setAttr(layer.arcOutline, "d", `${lines} ${heads}`.trim());
    setAttr(layer.arcStroke, "d", lines);
    setAttr(layer.arcHeads, "d", heads);
    const labels = arcs.flatMap((arc) => (arc.label ? [arc.label] : []));
    while (layer.arcLabels.children.length > labels.length) layer.arcLabels.lastElementChild?.remove();
    labels.forEach((label, index) => {
      let element = layer.arcLabels.children[index] as HTMLDivElement | undefined;
      if (!element) {
        element = document.createElement("div");
        Object.assign(element.style, { ...LABEL_STYLE, background: "var(--muted)", color: "var(--foreground)" });
        element.dataset.testid = "turn-arc-label";
        layer.arcLabels.appendChild(element);
      }
      this.renderLabel(element, label, offset, rect);
    });
  }

  /** 手柄旁的虚轴切换：一格一个 div，按下标复用 */
  private renderSwitcher(container: HTMLDivElement, chips: readonly OverlaySwitchChip[], offset: Pt): void {
    while (container.children.length > chips.length) container.lastElementChild?.remove();
    chips.forEach((chip, index) => {
      let element = container.children[index] as HTMLDivElement | undefined;
      if (!element) {
        element = document.createElement("div");
        Object.assign(element.style, SWITCH_STYLE);
        element.dataset.testid = "pose-handle-switch";
        container.appendChild(element);
      }
      if (element.textContent !== chip.text) element.textContent = chip.text;
      element.dataset.axis = chip.axis;
      element.dataset.active = String(chip.active);
      setStyle(element, "left", px(chip.rect.left - offset.x));
      setStyle(element, "top", px(chip.rect.top - offset.y));
      setStyle(element, "width", px(chip.rect.width));
      setStyle(element, "height", px(chip.rect.height));
      setStyle(element, "color", chip.active ? "var(--primary-foreground)" : "var(--foreground)");
      setStyle(
        element,
        "background",
        chip.active ? "var(--primary)" : chip.hover ? "var(--accent)" : "var(--muted)",
      );
    });
  }

  /** 标签放在手柄旁边；快出格子时往回收，整段文字都看得见 */
  private renderLabel(
    element: HTMLDivElement,
    label: { at: Pt; text: string } | null,
    offset: Pt,
    rect: SlotRect,
  ): void {
    if (!label) {
      setStyle(element, "display", "none");
      return;
    }
    if (element.textContent !== label.text) element.textContent = label.text;
    setStyle(element, "display", "block");
    const margin = 4;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = Math.min(Math.max(label.at.x - offset.x, margin), rect.width - width - margin);
    const top = Math.min(Math.max(label.at.y - offset.y, height / 2 + margin), rect.height - height / 2 - margin);
    setStyle(element, "left", px(Math.max(margin, left)));
    setStyle(element, "top", px(top));
  }

  private renderHandle(layer: CellLayer, handle: OverlayHandle, offset: Pt): void {
    const elements = this.ensureHandle(layer, handle.layout.key);
    const { layout, state, atLimit } = handle;
    const blocked = state === "blocked";
    const color = blocked ? "var(--muted-foreground)" : atLimit ? "var(--warning)" : handleColor(layout.kind);
    const width = state === "active" ? 3.5 : state === "hover" ? 3.2 : 2.4;

    const strokes = [...layout.strokes.map((points) => polylinePath(points, offset))].join(" ");
    const fills = [
      ...layout.fills.map((points) => polylinePath(points, offset, true)),
      ...layout.knobs.map((knob) => circlePath(knob, knob.r, offset)),
    ].join(" ");
    setAttr(elements.outline, "d", `${strokes} ${fills}`.trim());
    setAttr(elements.outline, "stroke-width", num(width + 3));
    setAttr(elements.stroke, "d", strokes);
    setAttr(elements.stroke, "stroke", color);
    setAttr(elements.stroke, "stroke-width", num(width));
    setAttr(elements.stroke, "stroke-dasharray", blocked ? "5 4" : "none");
    setAttr(elements.fill, "d", fills);
    setAttr(elements.fill, "fill", color);
    const opacity = blocked ? "0.75" : state === "idle" ? "0.92" : "1";
    if (elements.group.getAttribute("opacity") !== opacity) elements.group.setAttribute("opacity", opacity);
    elements.group.dataset.kind = layout.kind;
    elements.group.dataset.state = state;
  }

  private ensureCell(id: ViewportCellId): CellLayer {
    const existing = this.cells.get(id);
    if (existing) return existing;
    const root = document.createElement("div");
    root.dataset.cellId = id;
    Object.assign(root.style, { position: "absolute", overflow: "hidden" });
    const svg = document.createElementNS(SVG_NS, "svg");
    Object.assign(svg.style, { position: "absolute", inset: "0", width: "100%", height: "100%", overflow: "visible" });

    const sweep = document.createElementNS(SVG_NS, "path");
    sweep.setAttribute("fill", "var(--primary)");
    sweep.setAttribute("fill-opacity", "0.16");
    sweep.setAttribute("stroke", "var(--primary)");
    sweep.setAttribute("stroke-opacity", "0.5");
    sweep.setAttribute("stroke-width", "1");
    const issueOutline = svgPath({ fill: "none", stroke: "var(--destructive)", "stroke-width": "1.6" });
    issueOutline.dataset.testid = "action-issue-outline";
    const arcOutline = svgPath({
      fill: "var(--background)", stroke: "var(--background)", "stroke-width": "6",
      "stroke-opacity": "0.7", "fill-opacity": "0", "stroke-linecap": "round", "stroke-linejoin": "round",
    });
    const arcStroke = svgPath({ fill: "none", stroke: "var(--primary)", "stroke-width": "2.6", "stroke-linecap": "round" });
    arcStroke.dataset.testid = "turn-arc";
    const arcHeads = svgPath({ fill: "var(--primary)", stroke: "none" });
    svg.append(issueOutline, arcOutline, arcStroke, arcHeads, sweep);

    const labelStyle = { ...LABEL_STYLE, background: "var(--muted)", color: "var(--warning)", display: "none" };
    const limitLabel = document.createElement("div");
    Object.assign(limitLabel.style, labelStyle);
    limitLabel.dataset.testid = "pose-handle-limit";
    const levelLabel = document.createElement("div");
    Object.assign(levelLabel.style, labelStyle);
    levelLabel.dataset.testid = "pose-handle-level";

    const switcher = document.createElement("div");
    switcher.dataset.testid = "pose-handle-switcher";

    const arcLabels = document.createElement("div");
    root.append(svg, arcLabels, limitLabel, levelLabel, switcher);
    this.root.appendChild(root);
    const layer: CellLayer = {
      root, svg, issueOutline, arcOutline, arcStroke, arcHeads, arcLabels, sweep,
      handles: new Map(), limitLabel, levelLabel, switcher,
    };
    this.cells.set(id, layer);
    return layer;
  }

  private ensureHandle(layer: CellLayer, key: string): HandleElements {
    const existing = layer.handles.get(key);
    if (existing) return existing;
    const group = document.createElementNS(SVG_NS, "g");
    group.dataset.handle = key;
    const path = svgPath;
    // 深色描边：浅色模型、网格上都看得清
    const outline = path({
      fill: "var(--background)",
      stroke: "var(--background)",
      "stroke-opacity": "0.8",
      "fill-opacity": "0.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    const stroke = path({ fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" });
    const fill = path({ stroke: "none" });
    group.append(outline, stroke, fill);
    layer.svg.appendChild(group);
    const elements: HandleElements = { group, outline, stroke, fill };
    layer.handles.set(key, elements);
    return elements;
  }
}
