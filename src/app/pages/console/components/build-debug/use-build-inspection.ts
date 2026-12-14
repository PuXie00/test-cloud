import { useSelection } from "../../hooks/use-selection";
import type { ProjectSelection } from "../right-sidebar/project-data";

/** 三屏的列表、吊点和工程树共享属性焦点，实轴调试勾选由 BuildDebugProvider 单独管理。 */
export const useBuildInspection = () => {
  const { treeFocus, select, replaceMotorSelection, clearSelection, setTreeFocus } = useSelection();
  const inspect = (focus: NonNullable<ProjectSelection>) => {
    if (focus.kind === "controlled-object") {
      select(focus.id);
    } else if (focus.kind === "motor") replaceMotorSelection([focus.id]);
    else clearSelection();
    setTreeFocus(focus);
  };
  return { focus: treeFocus, inspect };
};

export type BuildDebugInspection = ReturnType<typeof useBuildInspection>;
