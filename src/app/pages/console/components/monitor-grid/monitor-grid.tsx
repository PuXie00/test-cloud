import { useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useProjectDocument } from "@/app/project/use-project-document";
import { cn } from "@/app/components/ui/utils";
import { useControlledObjects } from "../../hooks/use-controlled-objects";
import { useProjectStore } from "../../hooks/use-project-store";
import { idsInRange, resolveSelectionMode, toggleSelectionId, type SelectionMode } from "../../hooks/selection-range";
import { useControlLayout } from "../../hooks/use-control-layout";
import { useDetailAxes } from "../right-tab-panel/detail-tab/use-detail-axes";
import { useSelection } from "../../hooks/use-selection";
import { MonitorEmptyGuide } from "./monitor-empty-guide";
import { LOAD_HIGH_ONLY, MonitorGridToolbar, SELECTED_ONLY, type ObjectFilter } from "./monitor-grid-toolbar";
import { buildMotorMonitorRows, motorRowMatches } from "./motor-monitor-rows";
import { MotorMonitorTable } from "./motor-monitor-table";
import { ObjectMonitorCard } from "./object-monitor-card";
import { ObjectMonitorTable, sortMonitorObjects } from "./object-monitor-table";
import { useMonitorSort } from "./monitor-table-sort";
import { isMonitoredControlType, isMonitorEmpty, isMonitorMotorsEmpty } from "./monitor-utils";

type MonitorGridProps = { className?: string };

export const MonitorGrid = ({ className }: MonitorGridProps) => {
  const { snapshots, motorSnapshots } = useControlledObjects();
  const { objects, motors } = useProjectStore();
  const document = useProjectDocument();
  const { multiSelectedIds, multiSelectedMotorIds, select, replaceSelection, replaceMotorSelection } = useSelection();
  const { rightPanelVisible, toggleRightPanel, setActiveRightTab } = useControlLayout();
  const detailAxes = useDetailAxes();
  const selectedMotorIds = useMemo(() => detailAxes.map(axis => axis.id), [detailAxes]);
  const [entity, setEntity] = useState<"object" | "motor">("object");
  const [objectLayout, setObjectLayout] = useState<"card" | "table">("card");
  const [search, setSearch] = useState("");
  const [objectStatusFilter, setObjectStatusFilter] = useState<ObjectFilter>("all");
  const [motorStatusFilter, setMotorStatusFilter] = useState<string>("all");
  const [objectSort, onObjectSort] = useMonitorSort();
  const [motorSort, onMotorSort] = useMonitorSort();

  // 占位物体不进监控
  const monitoredIds = useMemo(
    () =>
      new Set(
        objects.filter((object) => isMonitoredControlType(object.controlType)).map((object) => object.id),
      ),
    [objects],
  );
  const monitorEmpty = isMonitorEmpty(document, monitoredIds.size);
  const motorsEmpty = isMonitorMotorsEmpty(motors.length);
  const isCurrentEmpty = entity === "object" ? monitorEmpty : motorsEmpty;

  const filteredObjects = useMemo(
    () =>
      snapshots.filter((snapshot) => {
        if (!monitoredIds.has(snapshot.descriptor.id)) return false;
        if (objectStatusFilter === SELECTED_ONLY) {
          if (!multiSelectedIds.includes(snapshot.descriptor.id)) return false;
        } else if (objectStatusFilter !== "all" && snapshot.descriptor.status !== objectStatusFilter) {
          return false;
        }
        if (search && !snapshot.descriptor.name.toLowerCase().includes(search.toLowerCase())) {
          return false;
        }
        return true;
      }),
    [snapshots, monitoredIds, search, objectStatusFilter, multiSelectedIds],
  );

  const motorRows = useMemo(
    () => buildMotorMonitorRows(motorSnapshots, objects, motors),
    [motorSnapshots, objects, motors],
  );
  const loadHighCount = useMemo(() => motorRows.filter((motor) => motor.loadHigh).length, [motorRows]);

  const filteredMotors = useMemo(
    () =>
      motorRows.filter((motor) => {
        if (!motorRowMatches(motor, search)) return false;
        if (motorStatusFilter === "all") return true;
        if (motorStatusFilter === SELECTED_ONLY) return selectedMotorIds.includes(motor.id);
        if (motorStatusFilter === LOAD_HIGH_ONLY) return motor.loadHigh;
        return String(motor.axisStatus) === motorStatusFilter;
      }),
    [motorRows, search, motorStatusFilter, selectedMotorIds],
  );

  const visibleObjects = useMemo(() =>
    entity === "object" && objectLayout === "table" ? sortMonitorObjects(filteredObjects, objectSort) : filteredObjects,
  [entity, objectLayout, filteredObjects, objectSort]);
  const orderedIds = useMemo(
    () => visibleObjects.map((snapshot) => snapshot.descriptor.id),
    [visibleObjects],
  );

  const handleObjectSelect = (id: number, event: MouseEvent | KeyboardEvent) => {
    const mode = resolveSelectionMode(event);
    if (mode === "toggle") {
      replaceSelection(toggleSelectionId(multiSelectedIds, id));
      return;
    }
    if (mode === "range") {
      const anchor = multiSelectedIds[multiSelectedIds.length - 1];
      replaceSelection(idsInRange(orderedIds, anchor, id));
      return;
    }
    select(id);
  };

  const filteredCount = entity === "object" ? filteredObjects.length : filteredMotors.length;
  const nothingSelected = entity === "object"
    ? objectStatusFilter === SELECTED_ONLY && multiSelectedIds.length === 0
    : motorStatusFilter === SELECTED_ONLY && selectedMotorIds.length === 0;

  const handleMotorSelect = (id: number, mode: SelectionMode, visibleIds: readonly number[]) => {
    if (mode === "range") {
      const anchor = multiSelectedMotorIds.at(-1) ?? selectedMotorIds.at(-1);
      replaceMotorSelection(idsInRange(visibleIds, anchor, id));
    } else if (mode === "toggle") {
      replaceMotorSelection(toggleSelectionId(selectedMotorIds, id));
    } else {
      replaceMotorSelection([id]);
    }
    setActiveRightTab("detail");
    if (!rightPanelVisible) toggleRightPanel();
  };

  return (
    <section className={cn("flex min-h-0 flex-col rounded-lg bg-card", className)}>
      <MonitorGridToolbar
        entity={entity}
        onEntityChange={setEntity}
        objectLayout={objectLayout}
        onObjectLayoutChange={setObjectLayout}
        search={search}
        onSearchChange={setSearch}
        statusFilter={entity === "object" ? objectStatusFilter : motorStatusFilter}
        onStatusFilterChange={(value) => {
          if (entity === "object") {
            setObjectStatusFilter(value as ObjectFilter);
          } else {
            setMotorStatusFilter(value);
          }
        }}
        showFilters={!isCurrentEmpty}
        loadHighCount={loadHighCount}
      />
      <div
        className={cn(
          "custom-scrollbar min-h-0 flex-1 p-3",
          isCurrentEmpty || filteredCount === 0
            ? "flex items-center justify-center"
            : "overflow-auto",
        )}
      >
        {isCurrentEmpty ? (
          <MonitorEmptyGuide kind={entity} />
        ) : filteredCount === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            {nothingSelected ? "没有选中" : "无符合条件"}的{entity === "object" ? "受控物体" : "电机"}
          </p>
        ) : entity === "motor" ? (
          <MotorMonitorTable motors={filteredMotors} sort={motorSort} onSort={onMotorSort}
            selectedIds={selectedMotorIds} onSelect={handleMotorSelect} />
        ) : objectLayout === "table" ? (
          <ObjectMonitorTable
            snapshots={visibleObjects}
            sort={objectSort}
            onSort={onObjectSort}
            selectedIds={multiSelectedIds}
            onSelect={handleObjectSelect}
          />
        ) : (
          <div className="flex flex-wrap content-start gap-3">
            {visibleObjects.map((snapshot) => (
              <ObjectMonitorCard
                key={snapshot.descriptor.id}
                snapshot={snapshot}
                isSelected={multiSelectedIds.includes(snapshot.descriptor.id)}
                onSelect={(event) => handleObjectSelect(snapshot.descriptor.id, event)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
