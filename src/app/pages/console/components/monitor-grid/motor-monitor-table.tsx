import { useMemo, type ReactNode } from "react";
import type { DisplayAttribute } from "@shared/config";
import { cn } from "@/app/components/ui/utils";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { MotorRowMark } from "../object-color-marks";
import { resolveSelectionMode, type SelectionMode } from "../../hooks/selection-range";
import { extendedMotorValue, useExtendedMotorAttrs } from "./extended-motor-attrs";
import { formatExtendedValue } from "./monitor-format";
import { motorRuntimeStatusFromLive, type MotorRuntimeStatus } from "./monitor-status";
import { SortableMonitorHeader, sortMonitorRows, type MonitorSort } from "./monitor-table-sort";
import type { MotorMonitorRow } from "./motor-monitor-rows";
import {
  ALARM_ROW_CLASS,
  MOTOR_READOUT_LABEL,
  MotorName,
  MotorStatusCell,
  MotorText,
  formatMotorReadout,
  isMotorReadoutHigh,
  motorReadoutUnit,
  type MotorReadoutKey,
} from "./motor-readouts";

type MotorColumn = {
  key: string;
  label: string;
  unit?: string;
  hint?: string;
  /** 排序用的值 */
  value: (motor: MotorMonitorRow) => number | string | null | undefined;
  /** 单元格内容；「物体」列带勾选框，在行里画 */
  cell?: (motor: MotorMonitorRow, alarmed: boolean) => ReactNode;
};

const statusPriority: Record<MotorRuntimeStatus, number> = { error: 0, moving: 1, idle: 2, powerOff: 3 };

const readoutColumn = (key: MotorReadoutKey, display: DisplayLengthUnit): MotorColumn => ({
  key,
  label: MOTOR_READOUT_LABEL[key],
  unit: motorReadoutUnit(key, display),
  value: motor => motor[key],
  cell: (motor, alarmed) => (
    <MotorText
      alarmed={alarmed}
      strong={key === "actualLoadRate"}
      warn={isMotorReadoutHigh(motor, key)}
      className={key === "actualLoadRate" ? "inline-block min-w-[6ch] text-right" : undefined}
    >
      {formatMotorReadout(motor, key, display)}
    </MotorText>
  ),
});

const extendedColumn = (attr: DisplayAttribute, display: DisplayLengthUnit): MotorColumn => ({
  key: `extra:${attr.id}`,
  label: attr.label,
  value: motor => {
    const raw = extendedMotorValue(motor, attr);
    return raw !== undefined && attr.dataType === "enum" ? formatExtendedValue(attr, raw, display) : raw;
  },
  cell: (motor, alarmed) => (
    <MotorText alarmed={alarmed}>{formatExtendedValue(attr, extendedMotorValue(motor, attr), display)}</MotorText>
  ),
});

// 前三列回答「哪个物体的哪台电机，负载多少」；从「电机」起和调试页的列表同名同序
const motorColumns = (attrs: readonly DisplayAttribute[], display: DisplayLengthUnit): MotorColumn[] => [
  { key: "object", label: "物体", value: motor => motor.objectName },
  {
    key: "id", label: "电机", value: motor => motor.id,
    cell: (motor, alarmed) => <MotorName motor={motor} alarmed={alarmed} />,
  },
  readoutColumn("actualLoadRate", display),
  readoutColumn("actualTemperature", display),
  {
    key: "status", label: "状态", hint: "升序优先显示报警",
    value: motor => statusPriority[motorRuntimeStatusFromLive(motor)],
    cell: motor => <MotorStatusCell motor={motor} />,
  },
  readoutColumn("actualSpeed", display),
  readoutColumn("actualPosition", display),
  readoutColumn("actualTorque", display),
  ...attrs.map(attr => extendedColumn(attr, display)),
  {
    key: "name", label: "名称", value: motor => motor.displayName,
    cell: (motor, alarmed) => <MotorText alarmed={alarmed}>{motor.displayName}</MotorText>,
  },
];

type MotorMonitorTableProps = {
  motors: MotorMonitorRow[];
  sort: MonitorSort;
  onSort: (key: string) => void;
  selectedIds: readonly number[];
  onSelect: (id: number, mode: SelectionMode, visibleIds: readonly number[]) => void;
};

export const MotorMonitorTable = ({ motors, sort, onSort, selectedIds, onSelect }: MotorMonitorTableProps) => {
  const displayUnit = useSessionDisplayLengthUnit();
  const attrs = useExtendedMotorAttrs(motors);
  const columns = useMemo(() => motorColumns(attrs, displayUnit), [attrs, displayUnit]);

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
              unit={column.unit}
              sort={sort}
              onSort={onSort}
              hint={column.hint}
            />
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((motor, index) => {
          const alarmed = motorRuntimeStatusFromLive(motor) === "error";
          return (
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
                selected.has(motor.id) && "border-l-2 border-primary bg-primary/15",
                alarmed && ALARM_ROW_CLASS,
              )}
            >
              {columns.map(column => (
                <td key={column.key} className={cn("whitespace-nowrap px-3 py-2", column.key === "object" && "relative")}>
                  {column.cell ? column.cell(motor, alarmed) : (
                    <>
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
                        <span
                          className={cn("max-w-32 truncate", alarmed ? "text-danger-foreground" : "text-foreground")}
                          title={motor.objectName ?? undefined}
                        >
                          {motor.objectName ?? "—"}
                        </span>
                      </div>
                    </>
                  )}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};
