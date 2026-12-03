import { ListChecks } from "lucide-react";
import { cn } from "@/app/components/ui/utils";

export function MultiSelectToggle({ active, onChange, label = "多选" }: {
  active: boolean;
  onChange: (active: boolean) => void;
  label?: string;
}) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={active}
      onClick={() => onChange(!active)}
      className={cn("inline-flex size-8 shrink-0 items-center justify-center self-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring any-pointer-coarse:size-10",
        active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
      <ListChecks className="size-4" aria-hidden />
    </button>
  );
}
