import { useLayoutEffect, useRef } from "react";
import type { VirtualAxisId } from "@/app/project/project-document-types";

/** 3D 视图有焦点时按住点动的键：方向键和主键盘的逗号、句号（< >） */
export type ViewportJogKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Comma" | "Period";

type JogKeyPair = { positive: ViewportJogKey; negative: ViewportJogKey };

/** 虚轴点动（控制页、动作页）：虚轴1 ↑ 正向 ↓ 负向，虚轴2 → 正 ← 负，虚轴3 句号正、逗号负 */
export const VIRTUAL_AXIS_JOG_KEYS: Record<VirtualAxisId, JogKeyPair> = {
  v1: { positive: "ArrowUp", negative: "ArrowDown" },
  v2: { positive: "ArrowRight", negative: "ArrowLeft" },
  v3: { positive: "Period", negative: "Comma" },
};

/** 调试页电机点动：跟按钮图标一致，↓ 正向、↑ 反向（吊点电机正向往下放） */
export const MOTOR_JOG_KEYS: JogKeyPair = { positive: "ArrowDown", negative: "ArrowUp" };

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** 带修饰键的不算；方向键按 key（含 NumLock 关时的小键盘方向键），逗号、句号按键位，不认小键盘的点 */
export const resolveViewportJogKey = (event: KeyLike): ViewportJogKey | null => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  switch (event.key) {
    case "ArrowUp":
    case "ArrowDown":
    case "ArrowLeft":
    case "ArrowRight":
      return event.key;
  }
  return event.code === "Comma" || event.code === "Period" ? event.code : null;
};

/** 按住一个键开始点动，返回松开时调用的停止函数；没起动（被节流、没有能动的物体）返回 null */
export type ViewportJogStart = () => (() => void) | null;

/** 点动面板认的键；没列出的键不归点动 */
export type ViewportJogTarget = Partial<Record<ViewportJogKey, ViewportJogStart>>;

const targets = new Map<symbol, ViewportJogTarget>();
const listeners = new Set<() => void>();

/** 只挂着一个点动面板时才认键；同时挂着两个说不清动哪个，都不动 */
export const readViewportJogTarget = (): ViewportJogTarget | null =>
  targets.size === 1 ? (targets.values().next().value ?? null) : null;

/** 点动面板挂上、换了或撤下时通知（按住的键要停） */
export const subscribeViewportJogTarget = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** 点动面板在可点动时挂上自己认的键；传 null（禁用、卸载）就撤下。target 要保持引用稳定，换了会停掉按住的键 */
export const useViewportJogTarget = (target: ViewportJogTarget | null): void => {
  const owner = useRef(Symbol("viewport-jog"));
  useLayoutEffect(() => {
    if (!target) return;
    const id = owner.current;
    targets.set(id, target);
    for (const listener of listeners) listener();
    return () => {
      targets.delete(id);
      for (const listener of listeners) listener();
    };
  }, [target]);
};

/** 3D 视图里按住的点动键：一次只按住一个，松开、窗口失焦或点动面板变了就停 */
export class ViewportJogKeyHold {
  private hold: { code: string; stop: () => void } | null = null;

  /** 3D 视图有焦点时的按下；返回 true 表示这个键归点动，调用方不要再拿它做别的 */
  keyDown(event: KeyLike & Pick<KeyboardEvent, "repeat">, target: ViewportJogTarget | null): boolean {
    const key = resolveViewportJogKey(event);
    const start = key ? target?.[key] : undefined;
    if (!start) return false;
    // 按住时的自动重复和第二个键只占住按键，不再起动
    if (!event.repeat && !this.hold) {
      const stop = start();
      if (stop) this.hold = { code: event.code, stop };
    }
    return true;
  }

  /** 松开按住的那个键（按键位认，中途按了 Shift 等也能停） */
  keyUp(event: Pick<KeyboardEvent, "code">): void {
    if (this.hold?.code === event.code) this.release();
  }

  release(): void {
    const hold = this.hold;
    this.hold = null;
    hold?.stop();
  }
}
