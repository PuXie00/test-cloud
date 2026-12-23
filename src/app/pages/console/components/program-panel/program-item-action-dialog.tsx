import { useState } from "react";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { ProgramChannelSelector } from "./program-channel-selector";

type ProgramItemActionDialogProps = {
  kind: "move" | "remove";
  /** 条目现在的位置和名字 */
  location: string;
  channelIndex: number;
  channels: number[][];
  notes?: string[];
  /** 移走后断开、随之丢弃的自定义过渡个数 */
  droppedTransitions: number;
  /** 现在不能移到（或移除自）这个通道的原因 */
  blockedReason?: (channel: number) => string | null | undefined;
  onMove: (channel: number) => void;
  onRemove: () => void;
  onClose: () => void;
};

/** 「移动到通道」「移除节目条目」的确认：动作页和控制页共用 */
export const ProgramItemActionDialog = ({
  kind, location, channelIndex, channels, notes, droppedTransitions, blockedReason, onMove, onRemove, onClose,
}: ProgramItemActionDialogProps) => {
  const [destination, setDestination] = useState(channelIndex);
  const move = kind === "move";
  const reason = blockedReason?.(channelIndex) || blockedReason?.(destination);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="gap-3 sm:max-w-sm">
        <DialogHeader><DialogTitle>{move ? "移动到通道" : "移除节目条目"}</DialogTitle></DialogHeader>
        <p className="text-body-md">{location}</p>
        {move && <ProgramChannelSelector channels={channels} notes={notes} selected={destination} onSelect={setDestination} />}
        {reason && <p className="text-body-sm text-warning">{reason}</p>}
        {droppedTransitions > 0 && (!move || destination !== channelIndex) && (
          <p className="text-body-sm text-warning">将同时丢弃 {droppedTransitions} 个自定义过渡</p>
        )}
        <DialogFooter>
          <Button variant="outline" className="pointer-coarse:min-h-10" onClick={onClose}>取消</Button>
          {move ? (
            <Button className="pointer-coarse:min-h-10" disabled={destination === channelIndex || Boolean(reason)}
              onClick={() => { onMove(destination); onClose(); }}>移入 F{destination + 1} 队尾</Button>
          ) : (
            <Button variant="destructive" className="pointer-coarse:min-h-10" disabled={Boolean(reason)}
              onClick={() => { onRemove(); onClose(); }}>确认移除</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
