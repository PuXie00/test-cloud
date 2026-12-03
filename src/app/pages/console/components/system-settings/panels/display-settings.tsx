import { useState } from "react";
import { toast } from "sonner";
import type { DisplayAssignment, DisplayRole, DisplayState } from "@shared/console-displays";
import { Button } from "@/app/components/ui/button";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { SettingsFieldRow } from "../settings-field-row";
import { SettingsSection } from "../settings-section";

const roles: [DisplayRole, string][] = [["left", "左大屏 · 主操作"], ["right", "右大屏 · 工作区"], ["lower", "下屏 · 操作面板"]];

function DisplaySettingsForm({ state }: { state: DisplayState }) {
  const [assignment, setAssignment] = useState<Partial<DisplayAssignment>>(state.assignment ?? {});
  const [busy, setBusy] = useState(false);
  const api = window.consoleDisplays;
  if (!api) return null;
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "屏幕设置失败"); }
    finally { setBusy(false); }
  };
  const complete = roles.every(([role]) => assignment[role] !== undefined)
    && new Set(Object.values(assignment)).size === 3;
  return (
    <SettingsSection title="屏幕分配">
      <SettingsFieldRow label={state.simulated ? "三窗口 · 免检测" : state.mode === "triple" ? "三屏布局" : "单屏布局"}>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.identify())}>识别屏幕</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => state.mode === "triple" ? api.useSingle() : api.restore())}>
          {state.mode === "triple" ? "回退单屏" : "恢复三屏"}
        </Button>
      </SettingsFieldRow>
      {state.reason === "missing-displays" && <p role="status" className="text-body-sm text-warning">三屏未接齐或绑定的屏幕已断开。接回后自动恢复，也可重新分配。</p>}
      {!state.simulated && state.displays.length >= 3 && (
        <>
          {roles.map(([role, label]) => (
            <SettingsFieldRow key={role} label={label}>
              <select
                aria-label={label} value={assignment[role] ?? ""} disabled={busy}
                className="h-9 max-w-full rounded-sm bg-input-background px-2"
                onChange={(event) => setAssignment({ ...assignment, [role]: Number(event.target.value) })}
              >
                <option value="" disabled>选择显示器</option>
                {state.displays.map((display, index) => (
                  <option key={display.id} value={display.id}>屏幕 {index + 1} · {display.label} · {display.bounds.width} × {display.bounds.height}</option>
                ))}
              </select>
            </SettingsFieldRow>
          ))}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.setAssignment(null))}>自动分配</Button>
            <Button size="sm" disabled={busy || !complete} onClick={() => void run(() => api.setAssignment(assignment as DisplayAssignment))}>应用分配</Button>
          </div>
        </>
      )}
    </SettingsSection>
  );
}

export function DisplaySettings() {
  const { state } = useConsoleDisplays();
  if (state?.edition !== "triple") return null;
  const key = JSON.stringify([state.mode, state.assignment, state.displays.map(({ id }) => id)]);
  return <DisplaySettingsForm key={key} state={state} />;
}
