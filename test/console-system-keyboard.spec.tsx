// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConsoleDisplaysProvider } from "@/app/display/console-displays";
import { watchPanelSystemKeyboard } from "@/app/display/panel-system-keyboard";

const keyboard = vi.fn();
let release: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("toolAPI", { setSystemKeyboard: keyboard });
  vi.stubGlobal("innerHeight", 1000);
});
afterEach(() => {
  release?.();
  release = undefined;
  cleanup();
  document.querySelectorAll("iframe").forEach(frame => frame.remove());
  vi.unstubAllGlobals();
  keyboard.mockClear();
});

function position(element: Element, top: number, bottom: number) {
  element.getBoundingClientRect = () => ({ top, bottom } as DOMRect);
}

it("waits for the hardware flag, detects initial focus and hides when disabled", async () => {
  let publish!: (status: { state: string }) => void;
  vi.stubGlobal("panelApi", {
    getStatus: async () => ({ state: "disabled" }),
    onStatus: (listener: typeof publish) => { publish = listener; return () => {}; },
  });
  await act(async () => { render(<ConsoleDisplaysProvider><input autoFocus /></ConsoleDisplaysProvider>); });
  expect(keyboard).not.toHaveBeenCalled();
  position(screen.getByRole("textbox"), 120, 160);
  act(() => publish({ state: "offline" }));
  expect(keyboard.mock.calls).toEqual([["text", { top: 0.12, bottom: 0.16 }]]);
  act(() => publish({ state: "disabled" }));
  expect(keyboard).toHaveBeenLastCalledWith("hidden");
  fireEvent.click(screen.getByRole("textbox"));
  expect(keyboard).toHaveBeenCalledTimes(2);
});

it("sends only the password mode and visible bounds, including the current dialog's stop button", () => {
  render(<>
    <button data-console-all-stop>主界面</button>
    <div role="dialog">
      <input aria-label="密码" type="password" autoComplete="current-password" defaultValue="private" />
      <button data-console-all-stop>登录框</button>
    </div>
  </>);
  const field = screen.getByLabelText("密码") as HTMLInputElement;
  position(field, -5, 72);
  position(screen.getByText("主界面"), 5, 42);
  position(screen.getByText("登录框"), 951, 1005);
  release = watchPanelSystemKeyboard([window]);
  field.focus();
  field.type = "text";
  fireEvent.click(field);
  expect(keyboard.mock.calls).toEqual(Array(2).fill(["password", { top: 0, bottom: 0.072, stopTop: 0.951, stopBottom: 1 }]));
  screen.getByText("登录框").hidden = true;
  field.autocomplete = "new-password";
  fireEvent.click(field);
  expect(keyboard).toHaveBeenLastCalledWith("password", { top: 0, bottom: 0.072, stopTop: 0.005, stopBottom: 0.042 });
  field.blur();
  expect(keyboard).toHaveBeenLastCalledWith("hidden");
});

it("leaves numeric editors, disabled and hidden fields and other controls alone", () => {
  const { container } = render(<>
    <input type="number" /><input type="text" inputMode="decimal" /><input inputMode="numeric" />
    <input data-numeric-precision="2" /><input inputMode="none" /><input type="checkbox" />
    <input type="color" /><input readOnly /><fieldset disabled><input /></fieldset>
    <div aria-hidden="true"><textarea /></div><div hidden><input /></div>
  </>);
  release = watchPanelSystemKeyboard([window]);
  container.querySelectorAll<HTMLElement>("input,textarea").forEach(field => field.focus());
  expect(keyboard).not.toHaveBeenCalled();
});

it("updates on input mode, visibility and editability changes and on removal", async () => {
  const { unmount } = render(<div><input type="search" /></div>);
  release = watchPanelSystemKeyboard([window]);
  const field = screen.getByRole("searchbox") as HTMLInputElement;
  field.focus();
  await act(() => { field.inputMode = "numeric"; });
  await act(() => { field.inputMode = "text"; });
  await act(() => { field.readOnly = true; });
  await act(() => { field.readOnly = false; });
  await act(() => { field.parentElement!.setAttribute("inert", ""); });
  await act(() => { field.parentElement!.removeAttribute("inert"); });
  unmount();
  await Promise.resolve();
  expect(keyboard.mock.calls.map(([mode]) => mode)).toEqual([
    "text", "hidden", "text", "hidden", "text", "hidden", "text", "hidden",
  ]);
});

it("keeps the keyboard on the focused display despite late blur on another window", () => {
  const frames = [0, 1].map(() => document.body.appendChild(document.createElement("iframe")).contentWindow!);
  const [workspace, panel] = frames;
  const notes = workspace.document.body.appendChild(workspace.document.createElement("textarea"));
  const password = panel.document.body.appendChild(panel.document.createElement("input"));
  password.type = "password";
  position(notes, 0, workspace.innerHeight / 2);
  release = watchPanelSystemKeyboard([window, workspace, panel]);
  notes.focus();
  expect(keyboard).toHaveBeenLastCalledWith("text", { top: 0, bottom: 0.5 });
  password.focus();
  fireEvent(workspace, new Event("blur"));
  expect(keyboard).toHaveBeenLastCalledWith("password", { top: 0, bottom: 0 });
  fireEvent(panel, new Event("blur"));
  expect(keyboard).toHaveBeenLastCalledWith("hidden");
  fireEvent(panel, new Event("focus"));
  expect(keyboard).toHaveBeenLastCalledWith("password", { top: 0, bottom: 0 });
});
