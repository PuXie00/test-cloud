import { ChevronLeft } from "lucide-react";

/** 属性标题左侧的「‹」返回：各属性面板同一个位置和样式 */
export const PanelBackButton = ({ title, onClick }: { title: string; onClick: () => void }) => (
  <button
    type="button"
    aria-label="返回"
    title={title}
    onClick={onClick}
    className="-ml-1.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
  >
    <ChevronLeft className="h-4 w-4" aria-hidden />
  </button>
);
