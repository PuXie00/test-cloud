import { cn } from "@/app/components/ui/utils";

export const SINGLE_FRAME_LABEL = "单帧";

/** 单帧动作和多帧走法不一样，用文字标明，不用图标 */
export const SingleFrameBadge = ({ className }: { className?: string }) => (
  <span
    className={cn("inline-flex h-4 shrink-0 items-center rounded-sm bg-secondary/15 px-1 font-sans text-[11px] font-medium leading-none text-secondary", className)}
    title="每台只有起始帧，按各自的时刻出发"
  >
    {SINGLE_FRAME_LABEL}
  </span>
);
