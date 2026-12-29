const iconClass = "size-4";

const Dots = ({ on }: { on: (column: number, row: number) => boolean }) => (
  <svg viewBox="0 0 16 16" className={iconClass} aria-hidden>
    {[0, 1, 2].flatMap((row) =>
      [0, 1, 2].map((column) => (
        <rect
          key={`${column}${row}`}
          x={1 + column * 5}
          y={1 + row * 5}
          width="4"
          height="4"
          rx="1"
          fill="currentColor"
          opacity={on(column, row) ? 1 : 0.28}
        />
      )),
    )}
  </svg>
);

/** 隔一个：成片的画成隔列，排成一条线的画一行 */
export const AlternateIcon = ({ line }: { line: boolean }) => (
  <Dots on={(column, row) => column % 2 === 0 && (!line || row === 1)} />
);

export const MirrorPickIcon = () => (
  <svg viewBox="0 0 16 16" className={iconClass} aria-hidden>
    <path d="M8 1v14" stroke="currentColor" strokeWidth="1" strokeDasharray="2 1.6" />
    <rect x="1.5" y="5.5" width="4" height="5" rx="1" fill="currentColor" />
    <rect x="10.5" y="5.5" width="4" height="5" rx="1" fill="currentColor" />
  </svg>
);

export const InvertPickIcon = () => (
  <svg viewBox="0 0 16 16" className={iconClass} aria-hidden>
    <path
      fillRule="evenodd"
      d="M3 1.5h10A1.5 1.5 0 0 1 14.5 3v10a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 13V3A1.5 1.5 0 0 1 3 1.5Zm2.5 4v5h5v-5Z"
      fill="currentColor"
    />
  </svg>
);

export const FlattenIcon = () => (
  <svg viewBox="0 0 16 16" className={iconClass} aria-hidden>
    <circle cx="3" cy="8" r="1.8" fill="currentColor" />
    <circle cx="8" cy="8" r="1.8" fill="currentColor" />
    <circle cx="13" cy="8" r="1.8" fill="currentColor" />
    <path d="M3 2.4v2M8 13.6v-2M13 2.4v2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

export const FlipIcon = () => (
  <svg viewBox="0 0 16 16" className={iconClass} aria-hidden fill="none" stroke="currentColor" strokeLinecap="round">
    <path d="M2 5.5Q8 0 14 5.5" strokeWidth="1.5" />
    <path d="M2 10.5Q8 16 14 10.5" strokeWidth="1.5" strokeDasharray="2 2" />
    <path d="M1 8h14" strokeWidth="1" opacity=".5" />
  </svg>
);

/** 照左边改右边；flip 是照右边改左边 */
export const CopySideIcon = ({ flip = false }: { flip?: boolean }) => (
  <svg viewBox="0 0 18 16" className={flip ? "h-4 w-[18px] -scale-x-100" : "h-4 w-[18px]"} aria-hidden>
    <rect x="1" y="3" width="4.5" height="10" rx="1" fill="currentColor" />
    <path
      d="M7 8h3.4M8.9 6.2 10.7 8 8.9 9.8"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect
      x="12.7"
      y="3.6"
      width="4"
      height="8.8"
      rx="1"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeDasharray="1.8 1.4"
    />
  </svg>
);

type OrderIconKind = "sweep" | "out" | "in" | "ring" | "random";

const ORDER_PATH: Record<Exclude<OrderIconKind, "ring">, string> = {
  sweep: "M3 8h12M11 4l4 4-4 4",
  out: "M9 3v10M6 8H1.5M4 5.5 1.5 8 4 10.5M12 8h4.5M14 5.5 16.5 8 14 10.5",
  in: "M9 3v10M1.5 8H6M3.5 5.5 6 8l-2.5 2.5M16.5 8H12M14.5 5.5 12 8l2.5 2.5",
  random: "M2 4.5h2.5c4 0 5 7 9 7H16M2 11.5h2.5c1.5 0 2.6-1 3.5-2.3M10 6.8c.9-1.3 2-2.3 3.5-2.3H16M14 2.5l2 2-2 2M14 9.5l2 2-2 2",
};

/** 谁先到的几种次序 */
export const OrderIcon = ({ kind, className = "" }: { kind: OrderIconKind; className?: string }) => (
  <svg
    viewBox="0 0 18 16"
    className={`h-4 w-[18px] ${className}`}
    aria-hidden
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {kind === "ring" ? (
      <>
        <circle cx="9" cy="8" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="9" cy="8" r="4.2" />
        <circle cx="9" cy="8" r="7" strokeDasharray="2 2.2" />
      </>
    ) : (
      <path d={ORDER_PATH[kind]} />
    )}
  </svg>
);
