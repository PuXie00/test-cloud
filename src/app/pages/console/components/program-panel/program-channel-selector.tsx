import type { DragEvent } from "react";
import { cn } from "@/app/components/ui/utils";

type ProgramChannelSelectorProps = {
  channels: number[][];
  notes?: string[];
  selected: number;
  onSelect: (channel: number) => void;
  dropTarget?: number | null;
  onDragOver?: (channel: number, event: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (channel: number, event: DragEvent) => void;
};

export const ProgramChannelSelector = ({
  channels, notes, selected, onSelect, dropTarget, onDragOver, onDragLeave, onDrop,
}: ProgramChannelSelectorProps) => (
  <div role="group" aria-label="章节通道" className="mx-1 my-1 grid grid-cols-4 gap-1">
    {channels.map((entries, channel) => {
      const name = `F${channel + 1}`;
      const note = notes?.[channel];
      return (
        <button
          key={channel}
          type="button"
          aria-label={name}
          aria-pressed={channel === selected}
          title={[`${name} · ${entries.length} 条`, note].filter(Boolean).join(" · ")}
          onClick={() => onSelect(channel)}
          onDragOver={onDragOver && ((event) => onDragOver(channel, event))}
          onDragLeave={onDragLeave}
          onDrop={onDrop && ((event) => onDrop(channel, event))}
          className={cn(
            "flex min-h-8 min-w-0 flex-col justify-center rounded-sm border px-1.5 text-left pointer-coarse:min-h-10",
            selected === channel || dropTarget === channel
              ? "border-primary bg-accent text-primary"
              : "border-transparent bg-input-background text-muted-foreground hover:bg-accent",
          )}
        >
          <span className="flex w-full items-center justify-between gap-1 font-mono text-mono-sm">
            <b className={entries.length && selected !== channel ? "text-foreground" : undefined}>{name}</b>
            <span aria-hidden>{entries.length}</span>
          </span>
          {note && <small className="block w-full truncate text-muted-foreground">{note}</small>}
        </button>
      );
    })}
  </div>
);
