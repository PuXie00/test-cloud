// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
