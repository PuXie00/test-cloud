// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { DisplayDocumentContext } from "@/app/display/display-document";
import { PanelNumberPad } from "@/app/pages/console/components/triple-display/panel-number-pad";
import { Input } from "@/app/components/ui/input";

afterEach(cleanup);

it("edits the focused field in the panel document and commits once on confirm", () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const doc = frame.contentDocument!;
  const commit = vi.fn();
  const Form = () => {
    const [value, setValue] = useState("52");
    return <DisplayDocumentContext.Provider value={doc}>
      <input inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} onBlur={() => commit(value)} />
      <PanelNumberPad />
    </DisplayDocumentContext.Provider>;
  };
  const rendered = render(<Form />, { container: doc.body.appendChild(doc.createElement("div")) });
  const view = within(doc.body);
  const input = view.getByRole("textbox") as HTMLInputElement;
  act(() => { input.focus(); input.select(); });
  expect(document.querySelector('[aria-label="数字键盘"]')).toBeNull();
  for (const key of ["7", ".", "5", "切换正负号", "确认"]) fireEvent.click(view.getByRole("button", { name: key }));
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledWith("-7.5");
  rendered.unmount();
  frame.remove();
});

it("switches keys with the field and keeps the pad inside the active dialog", () => {
  render(<>
    <div role="dialog">
      <Input aria-label="数量" type="number" min={1} />
      <Input aria-label="坐标" type="number" precision={1} step={1} />
      <Input aria-label="时长" type="number" precision={1} min={0} />
      <Input aria-label="名称" />
      <Input aria-label="只读位置" type="number" readOnly />
    </div>
    <PanelNumberPad />
  </>);
  const dialog = within(screen.getByRole("dialog"));
  const focus = (name: string) => act(() => { dialog.getByLabelText(name).focus(); });
  const decimal = () => dialog.queryByRole("button", { name: "." });
  const sign = () => dialog.queryByRole("button", { name: "切换正负号" });
  focus("数量");
  expect(dialog.getByRole("group", { name: "数字键盘" })).toBeTruthy();
  expect(decimal()).toBeNull();
  expect(sign()).toBeNull();
  focus("坐标");
  expect(decimal()).toBeTruthy();
  expect(sign()).toBeTruthy();
  focus("时长");
  expect(decimal()).toBeTruthy();
  expect(sign()).toBeNull();
  for (const label of ["名称", "只读位置"]) {
    focus(label);
    expect(dialog.queryByRole("group", { name: "数字键盘" })).toBeNull();
  }
});

it("closes when its window loses focus and rechecks the active field when it returns", () => {
  render(<><input aria-label="设备号" inputMode="numeric" min={1} /><PanelNumberPad /></>);
  act(() => screen.getByLabelText("设备号").focus());
  expect(screen.getByRole("group", { name: "数字键盘" })).toBeTruthy();
  fireEvent(window, new Event("blur"));
  expect(screen.queryByRole("group", { name: "数字键盘" })).toBeNull();
  fireEvent(window, new Event("focus"));
  expect(screen.getByRole("group", { name: "数字键盘" })).toBeTruthy();
});

it.each([
  ["readonly", (field: HTMLElement, on: boolean) => field.toggleAttribute("readonly", on)],
  ["aria-hidden", (field: HTMLElement, on: boolean) => on
    ? field.parentElement!.setAttribute("aria-hidden", "true") : field.parentElement!.removeAttribute("aria-hidden")],
])("opens once a field focused while %s becomes editable again", async (_, block) => {
  render(<><div><input aria-label="目标位置" inputMode="decimal" /></div><PanelNumberPad /></>);
  const field = screen.getByLabelText("目标位置");
  const pad = () => screen.queryByRole("group", { name: "数字键盘", hidden: true });
  block(field, true);
  act(() => field.focus());
  expect(pad()).toBeNull();
  await act(async () => { block(field, false); });
  expect(pad()).toBeTruthy();
  await act(async () => { block(field, true); });
  expect(pad()).toBeNull();
});

describe("clipboard keys", () => {
  const clipboard = { writeText: vi.fn(async (_text: string) => {}), readText: vi.fn(async () => "42.5") };
  beforeEach(() => vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: clipboard } })));
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
  const setup = () => {
    const Form = () => {
      const [value, setValue] = useState("150");
      return <><input aria-label="速度" inputMode="decimal" value={value} onChange={event => setValue(event.target.value)} /><PanelNumberPad /></>;
    };
    render(<Form />);
    const field = screen.getByLabelText("速度") as HTMLInputElement;
    act(() => field.focus());
    return { field, press: (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); }) };
  };

  it("copies, cuts and pastes the whole value from inside the pad", async () => {
    const { field, press } = setup();
    // 只有光标、没有选区
    field.setSelectionRange(3, 3);
    await press("复制");
    expect(clipboard.writeText).toHaveBeenLastCalledWith("150");
    expect(field.value).toBe("150");
    await press("剪切");
    expect(clipboard.writeText).toHaveBeenCalledTimes(2);
    expect(field.value).toBe("");
    await press("粘贴");
    expect(field.value).toBe("42.5");
    expect(document.activeElement).toBe(field);
  });

  it("keeps the value when the clipboard refuses a cut", async () => {
    const { field, press } = setup();
    clipboard.writeText.mockRejectedValueOnce(new Error("denied"));
    await press("剪切");
    expect(field.value).toBe("150");
  });
});

describe("Chromium touch selection menu", () => {
  const setup = () => {
    render(<><Input aria-label="速度" type="text" inputMode="decimal" defaultValue="150" /><Input aria-label="名称" defaultValue="灯架" /><PanelNumberPad /></>);
    const tap = (field: Element, pointerType: string) => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: pointerType });
      act(() => { field.dispatchEvent(down); });
      return fireEvent.mouseDown(field);
    };
    return { field: screen.getByLabelText("速度") as HTMLInputElement, tap };
  };

  it("focuses and selects a tapped number without the browser's own selection handling", () => {
    const { field, tap } = setup();
    vi.spyOn(document, "getSelection").mockImplementation(() => ({
      toString: () => document.activeElement === field ? field.value.slice(field.selectionStart!, field.selectionEnd!) : "",
    }) as Selection);
    expect(tap(field, "touch")).toBe(false);
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 3]);
    // 再点一次交给浏览器定位光标
    expect(tap(field, "touch")).toBe(true);
    expect(fireEvent.contextMenu(field)).toBe(false);
    vi.restoreAllMocks();
  });

  it("leaves the mouse and ordinary text fields alone", () => {
    const { field, tap } = setup();
    expect(tap(field, "mouse")).toBe(true);
    expect(fireEvent.contextMenu(field)).toBe(true);
    const name = screen.getByLabelText("名称");
    expect(tap(name, "touch")).toBe(true);
    expect(fireEvent.contextMenu(name)).toBe(true);
  });
});
