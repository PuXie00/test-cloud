import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { cn } from "@/app/components/ui/utils";
import type { Motor } from "@/app/pages/console/components/right-sidebar/config-wizard/config-wizard-types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { getCachedMotorModelConfig } from "@/app/pages/console/hooks/motor-config";
import { formatPlcDisplayName } from "@/app/pages/console/hooks/plc-display-name";
import { idsInRange, resolveSelectionMode } from "@/app/pages/console/hooks/selection-range";
import { useControlledObjects } from "@/app/pages/console/hooks/use-controlled-objects";
import { useProjectStore } from "@/app/pages/console/hooks/use-project-store";
import { useUncoupledObjectIds } from "@/app/pages/console/hooks/uncoupled-objects";
import { extendedMotorValue, useExtendedMotorAttrs } from "../monitor-grid/extended-motor-attrs";
import { formatExtendedValue } from "../monitor-grid/monitor-format";
import { motorRuntimeStatusFromLive } from "../monitor-grid/monitor-status";
import { MOTOR_FILTER_OPTIONS, motorPassesFilter, type MotorFilter } from "../monitor-grid/motor-list-filter";
import { buildMotorMonitorRows, motorRowMatches, type MotorMonitorRow } from "../monitor-grid/motor-monitor-rows";
import {
  ALARM_ROW_CLASS,
  MOTOR_READOUT_LABEL,
  MotorName,
  MotorStatusCell,
  MotorText,
  formatMotorPosition,
  formatMotorReadout,
  isMotorReadoutHigh,
  motorReadoutUnit,
  type MotorReadoutKey,
} from "../monitor-grid/motor-readouts";
import { MotorRowMark } from "../object-color-marks";
import type { ProjectSelection } from "../right-sidebar/project-data";
import { BuildDebugBar } from "./build-debug-bar";
import { useBuildDebug } from "./build-debug-context";
import { debugPositionDisplayUnit } from "./build-debug-display";
import type { BuildDebugInspection } from "./use-build-inspection";

const toolbarBtn =
  "shrink-0 rounded-md px-2 py-1.5 text-body-sm text-primary hover:bg-accent disabled:pointer-events-none disabled:opacity-40";

const toolbarField =
  "rounded-sm border border-border/60 bg-input-background px-2 py-1.5 text-body-sm text-foreground outline-none focus:ring-1 focus:ring-ring";

/**
 * 勾选 | 电机 | 负载率 | 温度 | 状态 | 速度 | 位置 | 力矩 | 型号特有读数…，和监控的电机表同名同序；
 * 三屏地方宽，后面再加工作行程和型号名。表头和每一行都用这套列宽，跨组也对齐。
 */
const gridColumns = (extraCount: number, workspace: boolean): CSSProperties => ({
  gridTemplateColumns: (workspace
    ? ["1.25rem", "minmax(7rem,1fr)", "4.5rem", "3.5rem", "7rem", "5.5rem", "5.5rem", "4rem",
        ...Array<string>(extraCount).fill("4.5rem"), "6rem", "minmax(11rem,1.5fr)"]
    : ["1.25rem", "minmax(4.5rem,1fr)", "3.5rem", "2.5rem", "6rem", "4rem", "4rem", "2.75rem",
        ...Array<string>(extraCount).fill("2.75rem")]
  ).join(" "),
});

/** 「状态」前后的读数列 */
const READOUTS_BEFORE_STATUS = ["actualLoadRate", "actualTemperature"] as const;
const READOUTS_AFTER_STATUS = ["actualSpeed", "actualPosition", "actualTorque"] as const;

const workingStroke = (motor: Motor, rotary: boolean, unit: DisplayLengthUnit): string => {
  const value = motor.params.workingStroke ??
    getCachedMotorModelConfig(motor.productModel)?.configAttributes?.find(attr => attr.id === "workingStroke")?.DefaultValue;
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const text = formatMotorPosition(value, rotary, unit);
  return rotary ? text : `${text} ${debugPositionDisplayUnit(unit)}`;
};

/** 读屏念的完整名称：「吊3 #107 型号名」 */
const motorFullName = (row: MotorMonitorRow): string =>
  [row.hoistLabel, `#${row.id}`, row.displayName].filter(Boolean).join(" ");

type MotorListGroup = {
  id: string;
  title: string;
  focus: NonNullable<ProjectSelection>;
  /** 受控物体 id；未绑定组为 null */
  objectId: number | null;
  /** 物体颜色；未绑定组为 null */
  color: string | null;
  rows: MotorMonitorRow[];
};

const NO_IMBALANCE: ReadonlySet<number> = new Set();

export const BuildDebugMotorList = ({ inspection }: { inspection?: BuildDebugInspection } = {}) => {
  const displayUnit = useSessionDisplayLengthUnit();
  const { motors, objects, plcs, getPlcUnassignedMotors } = useProjectStore();
  const { motorSnapshots } = useControlledObjects();
  const {
    arm,
    disarm,
    primaryMotorId,
    selectedMotorIds,
    coupledObjectIds,
    toggleMotor,
    selectMotors,
    clearSelection,
    imbalancedInObject,
    isMotorSelectable,
    isObjectDecoupled,
    setObjectDecoupled,
    setAllObjectsDecoupled,
  } = useBuildDebug();
  const uncoupledIds = useUncoupledObjectIds();

  // 进入调试 tab 即启用；离开 tab 自动关闭
  useEffect(() => {
    arm();
    return () => disarm();
  }, [arm, disarm]);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MotorFilter>("all");

  const rows = useMemo(
    () => buildMotorMonitorRows(motorSnapshots, objects, motors, uncoupledIds),
    [motorSnapshots, objects, motors, uncoupledIds],
  );

  const groups = useMemo((): MotorListGroup[] => {
    const q = query.trim();
    const rowsOf = (title: string, belongs: (row: MotorMonitorRow) => boolean): MotorMonitorRow[] => {
      const titleMatches = title.toLowerCase().includes(q.toLowerCase());
      return rows.filter((row) =>
        belongs(row) &&
        motorPassesFilter(row, filter, selectedMotorIds.has(row.id)) &&
        (titleMatches || motorRowMatches(row, q)));
    };

    // 主控未绑定分组置顶
    return [
      ...plcs.map((plc): MotorListGroup => {
        const title = `未绑定 · ${formatPlcDisplayName(plcs, plc)}`;
        const ids = new Set(getPlcUnassignedMotors(plc.id).map(({ id }) => id));
        return {
          id: `unbound-${plc.id}`,
          title,
          focus: { kind: "master", id: plc.id },
          objectId: null,
          color: null,
          rows: rowsOf(title, (row) => ids.has(row.id)),
        };
      }),
      ...objects.map((object): MotorListGroup => ({
        id: String(object.id),
        title: object.name,
        focus: { kind: "controlled-object", id: object.id },
        objectId: object.id,
        color: object.color,
        rows: rowsOf(object.name, (row) => row.objectId === object.id),
      })),
    ].filter((group) => group.rows.length > 0);
  }, [rows, objects, plcs, getPlcUnassignedMotors, query, filter, selectedMotorIds]);

  const extraAttrs = useExtendedMotorAttrs(rows);
  const grid = gridColumns(extraAttrs.length, !!inspection);
  const readoutHeader = (key: MotorReadoutKey) =>
    <span key={key}>{[MOTOR_READOUT_LABEL[key], motorReadoutUnit(key, displayUnit)].filter(Boolean).join(" ")}</span>;
  const selectableIds = useMemo(
    () => groups.flatMap((group) => group.rows.filter((row) => isMotorSelectable(row.id)).map((row) => row.id)),
    [groups, isMotorSelectable],
  );
  const primaryRow = rows.find((row) => row.id === primaryMotorId);

  const handleSelectMotor = (
    motorId: number,
    selectable: boolean,
    mode: "replace" | "toggle" | "range",
  ) => {
    // 三屏点行只切换属性，勾选和组合选择才改变下屏的命令目标。
    if (inspection && mode === "replace") {
      inspection.inspect({ kind: "motor", id: motorId });
      return;
    }
    if (!selectable) return;
    if (mode === "toggle") {
      toggleMotor(motorId, true);
      return;
    }
    if (mode === "range") {
      const anchor = primaryMotorId ?? [...selectedMotorIds].at(-1) ?? null;
      const next = idsInRange(selectableIds, anchor, motorId);
      selectMotors(next, motorId);
      return;
    }
    if (selectedMotorIds.has(motorId) && selectedMotorIds.size === 1) {
      clearSelection();
      return;
    }
    if (selectedMotorIds.has(motorId)) {
      toggleMotor(motorId, true);
      return;
    }
    selectMotors([motorId], motorId);
  };

  // 在 3D 里点牌子、点吊环选中后，把那一行滚出来；新选中的已经有看得见的就不动
  const listRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const markedIds = useMemo((): ReadonlySet<number> => {
    if (!inspection) return selectedMotorIds;
    return new Set(inspection.focus?.kind === "motor" ? [inspection.focus.id] : []);
  }, [inspection, selectedMotorIds]);
  const seenIds = useRef(markedIds);
  useEffect(() => {
    const added = [...markedIds].filter((id) => !seenIds.current.has(id));
    seenIds.current = markedIds;
    const list = listRef.current;
    if (added.length === 0 || !list) return;
    const addedRows = [...list.querySelectorAll<HTMLElement>("[data-motor-row]")]
      .filter((row) => added.includes(Number(row.dataset.motorRow)));
    const top = headerRef.current?.getBoundingClientRect().bottom ?? 0;
    const { bottom } = list.getBoundingClientRect();
    const visible = addedRows.some((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= top && rect.bottom <= bottom;
    });
    if (!visible) addedRows[0]?.scrollIntoView({ block: "nearest" });
  }, [markedIds]);

  const motorById = useMemo(() => new Map(motors.map((motor) => [motor.id, motor])), [motors]);

  const allSelectableSelected =
    selectableIds.length > 0 && selectableIds.every((id) => selectedMotorIds.has(id));

  const anyObjectCoupled = objects.some((object) => coupledObjectIds.has(object.id));

  const handleToggleSelectAll = () => {
    if (selectableIds.length === 0) return;
    if (allSelectableSelected) {
      clearSelection();
      return;
    }
    selectMotors(selectableIds, selectableIds[0] ?? null);
  };

  const handleToggleGroupSelect = (groupRows: MotorMonitorRow[]) => {
    const ids = groupRows.map((row) => row.id).filter(isMotorSelectable);
    if (ids.length === 0) return;
    const allSelected = ids.every((id) => selectedMotorIds.has(id));
    if (allSelected) {
      const next = [...selectedMotorIds].filter((id) => !ids.includes(id));
      if (next.length === 0) clearSelection();
      else selectMotors(next, next[0] ?? null);
      return;
    }
    selectMotors(ids, ids[0] ?? null);
  };

  return (
    <div data-guide="console-real-axis-debug-list" className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 items-center gap-2 bg-muted px-2 pt-1.5">
        <select
          value={filter}
          onChange={(event) => setFilter(event.target.value as MotorFilter)}
          aria-label="状态筛选"
          className={cn("shrink-0", toolbarField)}
        >
          {MOTOR_FILTER_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索电机 / 物体 / 主控"
          aria-label="搜索电机"
          className={cn("min-w-0 flex-1", toolbarField)}
        />
        <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
          已选 {selectedMotorIds.size} 台
        </span>
        {inspection && primaryRow && (
          <span className="max-w-[30%] truncate text-body-sm text-primary" title={primaryRow.displayName}>
            主选 {[primaryRow.objectName, primaryRow.hoistLabel, `#${primaryRow.id}`].filter(Boolean).join(" ")}
          </span>
        )}
        <button
          type="button"
          className={toolbarBtn}
          disabled={selectableIds.length === 0}
          aria-pressed={allSelectableSelected}
          onClick={handleToggleSelectAll}
        >
          {allSelectableSelected ? "取消全选" : "全选"}
        </button>
        <button
          type="button"
          className={toolbarBtn}
          disabled={!anyObjectCoupled}
          onClick={() => setAllObjectsDecoupled(true)}
        >
          解耦
        </button>
      </div>

      {/* 表头和所有分组共用一列和一个滚动区，横向滚动也保持对齐。 */}
      <div ref={listRef} className="custom-scrollbar grid min-h-0 flex-1 auto-rows-max content-start gap-1 overflow-auto bg-muted px-2 pb-2">
        <div
          ref={headerRef}
          className="sticky top-0 z-10 grid items-center gap-x-1.5 whitespace-nowrap border-l-2 border-transparent bg-muted px-3 py-2 text-body-sm text-muted-foreground"
          style={grid}
        >
          <span /><span>电机</span>
          {READOUTS_BEFORE_STATUS.map(readoutHeader)}
          <span>状态</span>
          {READOUTS_AFTER_STATUS.map(readoutHeader)}
          {extraAttrs.map((attr) => <span key={attr.id} className="truncate" title={attr.label}>{attr.label}</span>)}
          {inspection && <><span>工作行程</span><span>名称</span></>}
        </div>
        {groups.length === 0 && (
          <p className="px-3 py-6 text-center text-body-sm text-muted-foreground">无匹配电机</p>
        )}

        {groups.map(({ id, title, focus, objectId, color, rows: groupRows }) => {
          const decoupled = objectId ? isObjectDecoupled(objectId) : true;
          const groupSelectable = groupRows.some((row) => isMotorSelectable(row.id));
          const imbalancedIds = objectId === null ? NO_IMBALANCE : imbalancedInObject(objectId);

          return (
            <section key={id} className="overflow-hidden rounded-md bg-background">
              <div className="flex h-9 items-center justify-between gap-2 bg-card px-3">
                <div className="flex min-w-0 items-center gap-2">
                  {inspection ? (
                    <button type="button" className="truncate text-body-sm font-medium text-foreground hover:text-primary"
                      aria-label={`查看${title}属性`} onClick={() => inspection.inspect(focus)}>{title}</button>
                  ) : <span className="truncate text-body-sm font-medium text-foreground">{title}</span>}
                  <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
                    {groupRows.length}
                  </span>
                  {objectId && !decoupled && (
                    <span className="shrink-0 rounded-full bg-secondary/20 px-1.5 py-0.5 text-[11px] text-secondary">
                      耦合
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {objectId && !decoupled && (
                    <button
                      type="button"
                      className="text-body-sm text-primary hover:underline"
                      onClick={() => setObjectDecoupled(objectId, true)}
                    >
                      解耦
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-body-sm text-primary hover:underline disabled:pointer-events-none disabled:opacity-40"
                    disabled={!groupSelectable}
                    onClick={() => handleToggleGroupSelect(groupRows)}
                  >
                    全选
                  </button>
                </div>
              </div>

              <ul className="space-y-px p-1">
                {groupRows.map((row, index) => {
                  const selected = selectedMotorIds.has(row.id);
                  const primary = primaryMotorId === row.id;
                  const inspected = inspection?.focus?.kind === "motor" && inspection.focus.id === row.id;
                  const selectable = isMotorSelectable(row.id);
                  const alarmed = motorRuntimeStatusFromLive(row) === "error";
                  const name = motorFullName(row);
                  const readout = (key: MotorReadoutKey) => (
                    <MotorText
                      key={key}
                      alarmed={alarmed}
                      strong={key === "actualSpeed" || key === "actualPosition"}
                      warn={isMotorReadoutHigh(row, key) || (key === "actualTorque" && row.live && imbalancedIds.has(row.id))}
                    >
                      {formatMotorReadout(row, key, displayUnit)}
                    </MotorText>
                  );
                  return (
                    <li key={row.id} data-motor-row={row.id} className="relative scroll-mt-9 scroll-mb-2">
                      {/* 画在列表左边的留白里，各列仍和表头对齐 */}
                      {color && (
                        <MotorRowMark
                          color={color}
                          uncoupled={row.uncoupled}
                          first={index === 0}
                          last={index === groupRows.length - 1}
                          className="-left-1 w-[3px]"
                        />
                      )}
                      <div
                        role="button"
                        tabIndex={inspection || selectable ? 0 : -1}
                        aria-pressed={inspection ? inspected : selected}
                        aria-disabled={!inspection && !selectable}
                        aria-label={`${name}${!row.live ? " 未连接" : !selectable ? " 耦合中不可选" : ""}`}
                        onClick={(event) => handleSelectMotor(row.id, selectable, resolveSelectionMode(event))}
                        onKeyDown={(event) => {
                          if (inspection && event.target !== event.currentTarget) return;
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            handleSelectMotor(row.id, selectable, resolveSelectionMode(event));
                          }
                        }}
                        className={cn(
                          "grid items-center gap-x-1.5",
                          "min-h-7 rounded-sm border-l-2 px-2 outline-none focus-visible:ring-1 focus-visible:ring-ring",
                          inspection || selectable ? "cursor-pointer" : "cursor-not-allowed",
                          // 不能单独动的压暗；报警的不压，哪台报警一眼看得到
                          !selectable && !alarmed && (inspection ? "opacity-60" : "opacity-50"),
                          primary
                            ? "border-l-primary bg-primary/25"
                            : selected
                              ? "border-l-primary bg-primary/15"
                              : "border-l-transparent bg-background",
                          inspection && "min-h-10",
                          inspection && !selected && "hover:bg-accent/60",
                          // 三屏里「正在看属性」和「勾选为目标」是两回事：前者左边线浅色，后者整行青底
                          inspected && "border-l-foreground",
                          inspected && !selected && "bg-accent",
                          alarmed && [ALARM_ROW_CLASS, inspection && "hover:bg-danger/60"],
                        )}
                        style={grid}
                      >
                        {/* 复选框始终追加或移出调试目标。 */}
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={!selectable}
                          tabIndex={inspection ? 0 : -1}
                          aria-label={`${selected ? "移出" : "追加"}选中 ${name}`}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => handleSelectMotor(row.id, selectable, "toggle")}
                          className={cn("accent-primary", inspection && "size-5", selectable && "cursor-pointer")}
                        />
                        <MotorName motor={row} alarmed={alarmed} />
                        {READOUTS_BEFORE_STATUS.map(readout)}
                        <MotorStatusCell motor={row} />
                        {READOUTS_AFTER_STATUS.map(readout)}
                        {extraAttrs.map((attr) => (
                          <MotorText key={attr.id} alarmed={alarmed} className="truncate">
                            {formatExtendedValue(attr, extendedMotorValue(row, attr), displayUnit)}
                          </MotorText>
                        ))}
                        {inspection && (
                          <>
                            <MotorText alarmed={alarmed}>{workingStroke(motorById.get(row.id)!, row.rotary, displayUnit)}</MotorText>
                            <MotorText alarmed={alarmed} className="truncate">{row.displayName}</MotorText>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      {!inspection && <BuildDebugBar className="rounded-none bg-card" />}
    </div>
  );
};
