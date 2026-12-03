// @vitest-environment jsdom
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DISPLAY_VIEW_NAMES, type DisplayState } from "../shared/console-displays";
import type { PanelStatus } from "../shared/panel/types";
import { ConsoleDisplayPortal, ConsoleDisplaysProvider, useConsoleDisplays } from "@/app/display/console-displays";
import { useDisplayDocument } from "@/app/display/display-document";
import { guardDisplayModals } from "@/app/display/display-modal";
import { isEditableHistoryTarget } from "@/app/project/project-history-shortcuts";

const single: DisplayState = { mode: "single", edition: "triple", reason: "missing-displays", assignment: null, displays: [], simulated: false };
const triple: DisplayState = { ...single, mode: "triple", reason: null, simulated: true };
vi.mock("@/app/pages/console/components/triple-display/panel-number-pad", () => ({
  PanelNumberPad: () => <output data-testid="keypad-document">{useDisplayDocument().title}</output>,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.querySelectorAll("iframe").forEach((frame) => frame.remove());
});

function setUpDisplays() {
  const windows = new Map<string, Window>();
  vi.stubGlobal("open", vi.fn((_url: string, role: string) => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    windows.set(role, frame.contentWindow!);
    return frame.contentWindow;
  }));
  let publish: (next: DisplayState) => void = () => {};
  vi.stubGlobal("consoleDisplays", {
    getState: async () => triple,
    onChange: (listener: typeof publish) => { publish = listener; return () => {}; },
  });
  return { windows, changeLayout: (next: DisplayState) => publish(next) };
}

it("keeps one draft and one execution handler across three views, fallback and recovery", async () => {
  const { windows, changeLayout: publish } = setUpDisplays();
  const execute = vi.fn();
  function Session() {
    const { isTriple } = useConsoleDisplays();
    const [draft, setDraft] = useState("A");
    return <>
      <output data-testid="draft">{draft}</output>
      {isTriple ? <>
        <ConsoleDisplayPortal role="workspace"><span>{draft}</span></ConsoleDisplayPortal>
        <ConsoleDisplayPortal role="panel">
          <button onClick={() => setDraft("B")}>选 B</button>
          <button onClick={() => execute(draft)}>GO</button>
        </ConsoleDisplayPortal>
      </> : <span>单屏</span>}
    </>;
  }
  await act(async () => { render(<ConsoleDisplaysProvider><Session /></ConsoleDisplaysProvider>); });
  const panel = within(windows.get(DISPLAY_VIEW_NAMES.lower)!.document.body);
  fireEvent.click(panel.getByRole("button", { name: "选 B" }));
  expect(screen.getByTestId("draft").textContent).toBe("B");
  expect(windows.get(DISPLAY_VIEW_NAMES.right)!.document.querySelector("#root")?.textContent).toBe("B");
  fireEvent.click(panel.getByRole("button", { name: "GO" }));
  expect(execute).toHaveBeenCalledWith("B");

  act(() => publish(single));
  expect(screen.getByText("单屏")).toBeTruthy();
  expect(screen.getByTestId("draft").textContent).toBe("B");
  act(() => publish(triple));
  expect(windows.get(DISPLAY_VIEW_NAMES.right)!.document.querySelector("#root")?.textContent).toBe("B");
  expect(execute).toHaveBeenCalledTimes(1);
  const oldWorkspace = windows.get(DISPLAY_VIEW_NAMES.right);
  act(() => { publish(single); publish(triple); });
  expect(windows.get(DISPLAY_VIEW_NAMES.right)).not.toBe(oldWorkspace);
  expect(windows.get(DISPLAY_VIEW_NAMES.right)!.document.querySelector("#root")?.textContent).toBe("B");
});

it.each(["disabled", "offline"] as const)("routes number pads by document after the hardware flag is known (%s)", async (state) => {
  const { windows, changeLayout } = setUpDisplays();
  let resolveStatus!: (status: PanelStatus) => void;
  const pending = new Promise<PanelStatus>((resolve) => { resolveStatus = resolve; });
  const unsubscribe = vi.fn();
  vi.stubGlobal("panelApi", { getStatus: () => pending, onStatus: () => unsubscribe });
  const view = render(<ConsoleDisplaysProvider><span>工作台</span></ConsoleDisplaysProvider>);
  await waitFor(() => expect(windows.size).toBe(2));
  const documents = () => [document, ...Array.from(windows.values(), (win) => win.document)];
  const checkPads = (docs: Document[], count: number) => {
    for (const doc of docs) {
      const pads = within(doc.body).queryAllByTestId("keypad-document");
      expect(pads).toHaveLength(count);
      if (count) expect(pads[0].textContent).toBe(doc.title);
    }
  };
  expect(documents()).toHaveLength(3);
  checkPads(documents(), 0);
  await act(async () => resolveStatus({ state, consoleId: "desk", session: 1 }));
  const count = state === "disabled" ? 0 : 1;
  checkPads(documents(), count);
  const oldViews = documents().slice(1);
  act(() => changeLayout(single));
  checkPads([document], count);
  checkPads(oldViews, 0);
  act(() => changeLayout(triple));
  checkPads(documents(), count);
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("keeps native editing and modal confirmation on the originating screen", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const remote = frame.contentWindow!;
  const input = remote.document.createElement("input");
  remote.document.body.append(input);
  expect(isEditableHistoryTarget(input)).toBe(true);
  input.readOnly = true;
  expect(isEditableHistoryTarget(input)).toBe(false);

  const mainDialog = document.createElement("div");
  mainDialog.setAttribute("role", "dialog");
  mainDialog.setAttribute("aria-modal", "true");
  document.body.append(mainDialog);
  const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
  const release = guardDisplayModals([window, remote]);
  const button = remote.document.createElement("button");
  const command = vi.fn();
  button.onclick = command;
  remote.document.body.append(button);
  try {
    button.click();
    expect(command).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledTimes(1);
    button.dataset.consoleAllStop = "";
    button.click();
    expect(command).toHaveBeenCalledTimes(1);
  } finally {
    release();
    mainDialog.remove();
    focus.mockRestore();
  }
});
