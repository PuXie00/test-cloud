import { cn } from "@/app/components/ui/utils";

type MarkProps = {
  /** 物体配置的颜色 */
  color: string;
  /** 电机还分着 */
  uncoupled: boolean;
};

/** 物体名前的色块，看颜色知道是哪个 / 哪组物体：整块是已耦合，横着断开是未耦合 */
export const ObjectColorTag = ({ color, uncoupled, className }: MarkProps & { className?: string }) => (
  <span
    aria-hidden
    data-coupling={uncoupled ? "split" : "whole"}
    className={cn("flex h-4.5 w-2 shrink-0 flex-col gap-[3px]", className)}
  >
    {Array.from({ length: uncoupled ? 3 : 1 }, (_, index) => (
      <span key={index} className="flex-1 rounded-[1px]" style={{ backgroundColor: color }} />
    ))}
  </span>
);

/**
 * 电机行左缘的色条（父元素要 relative）：同一物体已耦合时上下行连成一条，未耦合时每行各自一小截。
 * first / last 是这个物体在列表里连着的第一行、最后一行，两端留缝，和同色的相邻物体分开。
 */
export const MotorRowMark = ({
  color,
  uncoupled,
  first,
  last,
  className,
}: MarkProps & { first: boolean; last: boolean; className?: string }) => (
  <span
    aria-hidden
    data-coupling={uncoupled ? "split" : "whole"}
    className={cn(
      "absolute left-0 w-1",
      uncoupled ? "top-1/2 h-2.5 -translate-y-1/2 rounded-[1px]" : "-inset-y-px",
      !uncoupled && first && "top-0.5 rounded-t-[2px]",
      !uncoupled && last && "bottom-0.5 rounded-b-[2px]",
      className,
    )}
    style={{ backgroundColor: color }}
  />
);

/** 物体名前的细色条：只认颜色，不表示耦合（动作页编的是计划） */
export const ObjectColorBar = ({ color, className }: { color: string | undefined; className?: string }) =>
  color ? (
    <span aria-hidden className={cn("h-4.5 w-1 shrink-0 rounded-[1px]", className)} style={{ backgroundColor: color }} />
  ) : null;
