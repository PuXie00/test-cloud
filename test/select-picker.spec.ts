// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { isolateSelectPicker } from "@/app/display/select-picker";

/** jsdom 不认 :open，也派发不出 isTrusted 的事件，这里直接调用监听函数。 */
function setUp(open: boolean) {
  const listeners = new Map<string, (event: unknown) => void>();
  const view = {
    addEventListener: (name: string, listener: (event: unknown) => void, options: AddEventListenerOptions) => {
      expect(options.capture).toBe(true);
      listeners.set(name, listener);
    },
    removeEventListener: (name: string) => listeners.delete(name),
  } as unknown as Window;
  const select = document.createElement("select");
  const option = select.appendChild(document.createElement("option"));
  vi.spyOn(select, "matches").mockImplementation((selector) => selector === ":open" && open);
  const restore = isolateSelectPicker(view);
  const stopped = (name: string, target: unknown, isTrusted = true) => {
    const stopImmediatePropagation = vi.fn();
    listeners.get(name)?.({ target, isTrusted, stopImmediatePropagation });
    return stopImmediatePropagation.mock.calls.length > 0;
  };
  return { listeners, select, option, restore, stopped };
}

it("列表展开时按键和滚动不传到页面", () => {
  const { stopped, select, option } = setUp(true);
  for (const name of ["keydown", "wheel", "touchmove"]) {
    expect(stopped(name, option)).toBe(true);
    expect(stopped(name, select)).toBe(true);
  }
});

it("松开按键照常传到页面，点动能停下", () => {
  expect(setUp(true).listeners.has("keyup")).toBe(false);
});

it("列表收起、目标在别处或由按键板派发时不拦", () => {
  expect(setUp(false).stopped("keydown", setUp(false).select)).toBe(false);
  const { stopped, option } = setUp(true);
  expect(stopped("keydown", document.createElement("button"))).toBe(false);
  expect(stopped("keydown", document)).toBe(false);
  expect(stopped("keydown", option, false)).toBe(false);
});

it("窗口收回时移除监听", () => {
  const { listeners, restore } = setUp(true);
  restore();
  expect(listeners.size).toBe(0);
});
