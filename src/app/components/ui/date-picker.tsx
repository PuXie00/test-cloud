import * as React from "react";
import { format, isValid, parse } from "date-fns";
import { zhCN } from "date-fns/locale";
import { CalendarDays } from "lucide-react";

import { Button } from "./button";
import { Calendar } from "./calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "./utils";

const DAY = "yyyy-MM-dd";
const toDay = (text = "") => {
  const day = parse(text.slice(0, 10), DAY, new Date());
  return isValid(day) ? day : undefined;
};
const pad = (n: number) => String(n).padStart(2, "0");
const TIME_PARTS = [["时", 24], ["分", 60], ["秒", 60]] as const;

type DatePickerProps = {
  /** 日历按钮和面板的名称，如「开始时间」 */
  label: string;
  /** 与里面输入框同一个值：date 为 yyyy-MM-dd，datetime-local 为 yyyy-MM-ddTHH:mm[:ss] */
  value: string;
  onValueChange: (value: string) => void;
  /** 给了就带时分秒，还没有值时先用它，如 "00:00:00" */
  defaultTime?: string;
  min?: string;
  max?: string;
  className?: string;
  /** type 为 date 或 datetime-local 的输入框，键入仍归它管 */
  children: React.ReactElement;
};

/** 页面内的日历面板。浏览器自带的日历是系统弹窗，打开时会闪白底，这里藏掉它的入口。 */
export function DatePicker({ label, value, onValueChange, defaultTime, min, max, className, children }: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const withTime = defaultTime !== undefined;
  const day = toDay(value);
  const time = ((value.split("T")[1] || defaultTime) ?? "").split(":");
  const today = new Date();
  const minDay = toDay(min);
  const maxDay = toDay(max);
  const outOfRange = [...(minDay ? [{ before: minDay }] : []), ...(maxDay ? [{ after: maxDay }] : [])];
  const todayText = format(today, DAY);

  const write = (nextDay: Date, nextTime = time) => {
    const text = format(nextDay, DAY);
    onValueChange(withTime ? `${text}T${TIME_PARTS.map((_, i) => nextTime[i] ?? "00").join(":")}` : text);
  };
  const pickDay = (next: Date) => {
    write(next);
    if (!withTime) setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <span
        className={cn(
          "relative inline-flex min-w-0 items-center [&>input]:pr-8 [&>input::-webkit-calendar-picker-indicator]:hidden",
          className,
        )}
        onKeyDownCapture={(event) => {
          // 这几个键在输入框里会打开浏览器自带的日历
          const opens = event.key === " " || event.key === "F4" || (event.altKey && event.key === "ArrowDown");
          if (!opens || (event.target as HTMLElement).tagName !== "INPUT") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {children}
        <PopoverTrigger
          type="button"
          aria-label={`选择${label}`}
          title={`选择${label}`}
          className="absolute inset-y-0 right-0 flex w-8 items-center justify-center rounded-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CalendarDays className="size-4" aria-hidden />
        </PopoverTrigger>
      </span>
      <PopoverContent aria-label={label} align="start" className="w-auto space-y-3 p-3">
        <Calendar
          mode="single"
          required
          initialFocus
          locale={zhCN}
          className="p-0"
          captionLayout="dropdown-buttons"
          fromYear={today.getFullYear() - 10}
          toYear={today.getFullYear() + 1}
          labels={{
            labelYearDropdown: () => "年",
            labelMonthDropdown: () => "月",
            labelPrevious: () => "上个月",
            labelNext: () => "下个月",
          }}
          formatters={{ formatYearCaption: (year) => `${year.getFullYear()}年` }}
          defaultMonth={day ?? minDay ?? maxDay}
          selected={day}
          disabled={outOfRange}
          onSelect={(next) => next && pickDay(next)}
        />
        {withTime && (
          <div className="flex items-center gap-1">
            {TIME_PARTS.map(([unit, count], part) => (
              <select
                key={unit}
                aria-label={unit}
                value={time[part] ?? "00"}
                onChange={(event) => write(day ?? today, time.toSpliced(part, 1, event.target.value))}
                className="h-8 w-0 flex-1 rounded-sm bg-input-background px-1.5 text-body-sm tabular-nums pointer-coarse:h-10"
              >
                {Array.from({ length: count }, (_, n) => (
                  <option key={n} value={pad(n)}>{pad(n)} {unit}</option>
                ))}
              </select>
            ))}
          </div>
        )}
        <div className="flex justify-between">
          <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-10" disabled={!value}
            onClick={() => { onValueChange(""); setOpen(false); }}>清除</Button>
          <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-10"
            disabled={(!!min && todayText < min.slice(0, 10)) || (!!max && todayText > max.slice(0, 10))}
            onClick={() => pickDay(today)}>今天</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
