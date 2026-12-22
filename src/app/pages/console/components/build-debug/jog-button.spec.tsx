// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JogButton } from "./jog-button";
import { DisplayDocumentContext } from "@/app/display/display-document";

afterEach(() => cleanup());

it("releases the motor held at press time when its own display closes", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const host = frame.contentWindow!;
  const doc = host.document;
  const first = vi.fn();
  const second = vi.fn();
  const button = (stop: () => void) => (
    <DisplayDocumentContext.Provider value={doc}>
      <JogButton direction={1} ariaLabel="点动" onHoldStart={() => {}} onHoldEnd={stop}>+</JogButton>
    </DisplayDocumentContext.Provider>
  );
  const view = render(button(first), { container: doc.body.appendChild(doc.createElement("div")) });
  fireEvent.pointerDown(view.getByRole("button"), { button: 0 });
  view.rerender(button(second));
  fireEvent.blur(window);
  expect(first).not.toHaveBeenCalled();
  fireEvent(host, new Event("pagehide"));
  view.unmount();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
  frame.remove();
});

const renderJog = (props: { disabled?: boolean } = {}) => {
  const onHoldStart = vi.fn();
  const onHoldEnd = vi.fn();
  const view = render(
    <JogButton direction={1} ariaLabel="点动正向" onHoldStart={onHoldStart} onHoldEnd={onHoldEnd} {...props}>
      +
    </JogButton>,
  );
  return { onHoldStart, onHoldEnd, view };
};

describe("JogButton 按住时被拿掉也要停", () => {
  it("按住时卸载（换人没了调试权限）先发停止", () => {
    const { onHoldStart, onHoldEnd, view } = renderJog();
    fireEvent.pointerDown(screen.getByRole("button", { name: "点动正向" }));
    expect(onHoldStart).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it("按住时窗口失焦先发停止，抬起不再重复", () => {
    const { onHoldEnd } = renderJog();
    const button = screen.getByRole("button", { name: "点动正向" });
    fireEvent.pointerDown(button);
    fireEvent(window, new Event("blur"));
    fireEvent.pointerUp(button);
    expect(onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it("只在点动启动获准后停止", () => {
    const { onHoldStart, onHoldEnd } = renderJog();
    const button = screen.getByRole("button", { name: "点动正向" });
    onHoldStart.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true);

    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    expect(onHoldEnd).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(button);
    fireEvent.blur(window);
    fireEvent.pointerUp(button);
    expect(onHoldEnd).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(button);
    fireEvent.pointerCancel(button);
    expect(onHoldStart).toHaveBeenCalledTimes(3);
    expect(onHoldEnd).toHaveBeenCalledTimes(2);
  });

  it("没按住时卸载不发停止", () => {
    const { onHoldEnd, view } = renderJog();
    view.unmount();
    expect(onHoldEnd).not.toHaveBeenCalled();
  });

  it("按住时变成禁用先发停止", () => {
    const onHoldStart = vi.fn();
    const onHoldEnd = vi.fn();
    const { rerender } = render(
      <JogButton direction={1} ariaLabel="点动正向" onHoldStart={onHoldStart} onHoldEnd={onHoldEnd}>
        +
      </JogButton>,
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "点动正向" }));
    rerender(
      <JogButton direction={1} ariaLabel="点动正向" onHoldStart={onHoldStart} onHoldEnd={onHoldEnd} disabled>
        +
      </JogButton>,
    );
    expect(onHoldEnd).toHaveBeenCalledTimes(1);
  });
});
