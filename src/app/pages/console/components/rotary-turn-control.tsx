import { Minus, Plus, RotateCcw, RotateCw } from "lucide-react";
import { cn } from "@/app/components/ui/utils";
import { rotaryTravel, shortestTurn, SHORTEST, TURN_DEGREES, type RotaryApproach } from "@/app/project/rotary-travel";

/** 往哪边转：0 短弧，1 顺时针，-1 逆时针（俯视） */
export type TurnWay = 0 | 1 | -1;

export type RotaryTurnItem = {
  /** 从哪转起；不知道时（单帧从实机位置走）只能选方向，不写度数 */
  from?: number;
  target?: number;
  approach?: RotaryApproach;
  /** 数值增大时俯视的方向：1 顺时针，-1 逆时针 */
  sign: 1 | -1;
};

/** 改方向，或每台各多转、少转一圈 */
export type RotaryTurnChange = { way?: TurnWay; moreTurns?: 1 | -1 };

const MAX_TURNS = 99;

const wayOf = ({ approach = SHORTEST, sign }: RotaryTurnItem): TurnWay =>
  approach.direction === 0 ? 0 : ((approach.direction * sign) as 1 | -1);

/** 界面上改了方向或圈数，换成这一台自己的写法 */
export const applyTurnChange = ({ approach = SHORTEST, sign }: Pick<RotaryTurnItem, "approach" | "sign">, change: RotaryTurnChange): RotaryApproach => {
  const direction = change.way === undefined ? approach.direction : ((change.way * sign || 0) as RotaryApproach["direction"]);
  const turns = Math.min(MAX_TURNS, Math.max(0, (approach.turns ?? 0) + (change.moreTurns ?? 0)));
  return turns > 0 ? { direction, turns } : { direction };
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** 转多少的简写：270°、2 圈、2 圈 90° */
export const turnAmountText = (degrees: number): string => {
  const total = round1(Math.abs(degrees));
  const turns = Math.floor(total / TURN_DEGREES);
  const rest = round1(total - turns * TURN_DEGREES);
  if (turns === 0) return `${rest}°`;
  return rest === 0 ? `${turns} 圈` : `${turns} 圈 ${rest}°`;
};

/** 每台从起点到目标带正负的总转角，顺时针为正；缺起点或目标时 undefined */
export const clockwiseTravel = ({ from, target, approach, sign }: RotaryTurnItem): number | undefined =>
  from === undefined || target === undefined ? undefined : rotaryTravel(from, target, approach) * sign;

const shared = <T,>(values: readonly T[]): T | undefined =>
  values.length > 0 && values.every((value) => value === values[0]) ? values[0] : undefined;

/** 差这么点当作已经在目标上 */
const STILL_DEGREES = 0.05;

const buttonClass =
  "flex h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded-sm bg-input-background text-body-sm tabular-nums " +
  "hover:bg-accent focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40 any-pointer-coarse:h-10";

const pressedClass = "bg-accent font-semibold text-primary ring-1 ring-inset ring-primary";

/**
 * 转动轴怎么转到目标：短弧、↺、↻ 选一个，再加多转几圈。↺ ↻ 上写着各要转多少，几台一起时写各有几台。
 * 放在角度输入行下面，手动控制和动作页共用。
 */
export const RotaryTurnControl = ({ label, items, disabled, onChange, className }: {
  label: string;
  items: readonly RotaryTurnItem[];
  disabled?: boolean;
  onChange: (change: RotaryTurnChange) => void;
  className?: string;
}) => {
  const way = shared(items.map(wayOf));
  const turns = shared(items.map((item) => item.approach?.turns ?? 0));
  const known = items.every((item) => item.from !== undefined && item.target !== undefined);
  /** 不带整圈，往这一边要转多少 */
  const degreesTo = (item: RotaryTurnItem, side: 1 | -1) =>
    Math.max(0, clockwiseTravel({ ...item, approach: { direction: (side * item.sign) as 1 | -1 } })! * side);
  /** 现在的选法下往这一边转的有几台 */
  const goingTo = (side: 1 | -1) => items.filter((item) => {
    const chosen = wayOf(item);
    if (chosen !== 0) return chosen === side;
    const short = shortestTurn(item.from!, item.target!);
    if (Math.abs(short) < STILL_DEGREES && !item.approach?.turns) return false;
    return (short < 0 ? -1 : 1) * item.sign === side;
  }).length;

  const sideButton = (side: 1 | -1) => {
    const Icon = side > 0 ? RotateCw : RotateCcw;
    const name = side > 0 ? "顺时针" : "逆时针";
    const count = known ? goingTo(side) : 0;
    const text = !known ? null : items.length === 1 ? `${round1(degreesTo(items[0]!, side))}°` : `${count} 台`;
    return (
      <button
        type="button"
        aria-label={text ? `${name} ${text}` : name}
        title={name}
        aria-pressed={way === side}
        disabled={disabled}
        onClick={() => onChange({ way: side })}
        className={cn(buttonClass, way === side && pressedClass, way === 0 && count > 0 && "text-primary")}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {text ? <span className="truncate">{text}</span> : null}
      </button>
    );
  };

  return (
    <div className={cn("space-y-1", className)}>
      <div role="group" aria-label={`${label} 往哪边转`} className="flex gap-1">
        <button
          type="button"
          aria-pressed={way === 0}
          disabled={disabled}
          onClick={() => onChange({ way: 0 })}
          className={cn(buttonClass, way === 0 && pressedClass)}
        >
          短弧
        </button>
        {sideButton(-1)}
        {sideButton(1)}
      </div>
      <div role="group" aria-label={`${label} 多转几圈`} className="flex items-center gap-1">
        <button
          type="button"
          aria-label="少转一圈"
          disabled={disabled || turns === 0}
          onClick={() => onChange({ moreTurns: -1 })}
          className={buttonClass}
        >
          <Minus className="size-3.5" aria-hidden />
        </button>
        <span className="min-w-20 flex-1 text-center text-body-sm tabular-nums">多转 {turns ?? "--"} 圈</span>
        <button
          type="button"
          aria-label="多转一圈"
          disabled={disabled || turns === MAX_TURNS}
          onClick={() => onChange({ moreTurns: 1 })}
          className={buttonClass}
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
};
