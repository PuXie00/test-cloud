// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DatePicker } from "@/app/components/ui/date-picker";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 9, 30) });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function setUp(initial: string, props: { defaultTime?: string; min?: string; max?: string } = {}) {
  const changes: string[] = [];
  function Field() {
    const [value, setValue] = useState(initial);
    return (
      <DatePicker label="开始" value={value} onValueChange={(next) => { changes.push(next); setValue(next); }} {...props}>
        <input aria-label="输入" type={props.defaultTime ? "datetime-local" : "date"} step={1} value={value}
          onChange={(event) => setValue(event.target.value)} />
      </DatePicker>
    );
  }
  render(<Field />);
  return changes;
}
const open = () => { fireEvent.click(screen.getByRole("button", { name: "选择开始" })); return within(screen.getByRole("dialog")); };
const day = (panel: ReturnType<typeof open>, n: number) => panel.getAllByRole("gridcell", { name: String(n) })
  .find((cell) => !cell.className.includes("day-outside"))! as HTMLButtonElement;

it("只选日期：点一天写入并收起", () => {
  const changes = setUp("2026-12-10");
  fireEvent.click(day(open(), 5));
  expect(changes).toEqual(["2026-12-05"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("带时间：没有值时补默认时间，改时分秒只动那一段，面板不收起", () => {
  const changes = setUp("", { defaultTime: "23:59:59" });
  const panel = open();
  fireEvent.click(day(panel, 20));
  fireEvent.change(panel.getByLabelText("时"), { target: { value: "08" } });
  fireEvent.change(panel.getByLabelText("秒"), { target: { value: "00" } });
  expect(changes).toEqual(["2026-12-20T23:59:59", "2026-12-20T08:59:59", "2026-12-20T08:59:00"]);
});

it("浏览器省略秒时按 00 处理，换日期保留时间", () => {
  const changes = setUp("2026-12-10T10:20", { defaultTime: "00:00:00" });
  const panel = open();
  expect((panel.getByLabelText("秒") as HTMLSelectElement).value).toBe("00");
  fireEvent.click(day(panel, 11));
  expect(changes).toEqual(["2026-12-11T10:20:00"]);
});

it("范围外的日期和今天都不能选，清除后回到空", () => {
  const changes = setUp("2026-12-10", { min: "2026-12-08", max: "2026-12-15" });
  const panel = open();
  expect(day(panel, 7).disabled).toBe(true);
  expect(day(panel, 8).disabled).toBe(false);
  expect(day(panel, 15).disabled).toBe(false);
  expect(day(panel, 16).disabled).toBe(true);
  expect((panel.getByRole("button", { name: "今天" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(panel.getByRole("button", { name: "清除" }));
  expect(changes).toEqual([""]);
});

it("输入框里按空格、F4、Alt+↓ 打开页面内的日历，不弹浏览器自带的", () => {
  setUp("2026-12-10");
  for (const key of [{ key: " " }, { key: "F4" }, { key: "ArrowDown", altKey: true }]) {
    expect(fireEvent.keyDown(screen.getByLabelText("输入"), key)).toBe(false);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(fireEvent.keyDown(screen.getByLabelText("输入"), { key: "ArrowDown" })).toBe(true);
});
