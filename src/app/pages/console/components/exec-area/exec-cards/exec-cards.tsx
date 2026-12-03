import { ListVideo, Square } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { usePermissions } from "@/app/auth/permissions";
import { programChannelIndex, programEntryId } from "@/app/project/program-channels";
import { useExecCards, type ExecCard } from "../../../hooks/use-exec-cards";
import { programItemKey } from "../../../hooks/use-executor-slots";
import { useProgram } from "../../../hooks/use-program";
import { ExecCardView, sourceLabel } from "./exec-card";
import type { Program } from "../../program-panel/program-data";

const locateTask = (program: Program, card: ExecCard) => {
  const source = card.source;
  if (source.kind !== "fader") return null;
  for (const chapter of program.chapters) {
    const index = chapter.items.findIndex((item, n) =>
      programItemKey(chapter.id, item.entryId ?? n, item.sequence.id) === source.itemKey);
    const item = chapter.items[index];
    if (item) return {
      chapter,
      channel: programChannelIndex(item, index),
      entryId: programEntryId(item, chapter.id, index),
    };
  }
  return null;
};

export const OtherExecTasks = ({ cards }: { cards: ExecCard[] }) => {
  const { stop, setSpeed, close } = useExecCards();
  const { program, setCurrentChapter, selectChannelEntry } = useProgram();
  const canRun = usePermissions().can("control.run");
  if (!cards.length) return null;
  return (
    <div className="flex max-h-full min-h-0 w-full flex-col gap-1">
      <div className="custom-scrollbar flex min-h-0 flex-col gap-1 overflow-y-auto empty:hidden">
        {cards.filter((card) => ["running", "paused", "stopping"].includes(card.status) && !card.emergencyStopped).map((card) =>
          <button type="button" key={card.id} onClick={() => stop(card.id)} aria-label={`停止 ${sourceLabel(card.source)} ${card.name}`}
            title={`停止 ${sourceLabel(card.source)} ${card.name}`}
            className="flex h-10 shrink-0 items-center gap-1 rounded-sm bg-input-background px-2 text-body-sm text-foreground hover:bg-accent">
            <Square className="size-3 shrink-0" aria-hidden /><span className="truncate">{card.name}</span>
          </button>)}
      </div>
      <Popover>
        <PopoverTrigger asChild><button type="button" className="flex h-10 shrink-0 items-center gap-1 rounded-sm bg-input-background px-2 text-body-sm hover:bg-accent"><ListVideo className="size-3.5 shrink-0" aria-hidden />其他任务 {cards.length}</button></PopoverTrigger>
        <PopoverContent align="end" side="right" className="custom-scrollbar max-h-[65vh] w-80 space-y-2 overflow-y-auto bg-card p-2">
          {cards.map((card) => {
            const location = locateTask(program, card);
            return <div key={card.id}>
              {location && <button type="button" disabled={!canRun} className="w-full rounded-sm bg-input-background p-1 text-left text-body-sm text-primary hover:bg-accent" onClick={() => {
                setCurrentChapter(location.chapter.id);
                selectChannelEntry(location.chapter.id, location.channel, location.entryId);
              }}>返回 {location.chapter.name} · F{location.channel + 1}</button>}
              <ExecCardView card={card} hasNextSequence={false} detached
                onStop={() => stop(card.id)} onClose={() => close(card.id)} onSetSpeed={(speed) => setSpeed(card.id, speed)} />
            </div>;
          })}
        </PopoverContent>
      </Popover>
    </div>
  );
};
