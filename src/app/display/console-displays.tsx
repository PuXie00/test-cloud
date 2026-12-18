import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { DISPLAY_VIEW_NAMES, type DisplayState } from "@shared/console-displays";
import type { PanelStatus } from "@shared/panel/types";
import { Toaster } from "@/app/components/ui/sonner";
import { PanelNumberPad } from "@/app/pages/console/components/triple-display/panel-number-pad";
import { DisplayDocumentContext } from "./display-document";
import { prepareDisplayView } from "./display-view";
import { guardDisplayModals } from "./display-modal";
import { watchPanelSystemKeyboard } from "./panel-system-keyboard";

type DisplayRole = "workspace" | "panel";
type DisplayViews = Record<DisplayRole, ReturnType<typeof prepareDisplayView>>;
const Displays = createContext<{
  state: DisplayState | null;
  views: DisplayViews | null;
  isTriple: boolean;
}>({ state: null, views: null, isTriple: false });

export const useConsoleDisplays = () => useContext(Displays);

export function ConsoleDisplaysProvider({ children }: { children: ReactNode }) {
  const [{ state, generation }, setLayout] = useState<{ state: DisplayState | null; generation: number }>({ state: null, generation: 0 });
  const [views, setViews] = useState<DisplayViews | null>(null);
  useEffect(() => {
    const api = window.consoleDisplays;
    if (!api) return;
    let active = true;
    let notified = false;
    const apply = (next: DisplayState) => {
      if (!active) return;
      // The OS can remove and reattach a display before React paints the temporary
      // single-screen state. The native child windows were destroyed even in that case.
      setLayout((previous) => ({
        state: next,
        generation: previous.generation + Number(next.mode === "triple" && previous.state?.mode !== "triple"),
      }));
    };
    const unsubscribe = api.onChange((next) => {
      notified = true;
      apply(next);
    });
    void api.getState().then((initial) => {
      if (!notified) apply(initial);
    }).catch(() => { if (active) toast.error("未能读取屏幕配置，当前使用单屏"); });
    return () => { active = false; unsubscribe(); };
  }, []);

  const mode = state?.mode;
  useEffect(() => {
    if (mode !== "triple") return;
    const opened: ReturnType<typeof prepareDisplayView>[] = [];
    const open = (name: string, title: string) => {
      const view = window.open("about:blank", name);
      if (!view || view.closed) throw new Error("窗口未打开");
      try {
        const host = prepareDisplayView(view, title);
        opened.push(host);
        return host;
      } catch (error) {
        view.close();
        throw error;
      }
    };
    try {
      const workspace = open(DISPLAY_VIEW_NAMES.right, "工作区 · 右大屏");
      const panel = open(DISPLAY_VIEW_NAMES.lower, "操作面板 · 下屏");
      setViews({ workspace, panel });
    } catch {
      for (const host of opened) host.dispose();
      setViews(null);
      toast.error("辅助窗口未能打开，已回退到单屏");
      void window.consoleDisplays?.useSingle().catch(() => toast.error("未能切换单屏布局"));
      return;
    }
    return () => {
      setViews(null);
      for (const host of opened) host.dispose();
    };
  }, [mode, generation]);

  useEffect(() => {
    if (state?.reason === "missing-displays") toast.warning("三屏未接齐，当前使用单屏布局", { id: "display-fallback" });
    else if (state?.reason === "view-closed") toast.warning("辅助窗口已关闭，当前使用单屏布局", { id: "display-fallback" });
    else toast.dismiss("display-fallback");
  }, [state?.reason]);

  useEffect(() => {
    if (views) return guardDisplayModals([window, views.workspace.view, views.panel.view]);
  }, [views]);

  const value = useMemo(() => ({
    state, views, isTriple: mode === "triple" && views !== null,
  }), [mode, state, views]);
  return <Displays.Provider value={value}>{children}<ConsoleNumberPads /></Displays.Provider>;
}

function ConsoleNumberPads() {
  const { views, isTriple } = useConsoleDisplays();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    const api = window.panelApi;
    if (!api) return;
    let active = true;
    // 主进程按 IS_HARDWARE 返回 disabled。板卡离线时仍可用触屏输入。
    const apply = (status: PanelStatus) => {
      if (active) setEnabled(status.state !== "disabled");
    };
    const unsubscribe = api.onStatus(apply);
    void api.getStatus().then(apply).catch(() => { /* 后续状态推送可恢复。 */ });
    return () => { active = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    return watchPanelSystemKeyboard(isTriple && views ? [window, views.workspace.view, views.panel.view] : [window]);
  }, [enabled, isTriple, views]);
  if (!enabled) return null;
  return <>
    <PanelNumberPad />
    <ConsoleDisplayPortal role="workspace"><PanelNumberPad /></ConsoleDisplayPortal>
    <ConsoleDisplayPortal role="panel"><PanelNumberPad /></ConsoleDisplayPortal>
  </>;
}

export function ConsoleDisplayPortal({ role, children }: { role: DisplayRole; children: ReactNode }) {
  const { views, isTriple } = useConsoleDisplays();
  const root = isTriple ? views?.[role].root : null;
  if (!root) return null;
  return createPortal(
    <DisplayDocumentContext.Provider value={root.ownerDocument}>{children}</DisplayDocumentContext.Provider>,
    root,
  );
}

/** Keep one notification stack, attached to the screen where the operator is working. */
export function ConsoleToaster() {
  const { views } = useConsoleDisplays();
  const [container] = useState(() => document.createElement("div"));
  useLayoutEffect(() => {
    document.body.append(container);
    const windows = views ? [window, views.workspace.view, views.panel.view] : [window];
    const removers = windows.filter((win) => !win.closed).map((win) => {
      const move = () => {
        if (container.ownerDocument !== win.document) win.document.body.append(container);
      };
      win.addEventListener("focus", move);
      return () => win.removeEventListener("focus", move);
    });
    return () => { removers.forEach((remove) => remove()); container.remove(); };
  }, [views, container]);
  return createPortal(<Toaster richColors position="top-center" />, container);
}
