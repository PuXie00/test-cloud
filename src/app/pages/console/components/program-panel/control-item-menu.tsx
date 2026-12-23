import { ArrowRightLeft, ChevronDown, ChevronUp, NotebookPen, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/app/components/ui/dropdown-menu";
import { programItemKey, useExecutorSlots } from "../../hooks/use-executor-slots";
import type { ChapterItem } from "./program-data";
import { ProgramItemActionDialog } from "./program-item-action-dialog";

export const CHANNEL_IN_USE = "正在准备或运行，结束后再调整";

/** 这一通道里有条目在准备、待 GO 或运行：换序、移走会让推子对不上，先不让动 */
const useChannelInUse = (chapterId: string, items: readonly ChapterItem[]) => {
  const { slotForProgramItem } = useExecutorSlots();
  return (channel: number): boolean => items.some((item) => {
    if (item.channelIndex !== channel) return false;
    const slot = slotForProgramItem(programItemKey(chapterId, item.entryId, item.sequence.id));
    return slot !== undefined && (slot.phase !== "idle" || slot.isBusy || slot.hasHeldPreparation === true);
  });
};

type ControlItemMenuProps = {
  chapterId: string;
  items: readonly ChapterItem[];
  channelIndex: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (direction: -1 | 1) => void;
  onChooseChannel: () => void;
  onNote?: () => void;
  onRemove: () => void;
};

const Item = ({ icon, children, ...props }: {
  icon: ReactNode; children: ReactNode; disabled?: boolean; variant?: "destructive"; onSelect: () => void;
}) => (
  <DropdownMenuItem className="text-body-sm pointer-coarse:py-2.5" {...props}>{icon}{children}</DropdownMenuItem>
);

/** 控制页节目条目的常用操作。只在菜单打开时渲染，推子变化时列表不跟着重渲染 */
export const ControlItemMenu = ({
  chapterId, items, channelIndex, canMoveUp, canMoveDown, onMove, onChooseChannel, onNote, onRemove,
}: ControlItemMenuProps) => {
  const inUse = useChannelInUse(chapterId, items)(channelIndex);
  return (
    <>
      {onNote && <Item icon={<NotebookPen aria-hidden />} onSelect={onNote}>备注…</Item>}
      <DropdownMenuSeparator />
      {inUse && <p className="px-2 py-1 text-body-sm text-warning">F{channelIndex + 1} {CHANNEL_IN_USE}</p>}
      <Item icon={<ChevronUp aria-hidden />} disabled={inUse || !canMoveUp} onSelect={() => onMove(-1)}>上移</Item>
      <Item icon={<ChevronDown aria-hidden />} disabled={inUse || !canMoveDown} onSelect={() => onMove(1)}>下移</Item>
      <Item icon={<ArrowRightLeft aria-hidden />} disabled={inUse} onSelect={onChooseChannel}>移动到通道…</Item>
      <Item icon={<Trash2 aria-hidden />} variant="destructive" disabled={inUse} onSelect={onRemove}>移除…</Item>
    </>
  );
};

type ControlItemActionDialogProps = Omit<Parameters<typeof ProgramItemActionDialog>[0], "blockedReason"> & {
  chapterId: string;
  items: readonly ChapterItem[];
};

/** 弹窗开着时外部信号也可能启动动作，确认前再看一次 */
export const ControlItemActionDialog = ({ chapterId, items, ...props }: ControlItemActionDialogProps) => {
  const inUse = useChannelInUse(chapterId, items);
  return <ProgramItemActionDialog {...props}
    blockedReason={(channel) => channel === props.channelIndex && inUse(channel) ? `F${channel + 1} ${CHANNEL_IN_USE}` : null} />;
};
