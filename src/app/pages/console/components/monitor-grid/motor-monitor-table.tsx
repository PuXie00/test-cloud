import { useEffect, useMemo, useState } from "react";
import type { DisplayAttribute } from "@shared/config";
import { cn } from "@/app/components/ui/utils";
import { MotorStatusBadge } from "../build-debug/motor-status-badge";
import { MotorRowMark } from "../object-color-marks";
import { resolveSelectionMode, type SelectionMode } from "../../hooks/selection-range";
import { motorRuntimeStatusFromLive, type MotorRuntimeStatus } from "./monitor-status";
import {
  getExtendedStateAttrs,
  preloadMotorModelConfigs,
} from "../../hooks/motor-config";
import { FIXED_AXIS_FIELD_IDS } from "./monitor-data";
import { formatExtendedValue, formatMonitorNullableNumber, formatMotorLoadRate } from "./monitor-format";
import { SortableMonitorHeader, sortMonitorRows, type MonitorSort } from "./monitor-table-sort";
import type { MotorMonitorRow } from "./motor-monitor-rows";

type MotorColumn = {
  key: string;
  label: string;
  value: (motor: MotorMonitorRow) => number | string | null | undefined;
};

const statusPriority: Record<MotorRuntimeStatus, number> = { error: 0, moving: 1, idle: 2, powerOff: 3 };

const numericColumn = (
  key: "id" | "actualPosition" | "actualSpeed" | "actualLoadRate" | "actualTemperature" | "actualTorque" | "driveAlarmCode",
  label: string,
): MotorColumn => ({ key, label, value: motor => motor[key] });

// 前三列回答「哪个物体的哪台电机，负载多少」
const leadingColumns: MotorColumn[] = [
  { key: "object", label: "物体", value: motor => motor.objectName },
  numericColumn("id", "电机"),
  numericColumn("actualLoadRate", "负载率"),
  numericColumn("actualTemperature", "温度"),
  { key: "status", label: "状态", value: motor => statusPriority[motorRuntimeStatusFromLive(motor)] },
  numericColumn("actualSpeed", "速度"),
  numericColumn("actualPosition", "位置"),
  numericColumn("actualTorque", "扭矩"),
];
const trailingColumns: MotorColumn[] = [
  numericColumn("driveAlarmCode", "报警码"),
  { key: "name", label: "名称", value: motor => motor.displayName },
];

const extendedColumn = (attr: DisplayAttribute): MotorColumn => ({
  key: `extra:${attr.id}`,
  label: attr.label,
  value: motor => {
    const raw = attr.id === "actualWeight" ? motor.actualWeight ?? motor.extras[attr.id] : motor.extras[attr.id];
    return raw != null && attr.dataType === "enum" ? formatExtendedValue(attr, raw) : raw;
  },
});

type MotorMonitorTableProps = {
  motors: MotorMonitorRow[];
  sort: MonitorSort;
  onSort: (key: string) => void;
  selectedIds: readonly number[];
  onSelect: (id: number, mode: SelectionMode, visibleIds: readonly number[]) => void;
};

export const MotorMonitorTable = ({ motors, sort, onSort, selectedIds, onSelect }: MotorMonitorTableProps) => {
  const [catalogReady, setCatalogReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void preloadMotorModelConfigs().then(() => {
      if (!cancelled) setCatalogReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const columns = useMemo(() => {
    const models = new Set(motors.map(motor => motor.productModel));
    const attrs = catalogReady ? getExtendedStateAttrs([...models]) : [];
    const extraColumns = attrs.filter(attr => !FIXED_AXIS_FIELD_IDS.has(attr.id)).map(extendedColumn);
    return [...leadingColumns, ...extraColumns, ...trailingColumns];
  }, [catalogReady, motors]);

  const rows = useMemo(() => {
    const column = columns.find(item => item.key === sort?.key);
    return column ? sortMonitorRows(motors, sort, column.value) : motors;
  }, [columns, motors, sort]);
  const visibleIds = useMemo(() => rows.map(motor => motor.id), [rows]);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);

  return (
    <table className="w-full min-w-[720px] border-collapse text-body-sm">
      <thead>
        <tr>
          {columns.map(column => (
            <SortableMonitorHeader
              key={column.key}
              columnKey={column.key}
              label={column.label}
              sort={sort}
              onSort={onSort}
              hint={column.key === "status" ? "升序优先显示错误" : undefined}
            />
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((motor, index) => (
          <tr
            key={motor.id}
            tabIndex={0}
            aria-selected={selected.has(motor.id)}
            onClick={event => onSelect(motor.id, resolveSelectionMode(event), visibleIds)}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
              event.preventDefault();
              onSelect(motor.id, resolveSelectionMode(event), visibleIds);
            }}
            className={cn(
              "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              index % 2 === 0 ? "bg-input-background" : "bg-accent/40",
              selected.has(motor.id) && "border-l-2 border-primary bg-accent",
            )}
          >
            {columns.map(column => {
              if (column.key === "object") {
                return (
                  <td key={column.key} className="relative px-3 py-2 text-foreground">
                    {motor.objectColor && (
                      <MotorRowMark
                        color={motor.objectColor}
                        uncoupled={motor.uncoupled}
                        first={rows[index - 1]?.objectId !== motor.objectId}
                        last={rows[index + 1]?.objectId !== motor.objectId}
                      />
                    )}
                    <div className="flex items-center gap-2 pl-1">
                      <input
                        type="checkbox"
                        className="cursor-pointer accent-primary"
                        checked={selected.has(motor.id)}
                        aria-label={`选择电机 ${motor.id} ${motor.displayName}`}
                        onClick={event => event.stopPropagation()}
                        onChange={event => {
                          const range = "shiftKey" in event.nativeEvent && event.nativeEvent.shiftKey === true;
                          onSelect(motor.id, range ? "range" : "toggle", visibleIds);
                        }}
                      />
                      <span className="max-w-32 truncate" title={motor.objectName ?? undefined}>{motor.objectName ?? "—"}</span>
                    </div>
                  </td>
                );
              }
              if (column.key === "id") {
                return (
                  <td key={column.key} className="whitespace-nowrap px-3 py-2 text-foreground">
                    {motor.hoistLabel && `${motor.hoistLabel} `}
                    <span className="font-mono text-mono-sm tabular-nums text-muted-foreground">#{motor.id}</span>
                  </td>
                );
              }
              if (column.key === "status") {
                return (
                  <td key={column.key} className="px-3 py-2">
                    <MotorStatusBadge kind={{ type: "runtime", status: motorRuntimeStatusFromLive(motor) }} />
                  </td>
                );
              }
              const value = column.value(motor);
              return (
                <td
                  key={column.key}
                  className={cn(
                    "px-3 py-2 font-mono text-mono-sm tabular-nums text-muted-foreground",
                    column.key === "actualLoadRate" && (motor.loadHigh ? "text-warning" : "text-foreground"),
                    column.key === "name" && "whitespace-nowrap",
                    column.key === "driveAlarmCode" && !!value && "text-destructive",
                  )}
                >
                  {column.key === "actualLoadRate"
                    ? <span className="inline-block min-w-[6ch] text-right">{formatMotorLoadRate(motor.actualLoadRate)}</span>
                    : typeof value === "string" ? value : formatMonitorNullableNumber(value ?? null)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
};
