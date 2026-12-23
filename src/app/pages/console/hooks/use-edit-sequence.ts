import { usePermissions } from "@/app/auth/permissions";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useConsoleMode } from "./use-console-mode";
import { useConsoleNav } from "./use-console-nav";

/** 从控制页直接去编辑一条动作：选中它并切到动作页。演出中或没有「进入动作页」权限时为 null */
export const useEditSequence = (): ((sequenceId: number) => void) | null => {
  const { navigate } = useConsoleNav();
  const { mode } = useConsoleMode();
  const { can } = usePermissions();
  const { handleSequenceSelect } = useActionBuilder();
  if (mode === "show" || !can("action.view")) return null;
  return (sequenceId) => {
    handleSequenceSelect(sequenceId);
    navigate("sequences");
  };
};
