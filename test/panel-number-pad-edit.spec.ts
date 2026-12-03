// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { editNumberPadField } from "@/app/pages/console/components/triple-display/panel-number-pad-edit";

afterEach(() => document.body.replaceChildren());

it("edits the selected digits and respects the field's length limit", () => {
  const field = document.body.appendChild(document.createElement("input"));
  field.value = "1234";
  field.maxLength = 4;
  field.focus();
  field.setSelectionRange(1, 3);
  for (const key of ["0", "9", "8"]) editNumberPadField(field, key);
  expect(field.value).toBe("1094");
  expect(field.selectionStart).toBe(3);
  editNumberPadField(field, "⌫");
  expect(field.value).toBe("104");
  field.blur();
  editNumberPadField(field, "5");
  expect(field.value).toBe("104");
});

it("uses the native number editor's visible draft when toggling a sign", () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const doc = frame.contentDocument!;
  const field = doc.body.appendChild(doc.createElement("input"));
  field.type = "number";
  field.value = "7";
  field.focus();
  // Chromium 显示 7. 时 value 已是 "7"；JSDOM 没有原生 number 的编辑命令。
  const command = vi.fn();
  doc.execCommand = command;
  vi.spyOn(doc.getSelection()!, "toString").mockReturnValue("7.");
  editNumberPadField(field, "±");
  expect(command).toHaveBeenCalledWith("insertText", false, "-7.");
  editNumberPadField(field, "5");
  expect(command).toHaveBeenLastCalledWith("insertText", false, "5");
  editNumberPadField(field, "⌫");
  expect(command).toHaveBeenLastCalledWith("delete");
});
