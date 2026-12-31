import { ArrowLeftRight } from "lucide-react";
import { useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { cn } from "@/app/components/ui/utils";
import { targetWindow } from "@/app/display/target-window";
import { TOUCH_AVAILABLE_QUERY, useMediaQuery } from "@/app/display/use-media-query";
import type { TimelineBlock } from "@/app/project/action-sequence/types";
import { shapeHandlesOf, type ShapeHandle } from "../batch-ops";
import type { MirrorKind } from "../pose-edit-ops";
import type { StageView } from "../pose-edit-store";
import { stageShares, type StageAxis, type StageOrder, type StagePoint } from "../stage-points";
import { followDragPointer } from "../timeline/follow-drag-pointer";
import { dragThresholdOf, isAdditiveClick } from "../timeline/suppress-click";
import { AlternateIcon, CopySideIcon, FlattenIcon, FlipIcon, InvertPickIcon, MirrorPickIcon } from "./stage-map-icons";
import {
  HEAD_PX, heightRangeOf, MAP_WIDTH, profileHeightAt, profileOf, sideLayout, topLayout, TOUCH_HEAD_PX,
  type HeightRange,
} from "./stage-map-layout";
import type { StageGroup } from "./use-stage-group";

/** 小图里手指抖这么多还算点 */
const MAP_DRAG_PX = 8;
/** 点偏了也算点中最近的一台 */
const PICK_RADIUS_PX = 14;
/** 圆心拖到这么近就落在那一台上 */
const PIVOT_SNAP_PX = 13;
const HANDLE_RADIUS_PX = 18;
/** 横着拖过这么多，拱顶才跟过去 */
const PEAK_DRAG_PX = 14;
const LIFT_STEP_MM = 50;
const FINE_LIFT_STEP_MM = 10;
const SWEEP_STEP_DEG = 15;

const VIEWS: readonly { id: StageView; label: string; title: string }[] = [
  { id: "top", label: "顶", title: "顶视：挑哪几台、谁先谁后" },
  { id: "front", label: "前", title: "前视：左右方向的高低" },
  { id: "side", label: "侧", title: "右视：前后方向的高低" },
];
const HANDLE_SHARE: Record<ShapeHandle, number> = { start: 0, middle: 0.5, end: 1 };

type Place = { x: number; y: number };
type Box = { from: Place; to: Place };
type Bend = { handle: ShapeHandle; upMm: number; peak: number; range: HeightRange };

type StageMapProps = {
  stage: StageGroup;
  blocks: readonly TimelineBlock[];
  selectedIds: ReadonlySet<number>;
  view: StageView;
  onViewChange: (view: StageView) => void;
  /** 画出来的先后：方向或圆心；没有规律时为 null */
  order: StageOrder | null;
  onChoose: (objectIds: readonly number[]) => void;
  /** 隔一个：再按换下一种 */
  onAlternate: () => void;
  /** 左右对称的也选上以后有哪几台 */
  withPartners: readonly number[];
  /** 拖先后、拉造型：拖动中连续调用，松手 onDragEnd(true)，中断 onDragEnd(false) */
  onOrderDrag: (order: StageOrder) => void;
  onBend: (handle: ShapeHandle, upMm: number, axis: StageAxis, peak: number) => void;
  onDragEnd: (keep: boolean) => void;
  onFlatten: () => void;
  onFlip: () => void;
  onMirror: (kind: MirrorKind, axis: StageAxis) => void;
};

const toolClass =
  "inline-flex h-6 w-8 items-center justify-center rounded-sm text-foreground/85 hover:bg-accent focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-30 any-pointer-coarse:h-10 any-pointer-coarse:w-9";

const Tool = ({ label, title = label, disabled, onClick, children }: {
  label: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) => (
  <button type="button" className={toolClass} aria-label={label} title={title} disabled={disabled} onClick={onClick}>
    {children}
  </button>
);

const middle = (values: readonly number[]): number => (Math.min(...values) + Math.max(...values)) / 2;

/** 先后画在顶视上：扫过去是一支箭，从一点散开是圆心。拖它接着调 */
const OrderMark = ({ order, points, toMap, dot, top, height, movable }: {
  order: Exclude<StageOrder, { kind: "random" }>;
  points: readonly StagePoint[];
  toMap: (point: Pick<StagePoint, "u" | "w">) => Place;
  dot: number;
  top: number;
  height: number;
  movable: boolean;
}) => {
  const hit = movable ? { "data-order-handle": "", className: order.kind === "ring" ? "cursor-move" : "cursor-grab" } : { pointerEvents: "none" as const };
  if (order.kind === "ring") {
    const { x, y } = toMap(order);
    return (
      <g {...hit}>
        <circle cx={x} cy={y} r={16} fill="transparent" />
        {order.flat ? (
          <path d={`M${x} ${top + 2}V${height - 3}`} stroke="var(--foreground)" strokeWidth="1.5" strokeDasharray="3 3" />
        ) : (
          <circle cx={x} cy={y} r={dot + 5} fill="none" stroke="var(--foreground)" strokeWidth="1.5" strokeDasharray="3 3" />
        )}
        <circle cx={x} cy={y} r={3.4} fill="var(--foreground)" stroke="var(--input-background)" strokeWidth="1.5" />
      </g>
    );
  }
  const us = points.map((point) => point.u);
  const ws = points.map((point) => point.w);
  const [du, dw] = [Math.cos((order.deg * Math.PI) / 180), Math.sin((order.deg * Math.PI) / 180)];
  const halfOf = (values: readonly number[], along: number) =>
    Math.abs(along) > 0.01 ? (Math.max(...values) - Math.min(...values)) / 2 / Math.abs(along) : Infinity;
  const reach = Math.min(halfOf(us, du), halfOf(ws, dw));
  const center = { u: middle(us), w: middle(ws) };
  const tail = toMap({ u: center.u - du * reach, w: center.w - dw * reach });
  const head = toMap({ u: center.u + du * reach, w: center.w + dw * reach });
  const turn = (Math.atan2(head.y - tail.y, head.x - tail.x) * 180) / Math.PI;
  return (
    <g {...hit}>
      <path
        d={`M${tail.x} ${tail.y}L${head.x} ${head.y}`}
        stroke="var(--foreground)"
        strokeWidth="1.6"
        opacity=".85"
        pointerEvents="none"
      />
      <circle cx={head.x} cy={head.y} r={16} fill="transparent" />
      <path
        d="M7 0-4-5.5V5.5Z"
        transform={`translate(${head.x} ${head.y}) rotate(${turn})`}
        fill="var(--foreground)"
        stroke="var(--input-background)"
        strokeWidth="1.5"
      />
    </g>
  );
};

/**
 * 小图：这一组在舞台上的样子。顶视挑哪几台、看谁先谁后；前视、侧视看高低，拉中间成拱、拉一头成斜。
 * 点、框、行列头都是换人，时刻不变；按住 Ctrl 或「选择」是加选。
 */
export const StageMap = ({
  stage, blocks, selectedIds, view: wantedView, onViewChange, order, onChoose, onAlternate, withPartners,
  onOrderDrag, onBend, onDragEnd, onFlatten, onFlip, onMirror,
}: StageMapProps) => {
  const readOnly = useReadOnlyScope();
  const headPx = useMediaQuery(TOUCH_AVAILABLE_QUERY) ? TOUCH_HEAD_PX : HEAD_PX;
  const svgRef = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [bend, setBend] = useState<Bend | null>(null);
  // 拱顶挪到了哪，这一批选着时就留在哪
  const [placedPeak, setPlacedPeak] = useState<{ key: string; peak: number } | null>(null);

  const { members, heights, atMsOf, moments } = stage;
  const layout = useMemo(() => topLayout(members, headPx), [members, headPx]);
  const { grid, height, headLeft, headTop, columnWidth, rowHeight, rowsTop, dot } = layout;
  const selected = members.filter((point) => selectedIds.has(point.id));
  // 只会转的没有高低可看
  const view: StageView = heights.size > 1 ? wantedView : "top";

  const axis: StageAxis = view === "side" ? "w" : "u";
  const side = sideLayout(
    members.map((point) => point[axis]),
    bend?.range ?? heightRangeOf(heights.size > 0 ? [...heights.values()].flat() : [0]),
    height,
  );
  const places = members.flatMap((point): (Place & { id: number })[] =>
    view === "top"
      ? [{ id: point.id, ...layout.toMap(point) }]
      : (heights.get(point.id) ?? []).map((value) => ({ id: point.id, x: side.toX(point[axis]), y: side.toY(value) })),
  );

  // 前视、侧视：选中的那几台的平均高低连成一条线，两头和中间是拉点
  const shares = stageShares(selected, axis);
  const profile =
    view === "top"
      ? []
      : profileOf(selected.flatMap((point) => (heights.get(point.id) ?? []).map((value) => ({ share: shares.get(point.id)!, height: value }))));
  const ends = [Math.min(...selected.map((point) => point[axis])), Math.max(...selected.map((point) => point[axis]))] as const;
  const shareX = (share: number) => side.toX(ends[0] + share * (ends[1] - ends[0]));
  const bendable = profile.length > 1;
  const batchKey = `${view}:${blocks.map((block) => block.id).join()}`;
  const peak = bend?.handle === "middle" ? bend.peak : placedPeak?.key === batchKey ? placedPeak.peak : 0.5;

  // 圈里的数字：第几批到
  const ranks = new Map([...new Set(atMsOf.values())].sort((a, b) => a - b).map((atMs, i) => [atMs, i + 1]));
  const showRanks = view === "top" && moments.length === 1 && ranks.size > 1 && dot >= 7;
  const drawnOrder = view === "top" && order && order.kind !== "random" && selected.length > 2 ? order : null;

  const placeOf = ({ clientX, clientY }: { clientX: number; clientY: number }): Place => {
    const rect = svgRef.current!.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / (rect.width || MAP_WIDTH)) * MAP_WIDTH,
      y: ((clientY - rect.top) / (rect.height || height)) * height,
    };
  };
  const nearestTo = (at: Place, withinPx: number) =>
    places
      .map((place) => ({ id: place.id, distance: Math.hypot(place.x - at.x, place.y - at.y) }))
      .filter((place) => place.distance < withinPx)
      .sort((a, b) => a.distance - b.distance)[0]?.id;

  const choose = (ids: readonly number[], additive: boolean) => {
    if (!additive) {
      onChoose(ids);
      return;
    }
    const now = selected.map((point) => point.id);
    onChoose(
      ids.every((id) => selectedIds.has(id)) ? now.filter((id) => !ids.includes(id)) : [...new Set([...now, ...ids])],
    );
  };

  const dragShape = (event: PointerEvent, handle: ShapeHandle) => {
    const start = placeOf(event);
    const range = heightRangeOf([...heights.values()].flat());
    const { mmPerPx } = sideLayout([0], range, height);
    const stops = handle === "middle" ? [0.5, ...profile.map((point) => point.share).filter((share) => share > 0.05 && share < 0.95)] : [];
    let last = { upMm: 0, peak };
    setBend({ handle, ...last, range });
    const finish = (keep: boolean) => {
      setBend(null);
      if (keep && handle === "middle") setPlacedPeak({ key: batchKey, peak: last.peak });
      onDragEnd(keep);
    };
    followDragPointer(
      targetWindow(event.currentTarget),
      event.pointerId,
      (move) => {
        const at = placeOf(move);
        const step = move.altKey ? FINE_LIFT_STEP_MM : LIFT_STEP_MM;
        const upMm = Math.round(((start.y - at.y) * mmPerPx) / step) * step;
        const aim = (at.x - shareX(0)) / (shareX(1) - shareX(0));
        const nextPeak =
          stops.length > 0 && Math.abs(at.x - start.x) > PEAK_DRAG_PX
            ? stops.reduce((best, share) => (Math.abs(share - aim) < Math.abs(best - aim) ? share : best))
            : last.peak;
        if (upMm === last.upMm && nextPeak === last.peak) return;
        last = { upMm, peak: nextPeak };
        setBend({ handle, ...last, range });
        onBend(handle, upMm, axis, nextPeak);
      },
      () => finish(true),
      () => finish(false),
    );
  };

  const dragOrder = (event: PointerEvent, from: Exclude<StageOrder, { kind: "random" }>) => {
    const center = { u: middle(selected.map((point) => point.u)), w: middle(selected.map((point) => point.w)) };
    let last = "";
    followDragPointer(
      targetWindow(event.currentTarget),
      event.pointerId,
      (move) => {
        const at = placeOf(move);
        const aim = layout.toStage(at);
        const snapped = members.find((point) => point.id === nearestTo(at, PIVOT_SNAP_PX));
        const next: StageOrder =
          from.kind === "sweep"
            ? {
                kind: "sweep",
                deg: Math.round((Math.atan2(aim.w - center.w, aim.u - center.u) * 180) / Math.PI / SWEEP_STEP_DEG) * SWEEP_STEP_DEG,
              }
            : { kind: "ring", u: snapped?.u ?? aim.u, w: snapped?.w ?? aim.w, inward: from.inward, flat: false };
        const key = JSON.stringify(next);
        if (key === last) return;
        last = key;
        onOrderDrag(next);
      },
      () => onDragEnd(true),
      () => onDragEnd(false),
    );
  };

  /** 点行头、列头选整排整列；从一个拖到另一个，中间的都选上 */
  const dragLines = (event: PointerEvent, kind: "column" | "row", from: number) => {
    const additive = isAdditiveClick(event);
    const lines = kind === "column" ? grid.columns : grid.rows;
    let to = from;
    const show = () => {
      const [first, last] = [Math.min(from, to), Math.max(from, to)];
      setBox(
        kind === "column"
          ? {
              from: { x: headLeft + first * columnWidth + 2, y: headTop },
              to: { x: headLeft + (last + 1) * columnWidth - 2, y: height },
            }
          : {
              from: { x: headLeft, y: rowsTop + first * rowHeight + 1 },
              to: { x: MAP_WIDTH, y: rowsTop + (last + 1) * rowHeight - 1 },
            },
      );
    };
    show();
    followDragPointer(
      targetWindow(event.currentTarget),
      event.pointerId,
      (move) => {
        const at = placeOf(move);
        const index = Math.floor(kind === "column" ? (at.x - headLeft) / columnWidth : (at.y - rowsTop) / rowHeight);
        to = Math.max(0, Math.min(lines.length - 1, index));
        show();
      },
      () => {
        setBox(null);
        choose(lines.slice(Math.min(from, to), Math.max(from, to) + 1).flat(), additive);
      },
      () => setBox(null),
    );
  };

  const dragBox = (event: PointerEvent) => {
    const additive = isAdditiveClick(event);
    const start = placeOf(event);
    const thresholdPx = Math.min(MAP_DRAG_PX, dragThresholdOf(event));
    let moved = false;
    followDragPointer(
      targetWindow(event.currentTarget),
      event.pointerId,
      (move) => {
        const at = placeOf(move);
        if (!moved && Math.hypot(at.x - start.x, at.y - start.y) < thresholdPx) return;
        moved = true;
        setBox({ from: start, to: at });
      },
      (up) => {
        setBox(null);
        const end = placeOf(up);
        if (!moved) {
          const near = nearestTo(end, Math.max(PICK_RADIUS_PX, dot * 1.7));
          if (near !== undefined) choose([near], additive);
          return;
        }
        const between = (value: number, a: number, b: number) => value >= Math.min(a, b) && value <= Math.max(a, b);
        const inside = places.filter(({ x, y }) => between(x, start.x, end.x) && between(y, start.y, end.y));
        if (inside.length > 0) choose([...new Set(inside.map((place) => place.id))], additive);
      },
      () => setBox(null),
    );
  };

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    const view = targetWindow(event.currentTarget);
    // 输入框里填了一半的先算数，再换人；触屏要自己让它失焦
    const active = event.currentTarget.ownerDocument.activeElement;
    if (active instanceof view.HTMLElement) active.blur();
    const target = event.target instanceof view.Element ? event.target : null;
    const handle = target?.closest("[data-shape-handle]")?.getAttribute("data-shape-handle") as ShapeHandle | null | undefined;
    if (handle) {
      dragShape(event, handle);
      return;
    }
    if (drawnOrder && target?.closest("[data-order-handle]")) {
      dragOrder(event, drawnOrder);
      return;
    }
    const line = target?.closest("[data-column], [data-row]");
    const column = line?.getAttribute("data-column");
    if (column) dragLines(event, "column", Number(column));
    else if (line) dragLines(event, "row", Number(line.getAttribute("data-row")));
    else dragBox(event);
  };

  const [startName, endName] = view === "side" ? ["后", "前"] : ["左", "右"];
  const everyPose = blocks.every((block) => block.kind === "pose");
  const lineClass = (ids: readonly number[]) =>
    cn("cursor-pointer hover:text-primary", ids.every((id) => selectedIds.has(id)) ? "text-primary" : "text-muted-foreground/60");

  return (
    <section aria-label="小图" className="mb-2 rounded-md bg-muted p-3">
      <div className="mb-1.5 flex items-center justify-between">
        <div role="tablist" aria-label="小图看哪面" className="flex rounded-sm bg-input-background">
          {VIEWS.filter((item) => item.id === "top" || heights.size > 1).map((item) => (
            // 不用原生 button：换面只是看，没有编辑权限时也能换
            <div
              key={item.id}
              role="tab"
              tabIndex={0}
              aria-selected={view === item.id}
              title={item.title}
              onClick={() => onViewChange(item.id)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                onViewChange(item.id);
              }}
              className={cn(
                "flex h-6 w-8 cursor-pointer select-none items-center justify-center rounded-sm text-body-sm outline-none focus-visible:ring-2 focus-visible:ring-ring any-pointer-coarse:h-10 any-pointer-coarse:w-9",
                view === item.id ? "bg-accent text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </div>
          ))}
        </div>
        <div className="flex">
          {view === "top" ? (
            <>
              <Tool label="隔一个" title="隔一个；再按换一种隔法" onClick={onAlternate}>
                <AlternateIcon line={grid.columns.length < 2 || grid.rows.length < 2} />
              </Tool>
              <Tool
                label="左右对称的也选上"
                disabled={withPartners.length === selected.length}
                onClick={() => onChoose(withPartners)}
              >
                <MirrorPickIcon />
              </Tool>
              <Tool
                label="换成其余的"
                title="换成这组里其余的"
                disabled={selected.length === members.length}
                onClick={() => onChoose(members.filter((point) => !selectedIds.has(point.id)).map((point) => point.id))}
              >
                <InvertPickIcon />
              </Tool>
            </>
          ) : (
            <>
              <Tool label="拉平" title="拉平到平均高度" onClick={onFlatten}><FlattenIcon /></Tool>
              <Tool label="上下翻" onClick={onFlip}><FlipIcon /></Tool>
              <Tool label={`${startName}${endName}对调`} disabled={!everyPose} onClick={() => onMirror("swap", axis)}>
                <ArrowLeftRight className="size-4" aria-hidden />
              </Tool>
              <Tool label={`${endName}边照${startName}边`} disabled={!everyPose} onClick={() => onMirror("start", axis)}>
                <CopySideIcon />
              </Tool>
              <Tool label={`${startName}边照${endName}边`} disabled={!everyPose} onClick={() => onMirror("end", axis)}>
                <CopySideIcon flip />
              </Tool>
            </>
          )}
        </div>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${MAP_WIDTH} ${height}`}
        role="group"
        aria-label={VIEWS.find((item) => item.id === view)!.title}
        data-stage-view={view}
        onPointerDown={handlePointerDown}
        style={{ height }}
        // 单指归小图，双指留给面板滚动
        className="block w-full touch-pinch-zoom select-none rounded-sm bg-input-background"
      >
        {view === "top" && headTop > 0
          ? grid.columns.map((ids, column) => (
              <g key={`column-${ids[0]}`} data-column={column} className={lineClass(ids)}>
                <rect x={headLeft + column * columnWidth} y={0} width={columnWidth} height={headTop} fill="transparent" />
                <rect
                  x={headLeft + (column + 0.5) * columnWidth - Math.min(12, columnWidth * 0.32)}
                  y={headTop / 2 - 2}
                  width={Math.min(24, columnWidth * 0.64)}
                  height={4}
                  rx={2}
                  fill="currentColor"
                />
              </g>
            ))
          : null}
        {view === "top" && headLeft > 0
          ? grid.rows.map((ids, row) => (
              <g key={`row-${ids[0]}`} data-row={row} className={lineClass(ids)}>
                <rect x={0} y={rowsTop + row * rowHeight} width={headLeft} height={rowHeight} fill="transparent" />
                <rect
                  x={headLeft / 2 - 2}
                  y={rowsTop + (row + 0.5) * rowHeight - Math.min(9, rowHeight * 0.32)}
                  width={4}
                  height={Math.min(18, rowHeight * 0.64)}
                  rx={2}
                  fill="currentColor"
                />
              </g>
            ))
          : null}
        {bendable ? (
          <polyline
            points={profile.map((point) => `${shareX(point.share)},${side.toY(point.height)}`).join(" ")}
            fill="none"
            stroke="var(--primary)"
            strokeWidth="1.5"
            strokeDasharray="4 3"
            opacity=".8"
            pointerEvents="none"
          />
        ) : null}
        {places.map(({ id, x, y }, index) => {
          const on = selectedIds.has(id);
          const radius = view === "top" ? dot : Math.min(6, dot);
          const look = {
            fill: on ? "var(--primary)" : "transparent",
            stroke: on ? "var(--primary)" : "var(--muted-foreground)",
            strokeWidth: 1.4,
            opacity: on || view === "top" ? 1 : 0.6,
          };
          const rank = showRanks ? ranks.get(atMsOf.get(id) ?? NaN) : undefined;
          return (
            <g key={`${id}-${index}`} data-stage-dot={id} data-on={on ? "" : undefined} className="cursor-pointer">
              {members.find((point) => point.id === id)?.box ? (
                <rect x={x - radius} y={y - radius * 0.7} width={radius * 2} height={radius * 1.4} rx={2} {...look} />
              ) : (
                <circle cx={x} cy={y} r={radius} {...look} />
              )}
              {rank === undefined ? null : (
                <text
                  x={x}
                  y={y + 3.4}
                  textAnchor="middle"
                  fontSize={Math.min(10, dot + 1)}
                  className="font-mono"
                  fill={on ? "var(--primary-foreground)" : "var(--muted-foreground)"}
                  pointerEvents="none"
                >
                  {rank}
                </text>
              )}
            </g>
          );
        })}
        {drawnOrder ? (
          <OrderMark
            order={drawnOrder}
            points={selected}
            toMap={layout.toMap}
            dot={dot}
            top={headTop}
            height={height}
            movable={!readOnly}
          />
        ) : null}
        {bendable && !readOnly
          ? shapeHandlesOf(blocks).map((handle) => {
              const share = handle === "middle" ? peak : HANDLE_SHARE[handle];
              const x = shareX(share);
              const y = side.toY(profileHeightAt(profile, share));
              const dragging = bend?.handle === handle;
              return (
                <g key={handle} data-shape-handle={handle} className={handle === "middle" ? "cursor-move" : "cursor-ns-resize"}>
                  <circle cx={x} cy={y} r={HANDLE_RADIUS_PX} fill="transparent" />
                  <circle
                    cx={x}
                    cy={y}
                    r={dragging ? 7.5 : 6.5}
                    fill="var(--input-background)"
                    stroke="var(--foreground)"
                    strokeWidth="2"
                  />
                  <path
                    d={`M${x - 2.6} ${y - 1.2}L${x} ${y - 3.8}L${x + 2.6} ${y - 1.2}M${x - 2.6} ${y + 1.2}L${x} ${y + 3.8}L${x + 2.6} ${y + 1.2}`}
                    stroke="var(--foreground)"
                    strokeWidth="1.2"
                    fill="none"
                    pointerEvents="none"
                  />
                  {dragging && bend.upMm !== 0 ? (
                    <text
                      x={Math.max(26, Math.min(MAP_WIDTH - 26, x))}
                      y={y < 24 ? y + 24 : y - 13}
                      textAnchor="middle"
                      fontSize="11"
                      className="font-mono"
                      fill="var(--foreground)"
                    >
                      {`${bend.upMm > 0 ? "↑" : "↓"} ${Math.abs(bend.upMm)}`}
                    </text>
                  ) : null}
                </g>
              );
            })
          : null}
        {box ? (
          <rect
            x={Math.min(box.from.x, box.to.x)}
            y={Math.min(box.from.y, box.to.y)}
            width={Math.abs(box.to.x - box.from.x)}
            height={Math.abs(box.to.y - box.from.y)}
            rx={2}
            fill="color-mix(in srgb, var(--primary) 14%, transparent)"
            stroke="var(--primary)"
            strokeWidth="1"
            pointerEvents="none"
          />
        ) : null}
      </svg>
    </section>
  );
};
