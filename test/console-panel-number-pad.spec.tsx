// @vitest-environment jsdom
import { act, fireEvent, render, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useState } from "react";
import { DisplayDocumentContext } from "@/app/display/display-document";
import { PanelNumberPad } from "@/app/pages/console/components/triple-display/panel-number-pad";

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
  for (const key of ["7", ".", "5", "−", "确认"]) fireEvent.click(view.getByRole("button", { name: key }));
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledWith("-7.5");
  rendered.unmount();
  frame.remove();
});
