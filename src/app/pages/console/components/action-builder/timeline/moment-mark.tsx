import { cn } from "@/app/components/ui/utils";

/** 到达是菱形；出发（单帧）是向右的三角 */
export type MomentShape = "arrive" | "depart";

/** 错峰的一批拉长成一条，两头的形状不变 */
const outline = (shape: MomentShape, cut: number): string =>
  shape === "arrive"
    ? `polygon(${cut}px 0, calc(100% - ${cut}px) 0, 100% 50%, calc(100% - ${cut}px) 100%, ${cut}px 100%, 0 50%)`
    : `polygon(0 0, calc(100% - ${cut + 3}px) 0, 100% 50%, calc(100% - ${cut + 3}px) 100%, 0 100%)`;

type MomentMarkProps = {
  /** 第一批到最后一批的宽度 */
  widthPx: number;
  /** 这一批选中了多少 */
  selected: "none" | "some" | "all";
  shape?: MomentShape;
  /** 静态预设 */
  preset?: boolean;
  /** 和别的模型共用，或在引用里：不能直接单独改 */
  hollow?: boolean;
  invalid?: boolean;
  small?: boolean;
};

/** 组行、引用里的一下 */
export const MomentMark = ({
  widthPx, selected, shape = "arrive", preset = false, hollow = false, invalid = false, small = false,
}: MomentMarkProps) => {
  const cut = small ? 5 : 7;
  const fill = invalid ? "bg-warning" : selected === "all" ? "bg-primary" : preset ? "bg-secondary" : "bg-muted-foreground";
  return (
    <span aria-hidden className={cn("relative block", small ? "h-2.5" : "h-3.5")} style={{ width: widthPx + cut * 2 }}>
      {/* 描一圈边：选中的描主色，没选中的描底色，压在哪种颜色的运动上都看得清 */}
      <span
        className={cn("absolute", selected === "none" ? "-inset-px bg-background" : "-inset-0.5 bg-primary")}
        style={{ clipPath: outline(shape, cut + (selected === "none" ? 1 : 2)) }}
      />
      <span className={cn("absolute inset-0", selected === "some" ? "bg-card" : fill)} style={{ clipPath: outline(shape, cut) }} />
      {hollow && selected !== "some" ? (
        <span className="absolute inset-[2.5px] bg-card" style={{ clipPath: outline(shape, cut - 2) }} />
      ) : null}
    </span>
  );
};
