import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { ScreenRect, ViewportCellId } from "@/app/viz3d";
import { clipRectToCell } from "@/app/viz3d/viewports/ViewportLayout";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import { cn } from "@/app/components/ui/utils";
import { targetWindow } from "@/app/display/target-window";
import { useViewportEditCommands } from "./use-viewport-edit-commands";
import { mToMm } from "@/app/project/length-units";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useConfirmedBinding } from "../hooks/use-confirmed-binding";
import { useSetupEditState } from "../hooks/axis-motion";
import { useCoupledSetupLock } from "../hooks/coupled-setup-lock";
import { collectUsedSetupEntityIds, SETUP_ENTITY_ID_MAX, toSetupEntityIdSource } from "../hooks/setup-entity-id";
import { useProjectStore } from "../hooks/use-project-store";
import { hasAdditiveSelectionModifier } from "../hooks/selection-range";
import { useSelection } from "../hooks/use-selection";
import { useViz3DContext } from "./Viz3DProvider";
import { toast } from "sonner";
import { useProject } from "@/app/project/use-project";
import { createDefaultSavedView } from "@/app/project/saved-view";
import {
  isShapePresetDrag,
  placementYForShape,
  readShapePresetDrag,
} from "./shape-preset-drop";
import {
  isMotorHoistDrag,
  readMotorHoistDrag,
  registerMotorHoistDropTarget,
} from "./motor-hoist-drop";
import { DeleteImpactDialog } from "../components/right-sidebar/delete-impact-dialog";
import { BoxSelectOverlay } from "./overlays/BoxSelectOverlay";
import { SceneBuildContextMenuContent } from "./overlays/SceneBuildContextMenu";
import { ModelArrayDialog } from "./overlays/ModelArrayDialog";
import { SequenceContextMenu } from "./overlays/SequenceContextMenu";
import { MotorTelemetryOverlay } from "../components/build-debug/motor-telemetry-overlay";
import { useBuildInspection } from "../components/build-debug/use-build-inspection";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { ViewportOverlay } from "./overlays/ViewportOverlay";
import { GoReadyOverlay } from "./overlays/GoReadyOverlay";
import { useSceneObjectEditActions } from "./use-scene-object-edit-actions";
import { resolveContextMenuObjectId } from "./context-menu-pick";
import {
  isOverDragThreshold,
  PRIMARY_POINTER_BUTTON,
  resolvePointerDownKind,
  resolveViewportDragFinish,
  shouldFinishViewportDrag,
  ViewportTouchGesture,
} from "./viewport-pointer-gestures";
import { resolveViewportKeyCommand } from "./viewport-key-commands";
import {
  readViewportJogTarget,
  subscribeViewportJogTarget,
  ViewportJogKeyHold,
} from "../hooks/viewport-jog-keys";
import type { ModelArrayOptions } from "./model-array";
import { computeSourceAnchorMm, type Vec3Mm } from "./object-clipboard";
import { buildObjectClipboardSnapshots } from "./scene-object-edit";

type ArrayPrompt = {
  projectId: string;
  sourceIds: number[];
  sourceCount: number;
  availableIds: number;
  pivot: Vec3Mm;
};

type DragState = {
  startX: number;
  startY: number;
  startOffsetX: number;
  startOffsetY: number;
  pointerId: number;
  additive: boolean;
  /** Ctrl / ⌘ 或面板 Select 点选时切换选中状态。 */
  toggle: boolean;
  /** Alt 点选时仅取消目标的选中状态。 */
  deselect: boolean;
  /** 框选只在起点所在格里进行 */
  cellId: ViewportCellId | null;
};

const toCanvasRelativeRect = (
  startOffsetX: number,
  startOffsetY: number,
  endOffsetX: number,
  endOffsetY: number,
): ScreenRect => ({
  left: Math.min(startOffsetX, endOffsetX),
  top: Math.min(startOffsetY, endOffsetY),
  width: Math.abs(endOffsetX - startOffsetX),
  height: Math.abs(endOffsetY - startOffsetY),
});

const ViewportSlotContext = createContext<object | null>(null);

export const ViewportSlotProvider = ({ children }: { children: ReactNode }) => (
  <ViewportSlotContext.Provider value={{}}>{children}</ViewportSlotContext.Provider>
);

export const useViewportSlot = () => {
  const ctx = useContext(ViewportSlotContext);
  if (!ctx) {
    throw new Error("useViewportSlot must be used within ViewportSlotProvider");
  }
  return ctx;
};

type ViewportSlotProps = {
  className?: string;
};

/** 3D 视口槽位：canvas 内嵌，Babylon 引擎 mount/unmount 生命周期 */
export const ViewportSlot = ({ className }: ViewportSlotProps) => {
  const engine = useViz3DContext();
  const { currentProject } = useProject();
  const { activeNav } = useConsoleNav();
  const { addObjectFromShape, objects, plcs, motors, createModelArray } = useProjectStore();
  const setupEditState = useSetupEditState();
  const { confirmBindMotorsFromAxis, confirmDialog: axisTypeConfirmDialog } =
    useConfirmedBinding();
  const { replaceSelection, setTreeFocus, clearSelection, multiSelectedIds } = useSelection();
  const { reasonFor } = useCoupledSetupLock();
  const selectionLockReason = setupEditState.reason ?? reasonFor(multiSelectedIds);
  const { isTriple } = useConsoleDisplays();
  const inspection = useBuildInspection();
  const buildMode = activeNav === "devices";
  const controlNav = activeNav === "control";
  // 动作页：双击物体跳到它最近的位姿
  const sequencesNav = activeNav === "sequences";

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [touchGesture] = useState(() => new ViewportTouchGesture());
  const [jogKeys] = useState(() => new ViewportJogKeyHold());
  /** 这次触摸双指转动、缩放前的视角：第三根手指落下时退回去 */
  const undoTouchOrbitZoomRef = useRef<(() => void) | null>(null);
  /** 测量模式下正在画 / 拖标尺的指针 */
  const measurePointerRef = useRef<number | null>(null);
  /** 按在位姿或 GO 目标手柄上的指针 */
  const poseHandlePointerRef = useRef<number | null>(null);
  /** 光标在画布上的位置（画布坐标）；离开画布为 null，快捷键作用于光标所在格 */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const lastContextMenuPickMmRef = useRef<{ x: number; z: number } | null>(null);
  const {
    copySelection,
    pasteClipboard,
    requestDeleteSelection,
    canCopy,
    canPaste,
    canDelete: hasDeleteTarget,
    deleteImpact,
    deleteOpen,
    setDeleteOpen,
    confirmDelete,
    deleteError,
  } = useSceneObjectEditActions({
    getPasteAnchorXZ: () => lastContextMenuPickMmRef.current,
  });
  const canDelete = hasDeleteTarget && !selectionLockReason;
  const deleteLockReason = deleteImpact && (setupEditState.reason ?? reasonFor(deleteImpact.objectIds));
  const [boxRect, setBoxRect] = useState<ScreenRect | null>(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextMenuPoint, setContextMenuPoint] = useState({ x: 0, y: 0 });
  const [contextMenuObjectId, setContextMenuObjectId] = useState<string | null>(null);
  /** 右键所在的那一格（动作页「看全」在这一格里框） */
  const [contextMenuCellId, setContextMenuCellId] = useState<ViewportCellId | null>(null);
  const appliedViewProjectIdRef = useRef<string | null>(null);
  const [arrayPrompt, setArrayPrompt] = useState<ArrayPrompt | null>(null);
  const activeArrayPrompt = arrayPrompt && arrayPrompt.projectId === currentProject?.id ? arrayPrompt : null;
  const closeArray = () => setArrayPrompt(null);
  const requestArray = () => {
    if (!currentProject?.document || setupEditState.readOnly) return;
    const availableIds = new Set(objects.map(({ id }) => id));
    const sourceIds = engine.getSelection().map(Number).filter((id) => availableIds.has(id));
    const snapshots = buildObjectClipboardSnapshots(objects, sourceIds);
    if (snapshots.length === 0) return;
    setArrayPrompt({
      projectId: currentProject.id,
      sourceIds,
      sourceCount: snapshots.length,
      availableIds: SETUP_ENTITY_ID_MAX - collectUsedSetupEntityIds(toSetupEntityIdSource({ objects, plcs, motors })).size,
      pivot: computeSourceAnchorMm(snapshots),
    });
  };
  const generateArray = (options: ModelArrayOptions) => {
    if (!activeArrayPrompt) return "请选择要阵列生成的模型";
    if (setupEditState.readOnly) return setupEditState.reason || "当前无法修改搭建";
    const result = createModelArray(activeArrayPrompt.sourceIds, options);
    if (!result.ok) return result.reason;
    replaceSelection(result.objectIds);
    return null;
  };

  useEffect(() => {
    setArrayPrompt(null);
  }, [activeNav, currentProject?.id]);

  const handleContextMenuOpenChange = useCallback(
    (open: boolean) => {
      setContextMenuOpen(open);
      // Closing always restores orbit; opening disables it so RMB drag won't fight the menu.
      engine.setOrbitEnabled(!open);
    },
    [engine],
  );

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) {
      return;
    }

    engine.mount(canvas);

    // 滚轮缩放光标所在格，不切当前格
    const handleWheel = (event: WheelEvent) => {
      pointerRef.current = { x: event.offsetX, y: event.offsetY };
      engine.applyWheelZoomAt(event.offsetX, event.offsetY, event.deltaY);
      event.preventDefault();
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });

    // 捕获阶段先切当前格，Babylon 的画布监听（目标阶段）才拿到这次按下，轨道输入就挂在这一格上。
    // 多指时第二根手指不切格，免得手势中途换相机。
    const handlePointerDownCapture = (event: PointerEvent) => {
      if (event.target !== canvas || !event.isPrimary) return;
      engine.activateCellAt(event.offsetX, event.offsetY);
    };
    container.addEventListener("pointerdown", handlePointerDownCapture, { capture: true });

    const handlePointerMove = (event: PointerEvent) => {
      pointerRef.current = { x: event.offsetX, y: event.offsetY };
    };
    const handlePointerLeave = () => {
      pointerRef.current = null;
      engine.clearPoseHandleHover();
    };
    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerleave", handlePointerLeave);
    const resetTouches = () => {
      touchGesture.reset();
      undoTouchOrbitZoomRef.current = null;
    };
    canvas.ownerDocument.defaultView?.addEventListener("blur", resetTouches);

    const observer = new (canvas.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver)(() => {
      engine.resize();
    });
    observer.observe(container);

    return () => {
      canvas.removeEventListener("wheel", handleWheel);
      container.removeEventListener("pointerdown", handlePointerDownCapture, { capture: true });
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerleave", handlePointerLeave);
      canvas.ownerDocument.defaultView?.removeEventListener("blur", resetTouches);
      resetTouches();
      pointerRef.current = null;
      observer.disconnect();
      engine.unmount();
      appliedViewProjectIdRef.current = null;
    };
  }, [engine, touchGesture]);

  // 标尺只属于当前工程，换工程 / 关闭工程时清空
  useEffect(() => {
    engine.setMeasurementProject(currentProject?.id ?? null);
  }, [currentProject?.id, engine]);

  // 打开/切换工程后恢复落盘视角；引擎异步 ready 前会排队
  useEffect(() => {
    if (!currentProject) {
      appliedViewProjectIdRef.current = null;
      return;
    }
    const projectId = currentProject.id;

    const view = currentProject.document?.view ?? createDefaultSavedView();
    const apply = () => {
      engine.applySavedView(view);
      appliedViewProjectIdRef.current = projectId;
    };

    apply();
    const handleReady = () => {
      apply();
    };
    engine.events.on("ready", handleReady);
    return () => {
      engine.events.off("ready", handleReady);
    };
  }, [currentProject?.id, currentProject?.document?.view, engine]);

  const { targetCell, focusSelection, copyFromCanvas, deleteFromCanvas, cancelMeasurement } = useViewportEditCommands({
    engine, canvasRef, pointerRef, buildMode, readOnly: setupEditState.readOnly,
    copySelection, pasteClipboard, requestDeleteSelection, canCopy, canPaste, canDelete,
  });

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const document = el.ownerDocument;
    const host = document.defaultView;
    if (!host) return;

    const isEditableTarget = (t: EventTarget | null) => {
      if (!(t instanceof targetWindow(t).HTMLElement)) return false;
      const tag = t.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        t.isContentEditable
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;

      // `.` 聚焦选中物体：任意模式均可用，且不依赖画布焦点（选择可在树/面板中完成）。
      // 3D 视图有焦点且点动认主键盘句号时，画布上的按键点动先拿走了它，这里不再聚焦。
      if (event.key === "." && !event.defaultPrevented) {
        event.preventDefault();
        focusSelection();
        return;
      }

      // 视角快捷键（同 Blender）只在光标停在 3D 上或画布有焦点时生效，不抢别处的按键
      const command = resolveViewportKeyCommand(event);
      if (command && (pointerRef.current || document.activeElement === el)) {
        event.preventDefault();
        const cellId = targetCell() ?? engine.getViewportState()?.activeCellId;
        if (command.kind === "toggleQuad") {
          engine.setLayout(engine.getLayout() === "quad" ? "single" : "quad");
        } else if (cellId && command.kind === "view") {
          engine.setCellView(cellId, command.preset);
        } else if (cellId && command.kind === "toggleOrtho") {
          const cell = engine.getViewportState()?.cells.find((entry) => entry.id === cellId);
          engine.setCellOrthographic(cellId, !(cell?.orthographic ?? false));
        }
        return;
      }

      // 主键盘数字 1/2/3 换 3D 手柄的虚轴（小键盘数字留给视角）；没有这根轴时不拦
      if (
        (sequencesNav || (controlNav && (pointerRef.current !== null || document.activeElement === el))) &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        /^Digit[123]$/.test(event.code)
      ) {
        if (engine.setPoseHandleAxis(`v${event.code.slice(5)}` as "v1" | "v2" | "v3")) event.preventDefault();
        return;
      }

      // 其余编辑快捷键仅在搭建模式且画布聚焦时生效，避免与树/表单快捷键冲突。
      if (!buildMode) return;
      if (document.activeElement !== el) return;

      const mod = event.ctrlKey || event.metaKey;
      // 测量工具（同 Blender）：Delete 删选中标尺、Esc 取消拖动 / 取消选中、Ctrl+C 复制长度；不删物体
      if (engine.getMode() === "measure" && event.key === "Escape") {
        if (event.defaultPrevented || (event.target !== el && event.target !== host && event.target !== document)) return;
        event.preventDefault();
        cancelMeasurement();
        return;
      }
      if (mod && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copyFromCanvas();
        return;
      }
      if (mod && event.key.toLowerCase() === "v") {
        event.preventDefault();
        pasteClipboard("shortcut");
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteFromCanvas();
        return;
      }
    };

    host.addEventListener("keydown", onKeyDown);
    return () => host.removeEventListener("keydown", onKeyDown);
  }, [buildMode, controlNav, sequencesNav, copyFromCanvas, focusSelection, targetCell, pasteClipboard, deleteFromCanvas, cancelMeasurement, engine]);

  // 按键点动：3D 视图有焦点时方向键和逗号、句号交给点动面板，按下在画布上先收（早于窗口上的快捷键）。
  // 按住的键在松开（捕获阶段收，别处拦不住）、窗口失焦或隐藏、点动面板变了、卸载时都停。
  useEffect(() => {
    const el = canvasRef.current;
    const document = el?.ownerDocument;
    const host = document?.defaultView;
    if (!el || !document || !host) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (jogKeys.keyDown(event, readViewportJogTarget())) event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => jogKeys.keyUp(event);
    const release = () => jogKeys.release();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") release();
    };
    el.addEventListener("keydown", onKeyDown);
    host.addEventListener("keyup", onKeyUp, true);
    host.addEventListener("blur", release);
    host.addEventListener("pagehide", release);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const unsubscribe = subscribeViewportJogTarget(release);
    return () => {
      el.removeEventListener("keydown", onKeyDown);
      host.removeEventListener("keyup", onKeyUp, true);
      host.removeEventListener("blur", release);
      host.removeEventListener("pagehide", release);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribe();
      release();
    };
  }, [jogKeys]);

  // 换页时收起右键菜单（搭建页、动作页各有各的菜单）
  const menuNavRef = useRef(activeNav);
  useEffect(() => {
    if (contextMenuOpen && menuNavRef.current !== activeNav) {
      handleContextMenuOpenChange(false);
    }
  }, [activeNav, contextMenuOpen, handleContextMenuOpenChange]);

  // Safety: never leave orbit disabled after unmount / menu teardown.
  useEffect(() => {
    return () => {
      engine.setOrbitEnabled(true);
    };
  }, [engine]);

  const clearDrag = useCallback(() => {
    dragRef.current = null;
    setBoxRect(null);
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const kind = resolvePointerDownKind(event.button);
    if (kind === "camera") {
      event.preventDefault();
      return;
    }
    if (kind !== "boxSelect") {
      return;
    }

    event.currentTarget.focus({ preventScroll: true });

    if (contextMenuOpen) {
      handleContextMenuOpenChange(false);
    } else {
      engine.setOrbitEnabled(true);
    }

    // 测量模式下用左键或单指绘制标尺。
    if (engine.getMode() === "measure") {
      const handled = engine.measurePointerDown(event.nativeEvent.offsetX, event.nativeEvent.offsetY, {
        pointerId: event.pointerId,
        toggleSnap: event.ctrlKey || event.metaKey,
        coarse: event.pointerType !== "mouse",
      });
      if (handled) {
        measurePointerRef.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
      } else {
        measurePointerRef.current = null;
      }
      return;
    }

    if (!event.altKey) {
      // 按在位姿或 GO 目标手柄上时不框选、不点选
      if (engine.poseHandlePointerDown(event.nativeEvent.offsetX, event.nativeEvent.offsetY, event.pointerId)) {
        poseHandlePointerRef.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }

      if (engine.hitsTransformHandle(event.nativeEvent.offsetX, event.nativeEvent.offsetY)) {
        return;
      }
    }

    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      startOffsetX: event.nativeEvent.offsetX,
      startOffsetY: event.nativeEvent.offsetY,
      pointerId: event.pointerId,
      additive: event.shiftKey,
      toggle: hasAdditiveSelectionModifier(event),
      deselect: event.altKey,
      cellId: engine.getCellIdAt(event.nativeEvent.offsetX, event.nativeEvent.offsetY),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  /** 第三根手指落下：退回双指已做的转动和缩放、收起长按弹出的菜单，之后只平移 */
  const beginTouchPan = () => {
    undoTouchOrbitZoomRef.current?.();
    undoTouchOrbitZoomRef.current = null;
    if (contextMenuOpen) handleContextMenuOpenChange(false);
  };

  // 在 Babylon 画布监听前决定由模型还是相机接手指针。
  const handlePointerDownCapture = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === "touch") {
      const transition = touchGesture.start(event);
      if (touchGesture.navigating) {
        // The first finger may already have started an edit. Roll it back before
        // handing the fingers to the camera, including the remaining fingers after lift.
        clearDrag();
        engine.cancelMeasureDrag();
        engine.cancelPoseHandleDrag();
        engine.abortTransformDrag(true);
        measurePointerRef.current = null;
        poseHandlePointerRef.current = null;
        if (transition === "pan") beginTouchPan();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (event.button !== PRIMARY_POINTER_BUTTON || !event.altKey || engine.getMode() === "measure") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.isPrimary) engine.activateCellAt(event.nativeEvent.offsetX, event.nativeEvent.offsetY);
    handlePointerDown(event);
  };

  const handleTouchMoveCapture = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType !== "touch") return;
    const frame = touchGesture.move(event);
    if (!touchGesture.navigating) return;
    event.preventDefault();
    event.stopPropagation();
    if (frame?.kind === "pan") {
      engine.panTouch(frame.dx, frame.dy);
    } else if (frame) {
      undoTouchOrbitZoomRef.current ??= engine.captureTouchView();
      engine.orbitAndZoomTouch(frame.dx, frame.dy, frame.zoomFactor);
    }
  };

  const endTouch = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType !== "touch") return;
    touchGesture.end(event.pointerId);
    // 手指全部抬起：这次转动、缩放定下来，不再撤回
    if (!touchGesture.navigating) undoTouchOrbitZoomRef.current = null;
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (poseHandlePointerRef.current === event.pointerId) {
      // Shift 细调
      engine.poseHandlePointerMove(
        event.nativeEvent.offsetX,
        event.nativeEvent.offsetY,
        event.pointerId,
        event.shiftKey,
      );
      return;
    }
    if (!dragRef.current && measurePointerRef.current === null) {
      // 没按着：只更新手柄悬停
      engine.poseHandlePointerMove(event.nativeEvent.offsetX, event.nativeEvent.offsetY, event.pointerId, false);
    }
    if (measurePointerRef.current === event.pointerId) {
      engine.measurePointerMove(event.nativeEvent.offsetX, event.nativeEvent.offsetY, {
        pointerId: event.pointerId,
        toggleSnap: event.ctrlKey || event.metaKey,
      });
      return;
    }
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.deselect || !isOverDragThreshold(dx, dy)) {
      setBoxRect(null);
      return;
    }
    const rect = toCanvasRelativeRect(
      drag.startOffsetX,
      drag.startOffsetY,
      event.nativeEvent.offsetX,
      event.nativeEvent.offsetY,
    );
    const cellRect = drag.cellId ? engine.getCellRect(drag.cellId) : null;
    setBoxRect(cellRect ? clipRectToCell(rect, cellRect) : rect);
  };

  const finishDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const action = resolveViewportDragFinish({
      additive: drag.additive,
      toggle: drag.toggle,
      deselect: drag.deselect,
      dx: event.clientX - drag.startX,
      dy: event.clientY - drag.startY,
    });

    if (action.kind === "boxSelect") {
      engine.pickInRect(
        toCanvasRelativeRect(
          drag.startOffsetX,
          drag.startOffsetY,
          event.nativeEvent.offsetX,
          event.nativeEvent.offsetY,
        ),
        action.mode,
        drag.cellId ?? undefined,
      );
    } else if (action.kind === "pick") {
      engine.pickAt(event.nativeEvent.offsetX, event.nativeEvent.offsetY, action.mode, action.mode === "single");
    }

    clearDrag();
  };

  /** 手柄的指针抬起或被打断：拖完（或取消）并放开捕获 */
  const releasePoseHandlePointer = (event: ReactPointerEvent<HTMLCanvasElement>, cancelled: boolean): boolean => {
    if (poseHandlePointerRef.current !== event.pointerId) return false;
    poseHandlePointerRef.current = null;
    if (cancelled) engine.cancelPoseHandleDrag();
    else engine.poseHandlePointerUp(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    return true;
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!shouldFinishViewportDrag(event.button)) {
      return;
    }
    if (releasePoseHandlePointer(event, false)) return;
    if (measurePointerRef.current === event.pointerId) {
      measurePointerRef.current = null;
      engine.measurePointerUp(event.nativeEvent.offsetX, event.nativeEvent.offsetY, {
        pointerId: event.pointerId,
        toggleSnap: event.ctrlKey || event.metaKey,
      });
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      return;
    }
    finishDrag(event);
  };

  /** 指针被打断（系统手势、丢失捕获）：放弃进行中的标尺 */
  const abortMeasurePointer = (pointerId: number): boolean => {
    if (measurePointerRef.current !== pointerId) return false;
    measurePointerRef.current = null;
    engine.cancelMeasureDrag();
    return true;
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (releasePoseHandlePointer(event, true)) return;
    if (abortMeasurePointer(event.pointerId)) return;
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    clearDrag();
  };

  const handleLostPointerCapture = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (releasePoseHandlePointer(event, true)) return;
    if (abortMeasurePointer(event.pointerId)) return;
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    clearDrag();
  };

  const canEditStage = buildMode && !setupEditState.readOnly;

  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLCanvasElement>) => {
      if (!canEditStage) return;
      if (isMotorHoistDrag(event.dataTransfer)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "link";
        return;
      }
      if (!isShapePresetDrag(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    [canEditStage],
  );

  const bindDroppedMotors = useCallback(
    async (objectId: number, axisKey: string, motorIds: readonly number[]) => {
      const reason = reasonFor([objectId], motorIds);
      if (reason) {
        toast.warning(reason);
        return;
      }
      const outcome = await confirmBindMotorsFromAxis(objectId, axisKey, motorIds);
      if (outcome === "cancelled") return;
      if (outcome === "rejected") {
        toast.warning("该受控物体已绑定其他主控的驱动单元，不可跨主控混绑");
        return;
      }
      clearSelection();
      const focusMotorId = motorIds[0];
      if (focusMotorId) {
        setTreeFocus({ kind: "motor", id: focusMotorId });
      }
    },
    [clearSelection, confirmBindMotorsFromAxis, reasonFor, setTreeFocus],
  );

  const dropMotors = useCallback((offsetX: number, offsetY: number, motorIds: readonly number[]) => {
    if (!canEditStage) return;
    const pick = engine.peekPickAt(offsetX, offsetY);
    if (pick?.kind !== "hoist-axis") {
      toast.warning("请拖到吊点上以绑定电机");
      return;
    }
    void bindDroppedMotors(Number(pick.objectId), pick.axisKey, motorIds);
  }, [bindDroppedMotors, canEditStage, engine]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas && canEditStage) return registerMotorHoistDropTarget(canvas, dropMotors);
  }, [canEditStage, dropMotors]);

  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLCanvasElement>) => {
      if (!canEditStage) return;
      const motorIds = readMotorHoistDrag(event.dataTransfer);
      if (motorIds) {
        event.preventDefault();
        event.stopPropagation();
        dropMotors(event.nativeEvent.offsetX, event.nativeEvent.offsetY, motorIds.map(Number));
        return;
      }

      const shapeId = readShapePresetDrag(event.dataTransfer);
      if (!shapeId) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const rect = event.currentTarget.getBoundingClientRect();
      const ground = engine.pickGroundAt(event.clientX - rect.left, event.clientY - rect.top);
      const obj = addObjectFromShape(shapeId, {
        x: ground ? mToMm(ground.x) : 0,
        y: placementYForShape(shapeId),
        z: ground ? mToMm(ground.z) : 0,
      });
      if (obj) {
        replaceSelection([obj.id]);
      }
    },
    [addObjectFromShape, canEditStage, dropMotors, engine, replaceSelection],
  );

  const handleCanvasDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!sequencesNav || event.button !== 0 || event.altKey) return;
    engine.doubleClickAt(event.nativeEvent.offsetX, event.nativeEvent.offsetY);
  };

  /**
   * 弹出右键菜单。Linux 上按下右键就发 contextmenu：这时立刻弹，松开右键那一下会落在刚弹出（还在滑入）的菜单上
   * 把它关掉，所以等右键松开再弹；Windows / macOS 松开才发 contextmenu，直接弹。
   */
  const openContextMenuAfterRelease = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const window = targetWindow(event.currentTarget);
    if ((event.buttons & 2) === 0) {
      handleContextMenuOpenChange(true);
      return;
    }
    const open = () => {
      window.removeEventListener("pointerup", open, true);
      window.removeEventListener("pointercancel", open, true);
      window.setTimeout(() => handleContextMenuOpenChange(true), 0);
    };
    window.addEventListener("pointerup", open, true);
    window.addEventListener("pointercancel", open, true);
  };

  /**
   * 手指长按弹菜单时还没抬起。先了结这次按下：不再框选、点选（否则抬手会把多选冲成单选、点空白会清空），
   * 再让画布失焦，Babylon 就此当作指针已松开；留到菜单拿走焦点时它才补松开、把焦点抢回画布，菜单会立刻关掉。
   * Babylon 失焦时会放掉指针捕获，要重新捕获：否则手指滑到菜单上抬起会点中菜单项，画布也收不到抬起，之后触摸全乱。
   */
  const endPressForMenu = (canvas: HTMLCanvasElement, pointerIds: readonly number[]) => {
    clearDrag();
    engine.abortTransformDrag(true);
    canvas.blur();
    for (const id of pointerIds) canvas.setPointerCapture(id);
  };

  const handleCanvasContextMenu = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (touchGesture.navigating) return;
    const pressedIds = touchGesture.pressedIds;
    if (pressedIds.length > 0) {
      // 按住手柄或正在画标尺是要拖，不是要菜单
      if (measurePointerRef.current !== null || engine.isPoseHandleDragging() || engine.isTransformHandleDragging()) return;
      endPressForMenu(event.currentTarget, pressedIds);
    }
    const offsetX = event.nativeEvent.offsetX;
    const offsetY = event.nativeEvent.offsetY;
    if (sequencesNav) {
      // 动作页：右键没选中的物体时先像左键一样选它（选它游标处的位姿）；右键选中的物体保留多选（队形工具用）
      if (engine.isPoseHandleDragging()) return;
      const target = engine.peekPickAt(offsetX, offsetY);
      const objectId =
        target?.kind === "object" ? target.id : target?.kind === "hoist-axis" ? target.objectId : null;
      if (objectId && !engine.getSelection().includes(objectId)) {
        engine.pickAt(offsetX, offsetY, "single", false);
      }
      setContextMenuObjectId(objectId);
      setContextMenuCellId(engine.getCellIdAt(offsetX, offsetY));
      setContextMenuPoint({ x: event.clientX, y: event.clientY });
      menuNavRef.current = activeNav;
      openContextMenuAfterRelease(event);
      return;
    }
    if (!buildMode) {
      return;
    }
    const objectId = resolveContextMenuObjectId(engine.peekPickAt(offsetX, offsetY));
    setContextMenuObjectId(objectId);
    if (objectId && !engine.getSelection().includes(objectId)) {
      engine.setSelection([objectId]);
    }
    const ground = engine.pickGroundAt(offsetX, offsetY);
    lastContextMenuPickMmRef.current = ground
      ? { x: mToMm(ground.x), z: mToMm(ground.z) }
      : null;
    setContextMenuPoint({ x: event.clientX, y: event.clientY });
    menuNavRef.current = activeNav;
    openContextMenuAfterRelease(event);
  };

  return (
    <div
      ref={containerRef}
      data-guide="console-3d-scene"
      className={cn(
        "relative isolate min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg bg-canvas",
        className,
      )}
    >
      <canvas
        ref={canvasRef}
        data-panel-edit-scope
        aria-label="3D viewport canvas"
        data-viewport-context-trigger
        tabIndex={0}
        onPointerDownCapture={handlePointerDownCapture}
        onPointerMoveCapture={handleTouchMoveCapture}
        onPointerUpCapture={endTouch}
        onPointerCancelCapture={endTouch}
        onLostPointerCaptureCapture={endTouch}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onDoubleClick={handleCanvasDoubleClick}
        onContextMenu={handleCanvasContextMenu}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        className="absolute inset-0 size-full touch-none outline-none"
      />
      {buildMode ? (
        <>
          <DropdownMenu
            modal={false}
            open={contextMenuOpen}
            onOpenChange={handleContextMenuOpenChange}
          >
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden
                className="pointer-events-none fixed size-px opacity-0"
                style={{ left: contextMenuPoint.x, top: contextMenuPoint.y }}
              />
            </DropdownMenuTrigger>
            <SceneBuildContextMenuContent
              copySelection={copySelection}
              pasteClipboard={pasteClipboard}
              requestDeleteSelection={requestDeleteSelection}
              requestModelArray={requestArray}
              canArray={Boolean(currentProject?.document) && !setupEditState.readOnly}
              canCopy={canCopy}
              canPaste={canPaste && !setupEditState.readOnly}
              canDelete={canDelete}
              selectionLockReason={selectionLockReason}
              contextObjectId={contextMenuObjectId}
            />
          </DropdownMenu>
          <DeleteImpactDialog
            objectImpact={deleteImpact}
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            onConfirm={deleteLockReason ? () => false : confirmDelete}
            error={deleteLockReason ?? deleteError}
          />
          <ModelArrayDialog prompt={activeArrayPrompt} onClose={closeArray} onGenerate={generateArray} />
        </>
      ) : null}
      {axisTypeConfirmDialog}
      {sequencesNav ? (
        <SequenceContextMenu
          open={contextMenuOpen}
          onOpenChange={handleContextMenuOpenChange}
          point={contextMenuPoint}
          contextObjectId={contextMenuObjectId}
          cellId={contextMenuCellId}
        />
      ) : null}
      <BoxSelectOverlay rect={boxRect} />
      <MotorTelemetryOverlay inspection={isTriple && buildMode ? inspection : undefined} />
      <ViewportOverlay transformLockReason={selectionLockReason} />
      <GoReadyOverlay />
    </div>
  );
};
