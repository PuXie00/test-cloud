import { useState, type FormEvent } from "react";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { nextNewSequenceName, sequenceNameError } from "@/app/project/action-sequence/sequence-name";
import type { CapturedPosePlacement } from "../../../hooks/program-context";
import { ProgramChannelSelector } from "../../program-panel/program-channel-selector";
import type { Program } from "../../program-panel/program-data";
import { groupProgramIndices } from "../../program-panel/program-utils";

type SavePoseDialogProps = {
  chapters: Program["chapters"];
  /** 默认放到哪一章、哪个通道 */
  chapterId?: string;
  channelIndex: number;
  existingNames: readonly string[];
  /** 返回错误文案；成功返回 null */
  onSave: (placement: CapturedPosePlacement) => string | null;
  onClose: () => void;
};

const FIELD_CLASS =
  "h-10 w-full rounded-md border border-border/60 bg-input-background px-3 text-body-md text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 保存当前位姿：先取名、选好放在节目列表哪里，确定后才加进去。位姿在按下按钮时已经记住 */
export const SavePoseDialog = ({
  chapters, chapterId: initialChapterId, channelIndex, existingNames, onSave, onClose,
}: SavePoseDialogProps) => {
  const [name, setName] = useState(() => nextNewSequenceName(existingNames));
  const [chapterId, setChapterId] = useState(initialChapterId);
  const [channel, setChannel] = useState(channelIndex);
  /** 插到这一条前面；空为队尾 */
  const [before, setBefore] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const chapter = chapters.find((item) => item.id === chapterId);
  const createFirstChapter = chapterId === undefined && chapters.length === 0;
  const channels = groupProgramIndices(chapter?.items ?? []);
  const queue = channels[channel]!.map((index) => chapter!.items[index]!);
  const nameError = sequenceNameError(name, existingNames);
  const dropsTransition = before !== "" && chapter?.channelTransitions?.some((item) => item.toEntryId === before);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (nameError || (!chapter && !createFirstChapter)) return;
    const reason = onSave(createFirstChapter
      ? { name, createFirstChapter: true, channelIndex: channel }
      : { name, chapterId, channelIndex: channel, beforeEntryId: before || undefined });
    if (reason) setFailed(reason);
    else onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="gap-4 sm:max-w-sm">
        <DialogHeader><DialogTitle>保存位姿到节目</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={handleSubmit}>
          <label className="grid gap-1 text-body-sm text-muted-foreground">
            名称
            <input aria-label="动作名称" value={name} autoFocus onFocus={(event) => event.target.select()}
              onChange={(event) => { setFailed(null); setName(event.target.value); }} className={FIELD_CLASS} />
          </label>
          <label className="grid gap-1 text-body-sm text-muted-foreground">
            章节
            <select aria-label="章节" value={chapter?.id ?? ""} disabled={createFirstChapter} className={FIELD_CLASS}
              onChange={(event) => { setChapterId(event.target.value); setBefore(""); }}>
              {createFirstChapter && <option value="">保存时新建首个章节</option>}
              {!createFirstChapter && !chapter && <option value="" disabled>请选择章节</option>}
              {chapters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <div className="grid gap-1 text-body-sm text-muted-foreground">
            通道
            <ProgramChannelSelector channels={channels} notes={chapter?.channelNotes} selected={channel}
              onSelect={(next) => { setChannel(next); setBefore(""); }} />
          </div>
          <label className="grid gap-1 text-body-sm text-muted-foreground">
            位置
            <select aria-label="位置" value={before} className={FIELD_CLASS} disabled={queue.length === 0}
              onChange={(event) => setBefore(event.target.value)}>
              {queue.map((item, position) => (
                <option key={item.entryId} value={item.entryId}>
                  {position === 0 ? "最前" : `${position}. ${queue[position - 1]!.sequence.name} 之后`}
                </option>
              ))}
              <option value="">队尾</option>
            </select>
          </label>
          {nameError || failed ? <p role="alert" className="text-body-sm text-warning">{nameError ?? failed}</p> : null}
          {dropsTransition ? <p className="text-body-sm text-warning">插在这里会丢弃 1 个自定义过渡</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="pointer-coarse:min-h-10" onClick={onClose}>取消</Button>
            <Button type="submit" className="pointer-coarse:min-h-10" disabled={nameError !== null || (!chapter && !createFirstChapter)}>保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
