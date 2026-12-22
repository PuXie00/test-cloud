import { useCallback, useMemo, type ReactNode } from "react";
import { Viz3DProvider } from "./3d/Viz3DProvider";
import { ExecutorSlotsProvider, programItemKey, type SlotRunOptions } from "./hooks/use-executor-slots";
import { compactSlotRunOptions, resolveSlotRunOptions } from "@/app/project/program-item-run-options";
import { sequenceReadyFingerprint } from "./hooks/sequence-execution";
import { useProgram } from "./hooks/use-program";
import { useProject } from "@/app/project/use-project";

export const ProgramScopedProviders = ({ children }: { children: ReactNode }) => {
  const { program, pageItems, setItemRunOptions } = useProgram();
  const { currentProject } = useProject();
  const sequences = currentProject?.document?.motion.actionSequences;
  const entrySettings = useMemo(() => {
    const settings = new Map<string, string>();
    for (const chapter of program.chapters) {
      chapter.items.forEach((item) => {
        const key = programItemKey(chapter.id, item.entryId, item.sequence.id);
        settings.set(key, JSON.stringify(resolveSlotRunOptions(item.runOptions)));
      });
    }
    return settings;
  }, [program.chapters]);
  const sequenceFingerprints = useMemo(() => {
    const fingerprints: Record<number, string> = {};
    for (const sequence of sequences ?? []) {
      fingerprints[sequence.id] = sequenceReadyFingerprint(sequence);
    }
    return fingerprints;
  }, [sequences]);
  const handleSlotRunOptionsChange = useCallback(
    (chapterId: string, itemIndex: number, runOptions: SlotRunOptions, entryId?: string) => {
      setItemRunOptions(chapterId, itemIndex, compactSlotRunOptions(runOptions), entryId);
    },
    [setItemRunOptions],
  );
  return (
    // 3D 引擎跟随控台页面。换工程时只重建执行槽及其画布，避免旧工程清理时销毁新画布。
    <Viz3DProvider>
      <ExecutorSlotsProvider
        key={currentProject?.id ?? "no-project"}
        pageItems={pageItems}
        entrySettings={entrySettings}
        sequenceFingerprints={sequenceFingerprints}
        onSlotRunOptionsChange={handleSlotRunOptionsChange}
      >
        {children}
      </ExecutorSlotsProvider>
    </Viz3DProvider>
  );
};
