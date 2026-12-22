import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { Box, Cpu, Link2, Loader2, LockKeyhole, Plus, ScanLine, Zap } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { PanelHeader } from "@/app/components/ics/panel-header";
import { TabBar } from "@/app/components/ics/tab-bar";
import { TreeView, resolveDropPosition, toDndId } from "@/app/components/ics/tree";
import type { TreeDropArgs, TreeDropHighlight, TreeDndDragData } from "@/app/components/ics/tree";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/app/components/ui/context-menu";
import { cn } from "@/app/components/ui/utils";
import { dropMotorsAtPoint, writeMotorHoistDrag } from "@/app/pages/console/3d/motor-hoist-drop";
import {
  discoveredAxesThrough,
  toScannedAxes,
  type RealAxis,
} from "@/app/pages/console/hooks/plc-online";
import { usePlcRuntime } from "@/app/pages/console/hooks/plc-runtime-provider";
import { useSetupEditState } from "@/app/pages/console/hooks/axis-motion";
import { useCoupledSetupLock } from "@/app/pages/console/hooks/coupled-setup-lock";
import { formatMotorDisplayName } from "@/app/pages/console/hooks/motor-mid";
import { formatPlcDisplayName } from "@/app/pages/console/hooks/plc-display-name";
import type { InsertMotorsPosition } from "@/app/pages/console/hooks/setup-operations";
import { useMasterScan } from "@/app/pages/console/hooks/use-master-scan";
import { useObjectDeletion } from "@/app/pages/console/hooks/use-object-deletion";
import { useProjectStore } from "@/app/pages/console/hooks/use-project-store";
import { usePanelEditorCommand } from "@/app/panel/panel-editor-commands";
import { objectHasUnboundAxes } from "@/app/pages/console/hooks/binding-utils";
import { idsInRange, resolveSelectionMode, toggleSelectionId } from "@/app/pages/console/hooks/selection-range";
import { useSelection } from "@/app/pages/console/hooks/use-selection";
import { resolveMountDropParent } from "@/app/pages/console/hooks/mount-objects";
import { orderByMountTree, resolveMountParentId } from "@/app/project/object-mount";
import type { ControlledObject } from "./config-wizard/config-wizard-types";
import { MotorAddDialog } from "./config-wizard/dialogs/motor-add-dialog";
import { PlcAddDialog } from "./config-wizard/dialogs/plc-add-dialog";
import { PlcScanDialog } from "./config-wizard/dialogs/plc-scan-dialog";
import { DeleteImpactDialog } from "./delete-impact-dialog";
import { MotorInsertMenuItems } from "./motor-insert-menu-items";
import {
  buildBusGroupTreeNode,
  buildDiscoveredTreeNodes,
  buildMotorTreeNode,
  buildPlcTreeNodes,
  computeDeleteImpact,
  deleteImpactRequiresConfirmation,
  getBusGroupTreeId,
  getLinkedCoTreeId,
  getPlcTreeStatus,
  getStructureNodeId,
  type BusGroupTreeNode,
  type DeleteImpact,
  type DeleteTarget,
  type DiscoveredMotorTreeNode,
  type LinkedCoTreeNode,
  type MotorTreeNode,
  type PendingCoNode,
  type PlcTreeNode,
  type PlcTreeStatusTone,
  type StructureTreeNode,
} from "./project-structure-tree-data";
import { PropertySection } from "./property-panel";
import { trackStructureDragPointer } from "./structure-drag-pointer";

const iconBtn =
  "inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border text-muted-foreground hover:bg-accent hover:text-foreground";

type StructureViewId = "all" | "objects" | "masters";

const STRUCTURE_VIEW_TABS: readonly { id: StructureViewId; label: string; guide?: string }[] = [
  { id: "all", label: "全部" },
  { id: "objects", label: "物体", guide: "console-controlled-objects-tab" },
  { id: "masters", label: "主控", guide: "console-masters-tab" },
];

const STATUS_TEXT_CLASS: Record<PlcTreeStatusTone, string> = {
  muted: "text-muted-foreground",
  primary: "text-primary",
  show: "text-show",
  warning: "text-warning",
};

const BUS_NOS = [0, 1] as const;

type StructurePanelNode = PendingCoNode | StructureTreeNode;

const objectDropTarget = { "data-structure-drop-target": "object" } as HTMLAttributes<HTMLDivElement>;
const plcDropTarget = { "data-structure-drop-target": "plc" } as HTMLAttributes<HTMLDivElement>;

const isPendingCo = (node: unknown): node is PendingCoNode =>
  typeof node === "object" && node !== null && "kind" in node && node.kind === "pending-co";

const isPlcNode = (node: unknown): node is PlcTreeNode =>
  typeof node === "object" && node !== null && "kind" in node && node.kind === "plc";

const isMotorNode = (node: unknown): node is MotorTreeNode =>
  typeof node === "object" && node !== null && "kind" in node && node.kind === "motor";

const isBusGroupNode = (node: unknown): node is BusGroupTreeNode =>
  typeof node === "object" && node !== null && "kind" in node && node.kind === "bus-group";

const isDiscoveredMotorNode = (node: unknown): node is DiscoveredMotorTreeNode =>
  typeof node === "object" &&
  node !== null &&
  "kind" in node &&
  node.kind === "discovered-motor";

const isLinkedCoNode = (node: unknown): node is LinkedCoTreeNode =>
  typeof node === "object" && node !== null && "kind" in node && node.kind === "linked-co";

export const ProjectStructurePanel = ({ treeOnly = false }: { treeOnly?: boolean }) => {
  const {
    objects,
    motors,
    plcs,
    getPlcUnassignedMotors,
    getPlcLinkedObjects,
    getObjectMotorsForPlc,
    getPlcMotors,
    findObject,
    removePlc,
    removeMotor,
    removeMotors,
    bindAxis,
    addMotorsFromScannedAxes,
    mountObjects,
  } = useProjectStore();
  const objectDeletion = useObjectDeletion();
  // 没有「编辑工程配置」或轴运动中只能浏览：不显示增删、右键菜单，Delete 键和拖动挂载 / 绑定都不生效
  const setupEdit = useSetupEditState();
  const canEdit = !setupEdit.readOnly;
  const { objectIds: lockedObjects, motorIds: lockedMotors, reasonFor } = useCoupledSetupLock();
  const { getPlcOnline, scan } = usePlcRuntime();
  const {
    multiSelectedIds,
    multiSelectedMotorIds,
    treeFocus,
    select,
    replaceSelection,
    replaceMotorSelection,
    setTreeFocus,
    clearSelection,
  } = useSelection();
  const [structureView, setStructureView] = useState<StructureViewId>("all");
  const masterScan = useMasterScan({ canAdd: canEdit });
  const [plcAddOpen, setPlcAddOpen] = useState(false);
  const [motorAddPlcId, setMotorAddPlcId] = useState<number | null>(null);
  const [motorInsert, setMotorInsert] = useState<{
    anchorMotorId: number;
    plcId: number;
    position: InsertMotorsPosition;
  } | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  /** 已经自动展开过的主控：只有新出现的主控才自动展开，用户收起的不会因为改了别的配置又被撑开 */
  const autoExpandedPlcIdsRef = useRef<Set<number>>(new Set());
  const treeScrollRef = useRef<HTMLDivElement>(null);
  /** 受控物体视图按挂载树显示；记录用户折叠的父物体 */
  const [collapsedObjectIds, setCollapsedObjectIds] = useState<Set<string>>(() => new Set());
  const [dropHighlight, setDropHighlight] = useState<TreeDropHighlight>(null);
  const [activeDragNode, setActiveDragNode] = useState<StructurePanelNode | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ target: DeleteTarget; impact: DeleteImpact } | null>(null);
  const dragPointerRef = useRef<ReturnType<typeof trackStructureDragPointer> | null>(null);
  useEffect(() => () => dragPointerRef.current?.stop(), []);

  useEffect(() => {
    const seen = autoExpandedPlcIdsRef.current;
    const fresh = plcs.filter((plc) => !seen.has(plc.id));
    if (fresh.length === 0) return;
    for (const plc of fresh) seen.add(plc.id);
    setExpandedIds((current) => {
      const next = new Set(current);
      for (const plc of fresh) {
        next.add(String(plc.id));
        for (const busNo of BUS_NOS) next.add(getBusGroupTreeId(plc.id, busNo));
      }
      return next;
    });
  }, [plcs]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  const pendingObjects = useMemo(
    () =>
      objects.filter(
        (object) =>
          !motors.some(
            (motor) => motor.controlledObjectId === object.id && Boolean(motor.axisKey),
          ),
      ),
    [objects, motors],
  );
  const pendingNodes = useMemo<PendingCoNode[]>(
    () => pendingObjects.map((object) => ({ kind: "pending-co", object })),
    [pendingObjects],
  );
  const mountTreeOrder = useMemo(() => orderByMountTree(objects), [objects]);
  const mountChildrenById = useMemo(() => {
    const map = new Map<number, ControlledObject[]>();
    for (const { object, depth } of mountTreeOrder) {
      const parentId = depth > 0 ? resolveMountParentId(objects, object.id) : null;
      if (parentId == null) continue;
      map.set(parentId, [...(map.get(parentId) ?? []), object]);
    }
    return map;
  }, [mountTreeOrder, objects]);
  const allObjectNodes = useMemo<PendingCoNode[]>(
    () =>
      mountTreeOrder
        .filter(({ depth }) => depth === 0)
        .map(({ object }) => ({ kind: "pending-co", object })),
    [mountTreeOrder],
  );
  const plcNodes = useMemo<PlcTreeNode[]>(
    () => plcs.map((plc) => ({ kind: "plc", plc })),
    [plcs],
  );
  const showObjectsSection = structureView === "all" || structureView === "objects";
  const showMastersSection = structureView === "all" || structureView === "masters";
  const objectSectionNodes = structureView === "objects" ? allObjectNodes : pendingNodes;
  const objectSectionEmptyLabel =
    structureView === "objects" ? "暂无受控物体" : "暂无待绑定受控物体";
  const objectSectionTitle = structureView === "objects" ? "受控物体" : "待绑定受控物体";
  const objectSectionAriaLabel = objectSectionTitle;
  const showMountTree = structureView === "objects";
  const getObjectSectionChildren = useCallback(
    (node: PendingCoNode): PendingCoNode[] | undefined => {
      if (!showMountTree) return undefined;
      const children = mountChildrenById.get(node.object.id);
      return children?.map((object) => ({ kind: "pending-co", object }));
    },
    [mountChildrenById, showMountTree],
  );
  const objectSectionExpandedIds = useMemo(
    () =>
      new Set(
        [...mountChildrenById.keys()]
          .map(String)
          .filter((id) => !collapsedObjectIds.has(id)),
      ),
    [collapsedObjectIds, mountChildrenById],
  );
  const handleObjectSectionExpandedChange = useCallback(
    (ids: Set<string>) => {
      setCollapsedObjectIds(
        new Set([...mountChildrenById.keys()].map(String).filter((id) => !ids.has(id))),
      );
    },
    [mountChildrenById],
  );

  /** 高亮的行：选中的物体 / 电机 + 属性面板正在看的那一项（物体在每个主控下都有一行） */
  const selectedIds = useMemo(() => {
    const ids = new Set<string>();
    const objectIds = new Set(multiSelectedIds);
    if (treeFocus?.kind === "controlled-object") objectIds.add(treeFocus.id);
    for (const objectId of objectIds) {
      ids.add(String(objectId));
      for (const plc of plcs) ids.add(getLinkedCoTreeId(plc.id, objectId));
    }
    for (const motorId of multiSelectedMotorIds) ids.add(String(motorId));
    if (treeFocus?.kind === "motor" || treeFocus?.kind === "master") ids.add(String(treeFocus.id));
    return ids;
  }, [multiSelectedIds, multiSelectedMotorIds, plcs, treeFocus]);

  /** Esc / 点树下面的空白处：清空选择 */
  const clearTreeSelection = useCallback(() => {
    clearSelection();
    setTreeFocus(null);
  }, [clearSelection, setTreeFocus]);

  // 在 3D 里（或别处）选中时，展开到选中的行并滚到能看见；只在选择变化时做，不跟用户的收起较劲
  const revealSourceRef = useRef({ motors, plcs, structureView });
  revealSourceRef.current = { motors, plcs, structureView };
  const revealKey = `${treeFocus?.kind ?? ""}:${treeFocus?.id ?? ""}|${multiSelectedIds.join(",")}|${multiSelectedMotorIds.join(",")}`;
  useEffect(() => {
    const { motors: allMotors, plcs: allPlcs, structureView: view } = revealSourceRef.current;
    const ancestors = new Set<string>();
    const targets: string[] = [];
    const motorIds = new Set(multiSelectedMotorIds);
    if (treeFocus?.kind === "motor") motorIds.add(treeFocus.id);
    for (const motorId of motorIds) {
      const motor = allMotors.find((item) => item.id === motorId);
      if (!motor) continue;
      ancestors.add(String(motor.plcId));
      if (view === "masters") ancestors.add(getBusGroupTreeId(motor.plcId, motor.busNo));
      else if (motor.controlledObjectId != null) {
        ancestors.add(getLinkedCoTreeId(motor.plcId, motor.controlledObjectId));
      }
      targets.push(String(motor.id));
    }
    const objectIds = new Set(multiSelectedIds);
    if (treeFocus?.kind === "controlled-object") objectIds.add(treeFocus.id);
    for (const objectId of objectIds) {
      targets.push(String(objectId));
      if (view !== "all") continue;
      for (const plc of allPlcs) {
        if (allMotors.some((motor) => motor.plcId === plc.id && motor.controlledObjectId === objectId)) {
          ancestors.add(String(plc.id));
          targets.push(getLinkedCoTreeId(plc.id, objectId));
        }
      }
    }
    if (treeFocus?.kind === "master") targets.push(String(treeFocus.id));
    if (ancestors.size > 0) {
      setExpandedIds((current) => {
        if ([...ancestors].every((id) => current.has(id))) return current;
        return new Set([...current, ...ancestors]);
      });
    }
    if (targets.length === 0) return;
    const frame = requestAnimationFrame(() => {
      const root = treeScrollRef.current;
      if (!root) return;
      for (const id of targets) {
        const row = root.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(id)}"]`);
        if (row) {
          row.scrollIntoView?.({ block: "nearest" });
          return;
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [revealKey]); // 只在选择本身变化时跟随（工程数据从 ref 读）

  const getStructureChildren = useCallback(
    (node: StructureTreeNode): StructureTreeNode[] | undefined => {
      if (node.kind === "linked-co") {
        const online = getPlcOnline(node.plcId);
        return getObjectMotorsForPlc(node.object.id, node.plcId).map((motor) =>
          buildMotorTreeNode(motor, online),
        );
      }
      if (node.kind === "plc") {
        const online = getPlcOnline(node.plc.id);

        // 主控视图：主控 → C口/D口分组 → 电机，扫到但工程里没有的实轴排在同口末尾
        if (structureView === "masters") {
          const plcMotors = getPlcMotors(node.plc.id);
          return BUS_NOS.filter(
            (busNo) =>
              plcMotors.some((motor) => motor.busNo === busNo) ||
              online.discovered.some((axis) => axis.busNo === busNo),
          ).map((busNo) => buildBusGroupTreeNode(node.plc.id, busNo));
        }

        return buildPlcTreeNodes(
          node.plc,
          getPlcUnassignedMotors(node.plc.id),
          getPlcLinkedObjects(node.plc.id),
          online,
        );
      }
      if (node.kind === "bus-group") {
        const online = getPlcOnline(node.plcId);
        return [
          ...getPlcMotors(node.plcId)
            .filter((motor) => motor.busNo === node.busNo)
            .map((motor) => buildMotorTreeNode(motor, online)),
          ...buildDiscoveredTreeNodes(node.plcId, online, node.busNo),
        ];
      }
      return undefined;
    },
    [
      getObjectMotorsForPlc,
      getPlcLinkedObjects,
      getPlcMotors,
      getPlcOnline,
      getPlcUnassignedMotors,
      structureView,
    ],
  );

  const orderedObjectIds = useMemo(() => {
    const ids: number[] = [];
    const seen = new Set<number>();
    const push = (id: number) => {
      if (seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    if (showObjectsSection) {
      if (showMountTree) {
        for (const { object } of mountTreeOrder) push(object.id);
      } else {
        for (const node of objectSectionNodes) push(node.object.id);
      }
    }
    if (showMastersSection) {
      const walk = (nodes: StructureTreeNode[]) => {
        for (const node of nodes) {
          if (node.kind === "linked-co") push(node.object.id);
          const children = getStructureChildren(node);
          if (children) walk(children);
        }
      };
      walk(plcNodes);
    }
    return ids;
  }, [
    getStructureChildren,
    mountTreeOrder,
    objectSectionNodes,
    plcNodes,
    showMastersSection,
    showMountTree,
    showObjectsSection,
  ]);

  const orderedMotorIds = useMemo(() => {
    const ids: number[] = [];
    const walk = (nodes: StructureTreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === "motor") ids.push(node.motor.id);
        const children = getStructureChildren(node);
        if (children) walk(children);
      }
    };
    walk(plcNodes);
    return ids;
  }, [getStructureChildren, plcNodes]);

  const pruneObjectSelection = useCallback(
    (removedIds: readonly number[]) => {
      const removed = new Set(removedIds);
      const remaining = multiSelectedIds.filter((id) => !removed.has(id));
      if (remaining.length === 0) {
        clearSelection();
        setTreeFocus(null);
        return;
      }
      replaceSelection(remaining);
      if (treeFocus?.kind === "controlled-object" && removed.has(treeFocus.id)) {
        setTreeFocus(null);
      }
    },
    [clearSelection, multiSelectedIds, replaceSelection, setTreeFocus, treeFocus],
  );

  const objectTargetIds = useCallback(
    (id: number) => multiSelectedIds.includes(id) ? multiSelectedIds : [id],
    [multiSelectedIds],
  );
  const motorTargetIds = useCallback(
    (id: number) => multiSelectedMotorIds.includes(id) ? multiSelectedMotorIds : [id],
    [multiSelectedMotorIds],
  );

  // 删主控会删掉下属电机；删父物体也会改写直接子物体的挂载及姿态。
  const deletionLock = useCallback((target: DeleteTarget): string | null => {
    if (setupEdit.readOnly) return setupEdit.reason ?? "工程配置只读";
    if (target.kind === "plc") return reasonFor([], getPlcMotors(target.plcId).map(motor => motor.id));
    if (target.kind === "motor") return reasonFor([], [target.motorId]);
    if (target.kind === "motors") return reasonFor([], target.motorIds);
    const ids = target.kind === "objects" ? target.objectIds : [target.objectId];
    const children = ids.flatMap(id => mountChildrenById.get(id) ?? []);
    return reasonFor([...ids, ...children.map(child => child.id)]);
  }, [getPlcMotors, mountChildrenById, reasonFor, setupEdit]);

  const executeDelete = useCallback(
    (target: DeleteTarget) => {
      if (deletionLock(target)) return;
      if (target.kind === "motor") removeMotor(target.motorId);
      else if (target.kind === "motors") removeMotors(target.motorIds);
      else if (target.kind === "plc") removePlc(target.plcId);
      clearSelection();
      setTreeFocus(null);
    },
    [clearSelection, deletionLock, removeMotor, removeMotors, removePlc, setTreeFocus],
  );

  const requestObjectDelete = useCallback(
    (objectId: number) => {
      const objectIds = objectTargetIds(objectId);
      if (deletionLock({ kind: "objects", objectIds })) return;
      objectDeletion.requestDelete(objectIds);
    },
    [deletionLock, objectTargetIds, objectDeletion],
  );

  const requestDelete = useCallback(
    (target: DeleteTarget, alwaysConfirm = false) => {
      if (deletionLock(target)) return;
      if (target.kind === "object") {
        requestObjectDelete(target.objectId);
        return;
      }
      if (target.kind === "objects") {
        objectDeletion.requestDelete(target.objectIds);
        return;
      }

      const impact = computeDeleteImpact(target, { objects, motors, plcs });
      if (!impact) return;

      if (alwaysConfirm || deleteImpactRequiresConfirmation(impact)) {
        setPendingDelete({ target, impact });
        return;
      }

      executeDelete(target);
    },
    [deletionLock, executeDelete, motors, objectDeletion, objects, plcs, requestObjectDelete],
  );

  const resolveMotorDeleteTarget = useCallback(
    (motorId: number): DeleteTarget => {
      if (multiSelectedMotorIds.length > 1 && multiSelectedMotorIds.includes(motorId)) {
        return { kind: "motors", motorIds: [...multiSelectedMotorIds] };
      }
      return { kind: "motor", motorId };
    },
    [multiSelectedMotorIds],
  );

  const handleConfirmDelete = useCallback(() => {
    if (pendingDelete) executeDelete(pendingDelete.target);
    setPendingDelete(null);
  }, [executeDelete, pendingDelete]);

  const objectDeleteLock = objectDeletion.impact
    ? deletionLock({ kind: "objects", objectIds: objectDeletion.impact.objectIds })
    : null;
  const handleConfirmObjectDelete = useCallback((): boolean => {
    if (objectDeleteLock) return false;
    const removedIds = objectDeletion.impact?.objectIds ?? [];
    const outcome = objectDeletion.confirmDelete();
    if (outcome === "deleted") {
      pruneObjectSelection(removedIds);
      return true;
    }
    if (outcome === "no-op") {
      pruneObjectSelection(
        removedIds.length > 0
          ? removedIds
          : multiSelectedIds.filter((id) => !findObject(id)),
      );
      return true;
    }
    return false;
  }, [findObject, multiSelectedIds, objectDeleteLock, objectDeletion, pruneObjectSelection]);

  const handleObjectDeleteOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) objectDeletion.cancelDelete();
    },
    [objectDeletion],
  );

  /** 删除键作用于高亮的选择，优先级和属性面板一致 */
  const selectionDeleteTarget = useMemo((): DeleteTarget | null => {
    if (multiSelectedMotorIds.length > 0) return resolveMotorDeleteTarget(multiSelectedMotorIds[0]!);
    if (treeFocus?.kind === "master") return { kind: "plc", plcId: treeFocus.id };
    if (treeFocus?.kind === "motor") return { kind: "motor", motorId: treeFocus.id };
    if (multiSelectedIds.length > 0) return { kind: "objects", objectIds: multiSelectedIds };
    if (treeFocus?.kind === "controlled-object") return { kind: "objects", objectIds: [treeFocus.id] };
    return null;
  }, [multiSelectedIds, multiSelectedMotorIds, resolveMotorDeleteTarget, treeFocus]);

  /** 键盘 Delete：有选择时删选择（焦点可能停在刚取消选中的行上），没有选择时删聚焦的行 */
  const handleDeleteKey = useCallback(
    (node: StructurePanelNode) => {
      // 点待加入实轴时高亮的是它的主控，不能当成要删主控
      if (isDiscoveredMotorNode(node)) return;
      if (selectionDeleteTarget) requestDelete(selectionDeleteTarget);
      else if (isPlcNode(node)) requestDelete({ kind: "plc", plcId: node.plc.id });
      else if (isPendingCo(node) || isLinkedCoNode(node)) requestObjectDelete(node.object.id);
      else if (isMotorNode(node)) requestDelete({ kind: "motor", motorId: node.motor.id });
    },
    [requestDelete, requestObjectDelete, selectionDeleteTarget],
  );

  // 面板「删除」键不产生键盘事件，要单独登记。它看高亮的选择，不要求焦点在树里：轴运动启停会重建各行、丢掉焦点。
  // 因此一律先确认；焦点在 3D 画布时归画布处理。
  usePanelEditorCommand(
    treeScrollRef,
    "Delete",
    selectionDeleteTarget !== null && !deletionLock(selectionDeleteTarget),
    () => { if (selectionDeleteTarget) requestDelete(selectionDeleteTarget, true); },
  );

  /** 加入一根实轴时，同口排在它前面的待加入实轴一起加入，电机才能按口内顺序对上实轴 */
  const handleAdoptDiscovered = useCallback(
    (plcId: number, axis: RealAxis) => {
      const axes = discoveredAxesThrough(getPlcOnline(plcId), axis);
      if (axes.length === 0) return;
      addMotorsFromScannedAxes(plcId, toScannedAxes(axes));
    },
    [addMotorsFromScannedAxes, getPlcOnline],
  );

  /** 受控物体视图：拖到物体中部 = 挂载到它；拖到上下沿 = 与它同级（根层即解除挂载） */
  const resolveObjectDropParent = useCallback(
    ({ dragNode, dropNode, dropPosition }: TreeDropArgs<StructurePanelNode>) => {
      if (!showMountTree || !isPendingCo(dragNode) || !isPendingCo(dropNode)) return undefined;
      return resolveMountDropParent(
        objects,
        objectTargetIds(dragNode.object.id),
        dropNode.object.id,
        dropPosition,
      );
    },
    [objectTargetIds, objects, showMountTree],
  );

  const handleDrop = useCallback(
    (args: TreeDropArgs<StructurePanelNode>) => {
      const { dragNode, dropNode, dropPosition } = args;
      if (isPendingCo(dragNode) && isPlcNode(dropNode) && dropPosition === "inside") {
        setTreeFocus({ kind: "master", id: dropNode.plc.id });
        return;
      }
      const parentId = resolveObjectDropParent(args);
      if (parentId === undefined || !isPendingCo(dragNode)) return;
      mountObjects(objectTargetIds(dragNode.object.id), parentId);
      if (parentId != null) {
        setCollapsedObjectIds((current) => {
          if (!current.has(String(parentId))) return current;
          const next = new Set(current);
          next.delete(String(parentId));
          return next;
        });
      }
    },
    [objectTargetIds, mountObjects, resolveObjectDropParent, setTreeFocus],
  );

  const canDragMotor = useCallback(
    (node: StructureTreeNode): node is MotorTreeNode =>
      canEdit && isMotorNode(node) && !reasonFor([], motorTargetIds(node.motor.id)),
    [canEdit, motorTargetIds, reasonFor],
  );

  const getMotorRowProps = useCallback(
    (node: StructureTreeNode) => {
      if (!canDragMotor(node)) return undefined;
      return {
        draggable: true,
        // 手指由整行的指针传感器接管；鼠标保留原生拖放的数据载荷。
        onPointerDownCapture: (event: React.PointerEvent<HTMLDivElement>) => {
          event.currentTarget.draggable = event.pointerType !== "touch" &&
            !(event.target as Element).closest("button,input");
        },
        onDragStart: (event: DragEvent<HTMLDivElement>) => {
          writeMotorHoistDrag(event.dataTransfer, motorTargetIds(node.motor.id).map(String));
        },
      };
    },
    [canDragMotor, motorTargetIds],
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as TreeDndDragData<StructurePanelNode> | undefined;
    const doc = treeScrollRef.current?.ownerDocument;
    dragPointerRef.current?.stop();
    dragPointerRef.current = doc ? trackStructureDragPointer(doc, event.activatorEvent as PointerEvent) : null;
    setActiveDragNode(data?.node ?? null);
  }, []);

  const resolveDragTarget = (
    event: DragMoveEvent | DragEndEvent,
    point: { x: number; y: number } | null | undefined,
  ) => {
    const panel = treeScrollRef.current;
    const data = event.active.data.current as TreeDndDragData<StructurePanelNode> | undefined;
    if (!canEdit || !panel || !point || !isPendingCo(data?.node)) return null;
    const dragNode = data.node;
    if (reasonFor(objectTargetIds(dragNode.object.id))) return null;
    const hit = panel.ownerDocument.elementFromPoint(point.x, point.y);
    const row = hit?.closest<HTMLElement>("[data-structure-drop-target]");
    if (!row || !panel.contains(row)) return null;
    const id = Number(row.dataset.treeId);
    const rect = row.getBoundingClientRect();
    const dropPosition = resolveDropPosition(point.y, rect.top, rect.height);
    if (row.dataset.structureDropTarget === "plc") {
      if (structureView !== "all" || dropPosition !== "inside") return null;
      if (!pendingObjects.some((item) => item.id === dragNode.object.id)) return null;
      const plc = plcs.find((item) => item.id === id);
      if (!plc) return null;
      return {
        args: { dragNode, dropNode: { kind: "plc" as const, plc }, dropPosition },
        overId: toDndId("plc-tree", String(id)),
      };
    }
    if (id === dragNode.object.id) return null;
    const object = objects.find((item) => item.id === id);
    if (!object || !objects.some((item) => item.id === dragNode.object.id)) return null;
    const args = { dragNode, dropNode: { kind: "pending-co" as const, object }, dropPosition };
    if (resolveObjectDropParent(args) === undefined) return null;
    return { args, overId: toDndId("pending-co", String(id)) };
  };

  const handleDragMove = (event: DragMoveEvent) => {
    const target = resolveDragTarget(event, dragPointerRef.current?.point());
    setDropHighlight(target ? { overId: target.overId, position: target.args.dropPosition } : null);
  };

  const handleDragCancel = useCallback(() => {
    dragPointerRef.current?.stop();
    dragPointerRef.current = null;
    setDropHighlight(null);
    setActiveDragNode(null);
  }, []);

  const handleDragEnd = (event: DragEndEvent) => {
    const point = dragPointerRef.current?.releasePoint();
    handleDragCancel();
    if (!canEdit || !point) return;
    const node = (event.active.data.current as TreeDndDragData<StructurePanelNode> | undefined)?.node;
    if (isMotorNode(node)) {
      if (!canDragMotor(node)) return;
      const doc = treeScrollRef.current?.ownerDocument;
      if (doc) dropMotorsAtPoint(doc, point.x, point.y, motorTargetIds(node.motor.id));
      return;
    }
    const target = resolveDragTarget(event, point);
    if (target) handleDrop(target.args);
  };

  const renderDragOverlayLabel = (node: StructurePanelNode) => {
    if (isPendingCo(node)) return node.object.name;
    if (isPlcNode(node)) return formatPlcDisplayName(plcs, node.plc);
    if (isBusGroupNode(node)) return node.label;
    if (isMotorNode(node)) return formatMotorDisplayName(motors, node.motor);
    if (isDiscoveredMotorNode(node)) return node.label;
    return node.object.name;
  };

  const renderDragOverlayIcon = (node: StructurePanelNode) => {
    if (isPendingCo(node) || isLinkedCoNode(node)) {
      return <Box className="h-3.5 w-3.5" aria-hidden />;
    }
    if (isPlcNode(node)) return <Cpu className="h-3.5 w-3.5" aria-hidden />;
    if (isDiscoveredMotorNode(node)) {
      return <Zap className="h-3.5 w-3.5 opacity-50" aria-hidden />;
    }
    return <Zap className="h-3.5 w-3.5" aria-hidden />;
  };

  const renderStructureIcon = (node: StructureTreeNode) => {
    if (node.kind === "plc") {
      const status = getPlcTreeStatus(getPlcOnline(node.plc.id));
      return <Cpu className={cn("h-3.5 w-3.5", STATUS_TEXT_CLASS[status.iconTone])} aria-hidden />;
    }
    if (node.kind === "bus-group") {
      return <span className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    }
    if (node.kind === "discovered-motor") {
      return <Zap className="h-3.5 w-3.5 text-muted-foreground opacity-50" aria-hidden />;
    }
    if (node.kind === "motor") {
      const iconClass =
        node.status === "modelMismatch"
          ? "text-warning"
          : node.status === "online"
            ? "text-show"
            : "text-muted-foreground";
      return <Zap className={cn("h-3.5 w-3.5", iconClass)} aria-hidden />;
    }
    if (node.kind === "linked-co") {
      const fullyBound = !objectHasUnboundAxes(node.object, motors);
      return (
        <Box
          className={cn("h-3.5 w-3.5", fullyBound ? "text-show" : "text-warning")}
          aria-hidden
        />
      );
    }
    return <Box className="h-3.5 w-3.5" aria-hidden />;
  };

  const lockIcon = (reason: string | null) => reason && (
    <span className="shrink-0 text-muted-foreground" title={reason} role="img" aria-label={reason}>
      <LockKeyhole className="size-3" aria-hidden />
    </span>
  );

  const renderObjectLabel = (node: PendingCoNode | LinkedCoTreeNode) => (
    <>
      <span className="min-w-0 truncate">{node.object.name}</span>
      {lockIcon(reasonFor([node.object.id]))}
    </>
  );

  const renderStructureLabel = (node: StructureTreeNode) => {
    if (node.kind === "plc") {
      const status = getPlcTreeStatus(getPlcOnline(node.plc.id));

      return (
        <>
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-1">
            <span className="min-w-0 truncate">{formatPlcDisplayName(plcs, node.plc)}</span>
            <span className="min-w-0 truncate font-mono text-mono-sm tabular-nums text-muted-foreground">
              {node.plc.ip || "—"}
            </span>
          </div>
          {status.label ? (
            <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
              {status.label}
            </span>
          ) : null}
        </>
      );
    }
    if (node.kind === "bus-group") {
      return <span className="min-w-0 truncate text-foreground">{node.label}</span>;
    }
    // 在线与否看图标颜色：绿在线、黄型号不符、灰离线 / 未扫描
    if (node.kind === "motor") {
      return (
        <>
          <span className="min-w-0 truncate font-mono tabular-nums">
            {formatMotorDisplayName(motors, node.motor)}
          </span>
          {lockIcon(reasonFor([], [node.motor.id]))}
        </>
      );
    }
    if (node.kind === "discovered-motor") {
      const unknownModel = node.axis.productModel === null;
      return (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <span className="shrink-0 font-mono text-mono-sm tabular-nums">{node.label}</span>
          <span className={`min-w-0 truncate text-body-sm ${unknownModel ? "text-warning" : ""}`}>
            {node.modelLabel}
          </span>
        </span>
      );
    }
    return renderObjectLabel(node);
  };

  const handleJumpToBoundObject = useCallback(
    (objectId: number, plcId?: number) => {
      setStructureView("all");
      if (plcId != null) {
        setExpandedIds((current) => {
          const next = new Set(current);
          next.add(String(plcId));
          next.add(getLinkedCoTreeId(plcId, objectId));
          return next;
        });
      }
      select(objectId);
      setTreeFocus({ kind: "controlled-object", id: objectId });
    },
    [select, setTreeFocus],
  );

  const renderStructureExtra = (node: StructureTreeNode) => {
    if (node.kind === "discovered-motor") {
      if (!canEdit) return null;
      return (
        <button
          type="button"
          aria-label={`加入工程 ${node.label}`}
          className="inline-flex h-7 shrink-0 items-center rounded-sm px-2 text-body-sm text-primary hover:bg-muted pointer-coarse:h-11"
          onClick={(event) => {
            event.stopPropagation();
            handleAdoptDiscovered(node.plcId, node.axis);
          }}
        >
          加入
        </button>
      );
    }
    if (
      node.kind === "motor" &&
      structureView === "masters" &&
      node.motor.controlledObjectId != null
    ) {
      const objectId = node.motor.controlledObjectId;
      const objectName = objects.find((item) => item.id === objectId)?.name ?? "模型";
      return (
        <button
          type="button"
          aria-label={`跳转到 ${objectName}`}
          title={`跳转到 ${objectName}`}
          className={iconBtn}
          onClick={(event) => {
            event.stopPropagation();
            handleJumpToBoundObject(objectId, node.motor.plcId);
          }}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden />
        </button>
      );
    }
    if (node.kind !== "plc" || !canEdit) return null;
    return (
      <button
        data-guide="console-real-axis-add"
        type="button"
        aria-label={`${formatPlcDisplayName(plcs, node.plc)} 手动添加电机`}
        className={iconBtn}
        title="手动添加电机"
        onClick={(event) => {
          event.stopPropagation();
          setMotorAddPlcId(node.plc.id);
        }}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
      </button>
    );
  };

  const handleUnbindMotor = useCallback(
    (motorId: number) => {
      if (!canEdit || lockedMotors.has(motorId)) return;
      const motor = motors.find((item) => item.id === motorId);
      if (motor?.controlledObjectId == null || motor.axisKey == null) return;
      bindAxis(motor.controlledObjectId, motor.axisKey, null);
    },
    [bindAxis, canEdit, lockedMotors, motors],
  );

  const renderStructureContextMenu = (node: StructureTreeNode) => {
    if (isDiscoveredMotorNode(node)) {
      return (
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => handleAdoptDiscovered(node.plcId, node.axis)}>
            加入工程
          </ContextMenuItem>
        </ContextMenuContent>
      );
    }

    if (isMotorNode(node)) {
      const isBound = node.motor.controlledObjectId != null && node.motor.axisKey != null;
      const locked = lockedMotors.has(node.motor.id);
      const isMotorMultiSelect =
        multiSelectedMotorIds.length > 1 &&
        multiSelectedMotorIds.includes(node.motor.id);

      return (
        <ContextMenuContent className={isMotorMultiSelect ? undefined : "min-w-55"}>
          {!isMotorMultiSelect && !locked ? (
            <>
              <MotorInsertMenuItems
                onRequestInsert={(position) =>
                  setMotorInsert({
                    anchorMotorId: node.motor.id,
                    plcId: node.motor.plcId,
                    position,
                  })
                }
              />
              <ContextMenuSeparator />
            </>
          ) : null}
          <ContextMenuItem
            disabled={!isBound || locked}
            onSelect={() => handleUnbindMotor(node.motor.id)}
          >
            解绑吊点
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            data-guide="console-real-axis-delete"
            variant="destructive"
            disabled={Boolean(deletionLock(resolveMotorDeleteTarget(node.motor.id)))}
            onSelect={() => requestDelete(resolveMotorDeleteTarget(node.motor.id))}
          >
            删除
          </ContextMenuItem>
        </ContextMenuContent>
      );
    }

    if (isLinkedCoNode(node)) {
      return (
        <ContextMenuContent>
          <ContextMenuItem
            variant="destructive"
            disabled={Boolean(deletionLock({ kind: "objects", objectIds: objectTargetIds(node.object.id) }))}
            onSelect={() => requestObjectDelete(node.object.id)}
          >
            删除
          </ContextMenuItem>
        </ContextMenuContent>
      );
    }

    if (!isPlcNode(node)) return null;

    return (
      <ContextMenuContent>
        <ContextMenuItem
          data-guide="console-master-delete"
          variant="destructive"
          disabled={Boolean(deletionLock({ kind: "plc", plcId: node.plc.id }))}
          onSelect={() => requestDelete({ kind: "plc", plcId: node.plc.id })}
        >
          删除
        </ContextMenuItem>
      </ContextMenuContent>
    );
  };

  /** 连选的起点在接着连选时不变：选过头了再点近一点的行，就缩回到那一行 */
  const rangeAnchorRef = useRef<number | null>(null);
  const selectRange = (orderedIds: readonly number[], selected: readonly number[], id: number) => {
    const kept = rangeAnchorRef.current;
    const anchor = kept !== null && selected.includes(kept) ? kept : selected.at(-1);
    const ids = idsInRange(orderedIds, anchor, id);
    rangeAnchorRef.current = anchor != null && ids.includes(anchor) ? anchor : id;
    return ids;
  };

  const handleObjectSelect = (id: number, event: MouseEvent | KeyboardEvent) => {
    const mode = resolveSelectionMode(event);
    if (mode !== "range") rangeAnchorRef.current = null;
    if (mode === "replace") {
      select(id);
      setTreeFocus({ kind: "controlled-object", id });
      return;
    }
    const ids = mode === "toggle" ? toggleSelectionId(multiSelectedIds, id)
      : selectRange(orderedObjectIds, multiSelectedIds, id);
    replaceSelection(ids);
    const focus = ids.includes(id) ? id : ids.at(-1);
    setTreeFocus(focus == null ? null : { kind: "controlled-object", id: focus });
  };

  const handleStructureSelect = (
    node: StructureTreeNode,
    event: MouseEvent | KeyboardEvent,
  ) => {
    // C口 / D口 只是分组：点它展开 / 收起，不动选择
    if (node.kind === "bus-group") {
      const id = getBusGroupTreeId(node.plcId, node.busNo);
      setExpandedIds((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    if (node.kind === "discovered-motor") {
      clearSelection();
      setTreeFocus({ kind: "master", id: node.plcId });
      return;
    }
    if (node.kind === "linked-co") {
      handleObjectSelect(node.object.id, event);
      return;
    }
    if (node.kind === "plc") {
      clearSelection();
      setTreeFocus({ kind: "master", id: node.plc.id });
      return;
    }
    // motor — 单击选中（再点不取消）；未连接限制仅在调试 Tab
    const motorMode = resolveSelectionMode(event);
    if (motorMode !== "range") rangeAnchorRef.current = null;
    if (motorMode === "toggle") {
      const ids = toggleSelectionId(multiSelectedMotorIds, node.motor.id);
      replaceMotorSelection(ids);
      const focus = ids.includes(node.motor.id) ? node.motor.id : ids.at(-1);
      setTreeFocus(focus == null ? null : { kind: "motor", id: focus });
      return;
    }
    if (motorMode === "range") {
      const selected = multiSelectedMotorIds.length === 0 && treeFocus?.kind === "motor"
        ? [treeFocus.id]
        : multiSelectedMotorIds;
      replaceMotorSelection(selectRange(orderedMotorIds, selected, node.motor.id));
      setTreeFocus({ kind: "motor", id: node.motor.id });
      return;
    }
    replaceMotorSelection([node.motor.id]);
    setTreeFocus({ kind: "motor", id: node.motor.id });
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-row overflow-hidden">
      <div
        ref={treeScrollRef}
        className={cn("custom-scrollbar flex min-h-0 shrink-0 flex-col overflow-y-auto bg-card", treeOnly ? "w-full" : "w-[280px]")}
      >
        <TabBar tabs={STRUCTURE_VIEW_TABS} active={structureView} onChange={setStructureView} />
        <DndContext
          sensors={sensors}
          collisionDetection={pointerWithin}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          {showObjectsSection ? (
            <>
              <PanelHeader title={objectSectionTitle} icon={Box} />
              {objectSectionNodes.length > 0 ? (
                <TreeView
                  nodes={objectSectionNodes}
                  getNodeId={getStructureNodeId}
                  getChildren={getObjectSectionChildren}
                  expandedIds={showMountTree ? objectSectionExpandedIds : new Set()}
                  onExpandedChange={showMountTree ? handleObjectSectionExpandedChange : () => {}}
                  selectedIds={selectedIds}
                  onClearSelection={clearTreeSelection}
                  onSelect={(node, event) => handleObjectSelect(node.object.id, event)}
                  onDelete={canEdit ? handleDeleteKey : undefined}
                  renderLabel={renderObjectLabel}
                  renderIcon={() => <Box className="h-3.5 w-3.5" aria-hidden />}
                  renderContextMenu={canEdit ? (node) => (
                    <ContextMenuContent>
                      {node.object.parentId != null ? (
                        <ContextMenuItem disabled={lockedObjects.has(node.object.id)} onSelect={() => mountObjects([node.object.id], null)}>
                          解除挂载
                        </ContextMenuItem>
                      ) : null}
                      <ContextMenuItem
                        variant="destructive"
                        disabled={Boolean(deletionLock({ kind: "objects", objectIds: objectTargetIds(node.object.id) }))}
                        onSelect={() => requestObjectDelete(node.object.id)}
                      >
                        删除
                      </ContextMenuItem>
                    </ContextMenuContent>
                  ) : undefined}
                  dndIdPrefix="pending-co"
                  getRowProps={() => objectDropTarget}
                  dndContext="none"
                  draggable={canEdit && ((node) => !reasonFor(objectTargetIds(node.object.id)))}
                  droppable={canEdit && showMountTree}
                  dropHighlight={dropHighlight}
                  aria-label={objectSectionAriaLabel}
                />
              ) : (
                <p className="px-3 py-2 text-body-sm text-muted-foreground">
                  {objectSectionEmptyLabel}
                </p>
              )}
            </>
          ) : null}

          {showMastersSection ? (
            <>
              <PanelHeader
                title="主控"
                icon={Cpu}
                extra={
                  <div className="flex items-center gap-1">
                    {/* 扫描只读网络，不改工程：只读时也能刷新在线状态 */}
                    <button
                      data-guide="console-master-scan"
                      type="button"
                      aria-label={scan.error ? `扫描主控（${scan.error}）` : "扫描主控"}
                      aria-busy={masterScan.scanning}
                      disabled={masterScan.scanning}
                      className={cn(
                        iconBtn,
                        "relative bg-primary text-primary-foreground hover:text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40",
                      )}
                      title={scan.error ?? "扫描主控"}
                      onClick={masterScan.startScan}
                    >
                      {masterScan.scanning ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : (
                        <ScanLine className="h-3.5 w-3.5" aria-hidden />
                      )}
                      {/* 上次扫描失败：按钮角上一个黄点，再点一次就是重试 */}
                      {scan.error && !masterScan.scanning ? (
                        <span
                          className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-warning ring-2 ring-muted"
                          aria-hidden
                        />
                      ) : null}
                    </button>
                    {canEdit ? (
                      <button
                        data-guide="console-master-add"
                        type="button"
                        aria-label="添加主控"
                        className={iconBtn}
                        title="添加主控"
                        onClick={() => setPlcAddOpen(true)}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                }
              />
              <TreeView
                data-guide="console-master-tree"
                nodes={plcNodes}
                getNodeId={getStructureNodeId}
                getChildren={getStructureChildren}
                expandedIds={expandedIds}
                onExpandedChange={setExpandedIds}
                selectedIds={selectedIds}
                onClearSelection={clearTreeSelection}
                onSelect={handleStructureSelect}
                onDelete={canEdit ? handleDeleteKey : undefined}
                renderLabel={renderStructureLabel}
                renderIcon={renderStructureIcon}
                renderExtra={renderStructureExtra}
                renderContextMenu={canEdit ? renderStructureContextMenu : undefined}
                getRowProps={(node) => isPlcNode(node) ? plcDropTarget : getMotorRowProps(node)}
                dndIdPrefix="plc-tree"
                dndContext="none"
                draggable={canEdit && canDragMotor}
                droppable={(node) => canEdit && structureView === "all" && node.kind === "plc"}
                dropHighlight={dropHighlight}
                aria-label="主控结构"
              />
            </>
          ) : null}
          {/* 点树下面的空白处取消选择 */}
          <div className="min-h-12 flex-1" aria-hidden onClick={clearTreeSelection} />
          <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
            {activeDragNode ? (
              <div className="flex items-center gap-2 rounded-md bg-card px-3 py-2 opacity-90 shadow-lg">
                {renderDragOverlayIcon(activeDragNode)}
                <span className="text-body-md">{renderDragOverlayLabel(activeDragNode)}</span>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
      {!treeOnly && <PropertySection />}

      <PlcScanDialog open={masterScan.resultsOpen} onOpenChange={masterScan.setResultsOpen} />
      <PlcAddDialog open={plcAddOpen} onOpenChange={setPlcAddOpen} />
      <MotorAddDialog
        open={motorAddPlcId !== null}
        onOpenChange={(open) => {
          if (!open) setMotorAddPlcId(null);
        }}
        mode="add"
        plcId={motorAddPlcId ?? 0}
      />
      <MotorAddDialog
        open={motorInsert !== null}
        onOpenChange={(open) => {
          if (!open) setMotorInsert(null);
        }}
        mode="insert"
        plcId={motorInsert?.plcId ?? 0}
        anchorMotorId={motorInsert?.anchorMotorId}
        initialPosition={motorInsert?.position ?? "after"}
      />
      <DeleteImpactDialog
        impact={pendingDelete?.impact}
        open={pendingDelete !== null}
        onOpenChange={open => { if (!open) setPendingDelete(null); }}
        blockedReason={pendingDelete && deletionLock(pendingDelete.target)}
        onConfirm={handleConfirmDelete}
      />
      <DeleteImpactDialog
        objectImpact={objectDeletion.impact}
        open={objectDeletion.open}
        onOpenChange={handleObjectDeleteOpenChange}
        onConfirm={handleConfirmObjectDelete}
        blockedReason={objectDeleteLock}
        error={objectDeletion.lastError}
      />
    </div>
  );
};
