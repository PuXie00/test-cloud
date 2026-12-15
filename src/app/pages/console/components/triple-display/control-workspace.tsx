import { useState } from "react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { QuickGroupList } from "../../3d/overlays/QuickGroupMenu";
import { SafetyGroupList } from "../../3d/overlays/SafetyGroupMenu";
import { useSetupEditState } from "../../hooks/axis-motion";
import { ExecArea } from "../exec-area/exec-area";
import { ProgramPanel } from "../program-panel/program-panel";

const GROUP_TABS = [
  { id: "quick", label: "快捷分组" },
  { id: "safety", label: "安全组" },
] as const;

const placeholderClass = "grid min-h-0 min-w-0 place-content-center rounded-lg bg-card px-2 text-center text-heading-md text-muted-foreground";

export const ControlWorkspace = () => {
  const [groupTab, setGroupTab] = useState<typeof GROUP_TABS[number]["id"]>("quick");
  const { readOnly } = useSetupEditState();

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,55fr)_minmax(0,45fr)] gap-1">
      <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,30fr)_minmax(0,14.5fr)_minmax(0,28.5fr)_minmax(0,27fr)] gap-1">
        <section aria-label="节目列表" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg bg-card">
          <ProgramPanel variant="control" />
        </section>

        <div className="grid min-h-0 min-w-0 grid-rows-[minmax(0,7fr)_minmax(0,3fr)] gap-1">
          <div className={placeholderClass}>
            <p>物理板子交互反馈</p>
            <p className="mt-1 text-body-md">虚轴 1、2、3</p>
          </div>
          <div className={placeholderClass}>timeCode</div>
        </div>

        <section aria-label="分组" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg bg-card">
          <TabBar tabs={GROUP_TABS} active={groupTab} onChange={setGroupTab} className="w-fit max-w-full" />
          {groupTab === "quick" ? (
            <div role="tabpanel" aria-label="快捷分组" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <QuickGroupList canEdit={!readOnly} />
            </div>
          ) : (
            <div role="tabpanel" aria-label="安全组" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <SafetyGroupList canEdit={!readOnly} />
            </div>
          )}
        </section>

        <div className={placeholderClass}>规则引擎</div>
      </div>

      <ExecArea className="min-w-0" />
    </div>
  );
};
