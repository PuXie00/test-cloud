import type { ReactNode } from "react";
import { LayoutGrid, Search, Table2 } from "lucide-react";
import { cn } from "@/app/components/ui/utils";
import { AXIS_STATUS } from "./monitor-status";
import { WARNING_BADGE_STYLE } from "./runtime-status-styles";
import type { ControlledObjectStatus } from "./monitor-data";

type EntityTab = "object" | "motor";
type ObjectLayout = "card" | "table";

type MonitorGridToolbarProps = {
  entity: EntityTab;
  onEntityChange: (value: EntityTab) => void;
  objectLayout: ObjectLayout;
  onObjectLayoutChange: (value: ObjectLayout) => void;
  search: string;
  onSearchChange: (value: string) => void;
  statusFilter: string;
  onStatusFilterChange: (value: string) => void;
  showFilters?: boolean;
  /** 从卡片进来只看某个物体的电机时，它的名称；筛选里多出这一项并选中 */
  motorsOfName?: string;
  /** 负载偏高的电机台数，只在电机视图的页签上显示 */
  loadHighCount: number;
};

/** 状态筛选里的「仅选中」：跟着 3D、列表里的选择走，和状态二选一 */
export const SELECTED_ONLY = "selected";

/** 电机筛选里的「负载偏高」：只看负载率标黄的 */
export const LOAD_HIGH_ONLY = "loadHigh";

/** 物体筛选里的「未耦合」：电机还分着、不能整体动的 */
export const UNCOUPLED_ONLY = "uncoupled";

/** 电机筛选里的某个物体：只看它的电机 */
const MOTORS_OF_OBJECT = "object";

/** 物体监控的筛选：状态，或只看选中的、未耦合的 */
export type ObjectFilter = ControlledObjectStatus | "all" | typeof SELECTED_ONLY | typeof UNCOUPLED_ONLY;

const OBJECT_STATUS_OPTIONS: { value: ObjectFilter; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: SELECTED_ONLY, label: "仅选中" },
  { value: UNCOUPLED_ONLY, label: "未耦合" },
  { value: "running", label: "运行中" },
  { value: "ready", label: "静止" },
  { value: "warning", label: "警告" },
  { value: "alarm", label: "报警" },
  { value: "disabled", label: "未使能" },
  { value: "offline", label: "离线" },
];

const MOTOR_STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: SELECTED_ONLY, label: "仅选中" },
  { value: LOAD_HIGH_ONLY, label: "负载偏高" },
  ...Object.entries(AXIS_STATUS).map(([code, entry]) => ({
    value: code,
    label: entry.label,
  })),
];

/** 给了图标就只显示图标，文字用作名称和悬停提示；badge 跟在文字后面 */
type SegmentOption<T extends string> = { value: T; label: string; icon?: ReactNode; badge?: ReactNode };

const FILTER_SELECT_CLASS =
  "h-7 max-w-40 rounded-sm border border-border bg-input-background px-2 text-body-sm text-foreground";

const OBJECT_LAYOUT_OPTIONS: SegmentOption<ObjectLayout>[] = [
  { value: "card", label: "卡片", icon: <LayoutGrid className="size-4" aria-hidden /> },
  { value: "table", label: "表格", icon: <Table2 className="size-4" aria-hidden /> },
];

const SEGMENT_BUTTON_CLASS =
  "h-7 px-2 text-body-sm border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const SegmentedControl = <T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
}) => (
  <div
    className="flex h-7 shrink-0 items-center rounded-sm bg-input-background"
    role="group"
    aria-label={ariaLabel}
  >
    {options.map((option) => {
      const active = value === option.value;
      return (
        <button
          key={option.value}
          type="button"
          aria-pressed={active}
          aria-label={option.icon ? option.label : undefined}
          title={option.icon ? option.label : undefined}
          onClick={() => onChange(option.value)}
          className={cn(
            SEGMENT_BUTTON_CLASS,
            active ? "border-primary text-primary" : "border-transparent text-muted-foreground",
          )}
        >
          {option.icon ?? option.label}
          {option.badge}
        </button>
      );
    })}
  </div>
);

/** 没有偏高的电机时只留空位，台数变化时右边的筛选和搜索不会跟着移动 */
const LoadHighBadge = ({ count }: { count: number }) => (
  <span
    title={count ? `${count} 台负载偏高` : undefined}
    className={cn(
      "ml-1 inline-block min-w-5 rounded-full px-1 text-center font-mono text-mono-sm tabular-nums",
      count > 0 && WARNING_BADGE_STYLE,
    )}
  >
    {count > 0 && <>{count}<span className="sr-only"> 台负载偏高</span></>}
  </span>
);

export const MonitorGridToolbar = ({
  entity,
  onEntityChange,
  objectLayout,
  onObjectLayoutChange,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  showFilters = true,
  motorsOfName,
  loadHighCount,
}: MonitorGridToolbarProps) => {
  const statusOptions = entity === "object" ? OBJECT_STATUS_OPTIONS : MOTOR_STATUS_OPTIONS;
  const searchPlaceholder = entity === "object" ? "搜索受控物体..." : "搜索物体、电机...";

  return (
    <div className="flex min-h-9 shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-3">
      <SegmentedControl
        value={entity}
        options={[
          { value: "object", label: "物体" },
          { value: "motor", label: "电机", badge: entity === "motor" && <LoadHighBadge count={loadHighCount} /> },
        ]}
        onChange={onEntityChange}
        ariaLabel="监控实体"
      />
      {entity === "object" && (
        <SegmentedControl
          value={objectLayout}
          options={OBJECT_LAYOUT_OPTIONS}
          onChange={onObjectLayoutChange}
          ariaLabel="物体布局"
        />
      )}
      {showFilters ? (
        <>
          <select
            value={motorsOfName === undefined ? statusFilter : MOTORS_OF_OBJECT}
            onChange={(event) => onStatusFilterChange(event.target.value)}
            className={FILTER_SELECT_CLASS}
            aria-label="状态筛选"
          >
            {motorsOfName !== undefined && <option value={MOTORS_OF_OBJECT}>{motorsOfName}</option>}
            {statusOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-sm border border-border bg-input-background px-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={searchPlaceholder}
              className="h-full min-w-0 flex-1 bg-transparent text-body-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
          </div>
        </>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
    </div>
  );
};

export type { EntityTab, MonitorGridToolbarProps, ObjectLayout };
