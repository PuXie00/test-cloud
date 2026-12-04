import { formatLengthFamily, formatLengthFamilyValue, type DisplayLengthUnit } from "@/app/project/display-length-units";
import { setStyle } from "../pose-handles/overlay-svg";
import type { SetupMotionRangeReadout } from "./SetupMotionRangeController";

type ReadoutRow = {
  label: string;
  lower: string;
  upper: string;
  phase: SetupMotionRangeReadout["phase"];
};

const formatRow = (readout: SetupMotionRangeReadout, unit: DisplayLengthUnit, multiple: boolean): ReadoutRow => {
  const axis = `虚轴${readout.axis.slice(1)}`;
  const options = { canonicalPrecision: 1 };
  return {
    label: multiple ? `${readout.name} · ${axis}` : axis,
    lower: formatLengthFamilyValue(readout.min, readout.unit, unit, options),
    upper: formatLengthFamily(readout.max, readout.unit, unit, options),
    phase: readout.phase,
  };
};

const sameRow = (left: ReadoutRow, right: ReadoutRow): boolean =>
  left.label === right.label && left.lower === right.lower && left.upper === right.upper && left.phase === right.phase;

const endpointClass = (active: boolean): string =>
  `rounded-sm px-1.5 py-0.5 ${active ? "bg-primary text-primary-foreground" : "text-foreground"}`;

export class SetupMotionRangeOverlay {
  private readonly root: HTMLDivElement;
  private previous: ReadoutRow[] = [];

  constructor(host: HTMLElement) {
    this.root = host.ownerDocument.createElement("div");
    this.root.dataset.testid = "setup-motion-range-preview";
    Object.assign(this.root.style, {
      position: "absolute",
      bottom: "12px",
      right: "12px",
      maxWidth: "min(280px, calc(100% - 24px))",
      maxHeight: "30%",
      overflow: "hidden",
      alignItems: "flex-end",
      flexDirection: "column",
      gap: "4px",
      display: "none",
      pointerEvents: "none",
      zIndex: "11",
    });
    host.append(this.root);
  }

  render(readouts: readonly SetupMotionRangeReadout[], unit: DisplayLengthUnit): void {
    const rows = readouts.map((readout) => formatRow(readout, unit, readouts.length > 1));
    if (rows.length === this.previous.length && rows.every((row, index) => sameRow(row, this.previous[index]!))) return;
    this.previous = rows;
    this.root.replaceChildren(...rows.map((row) => this.createRow(row)));
    setStyle(this.root, "display", rows.length > 0 ? "flex" : "none");
  }

  private createRow({ label, lower, upper, phase }: ReadoutRow): HTMLDivElement {
    const document = this.root.ownerDocument;
    const row = document.createElement("div");
    row.className = "flex max-w-full items-center gap-2 rounded-md bg-card px-2 py-1";

    const caption = document.createElement("span");
    caption.className = "min-w-0 truncate text-body-sm text-foreground";
    caption.textContent = label;

    const range = document.createElement("div");
    range.className = "flex shrink-0 items-center gap-1 rounded-sm bg-input-background p-0.5 font-mono text-mono-sm tabular-nums whitespace-nowrap";

    const min = document.createElement("span");
    min.className = endpointClass(phase === "min");
    min.textContent = lower;

    const arrow = document.createElement("span");
    arrow.className = phase === "min" || phase === "max" ? "text-muted-foreground" : "text-primary";
    arrow.textContent = phase === "max" || phase === "toMin" ? "←" : "→";

    const max = document.createElement("span");
    max.className = endpointClass(phase === "max");
    max.textContent = upper;

    range.append(min, arrow, max);
    row.append(caption, range);
    return row;
  }

  dispose(): void {
    this.root.remove();
  }
}
