import { ClipboardPaste, Copy, Redo2, Save, Undo2 } from "lucide-react";

const commands = [
  { id: "undo", label: "撤销", icon: Undo2 },
  { id: "redo", label: "重做", icon: Redo2 },
  { id: "copy", label: "复制", icon: Copy },
  { id: "paste", label: "粘贴", icon: ClipboardPaste },
  { id: "save", label: "保存", icon: Save },
] as const;

type EditAction = { title: string; enabled: boolean; onClick: () => void };
type EditRowProps = {
  label: string;
  actions: Record<typeof commands[number]["id"], EditAction | false>;
};

/** 搭建与动作的下屏按键位置一致，各自提供当前工作区的操作。 */
export const EditActionRow = ({ label, actions }: EditRowProps) => (
  <div role="group" aria-label={label} className="mt-2 grid grid-cols-5 gap-2">
    {commands.map(({ id, label, icon: Icon }) => {
      const action = actions[id];
      if (!action) return null;
      return (
        <button
          key={id}
          type="button"
          title={action.title}
          disabled={!action.enabled}
          onClick={action.onClick}
          className="flex h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-sm bg-muted text-body-sm font-semibold text-foreground enabled:hover:bg-accent enabled:active:text-primary disabled:opacity-40"
        >
          <Icon className="size-4" aria-hidden />
          {label}
        </button>
      );
    })}
  </div>
);
