import type { ReactNode } from "react";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import { usePoseEditStore, type SharedPick } from "../pose-edit-store";
import { useActionBuilder } from "../use-action-builder";
import { usePosePick } from "../use-pose-pick";
import { useWho } from "./use-pose-names";

type SharedBlock = Extract<TimelineBlock, { kind: "sequence-ref" | "static-preset" | "dynamic-preset" }>;

const Choice = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex min-h-11 w-full items-center justify-center rounded-md border border-border px-3 text-body-sm font-semibold text-foreground hover:bg-accent focus-visible:outline-ring"
  >
    {children}
  </button>
);

/** 只点了共用预设里的几台、或引用里的一下：先定一起改还是拆开。选完人和时刻不变，接着改就行 */
export const SharedPickPanel = ({ sequence, shared, block }: {
  sequence: ActionSequenceConfig;
  shared: SharedPick;
  block: SharedBlock;
}) => {
  const { sequences, handleExplodePresets, handleExplodeSequenceRefs, handleSequenceSelect } = useActionBuilder();
  const store = usePoseEditStore();
  const pickPoses = usePosePick();
  const who = useWho(sequence);
  const { objectIds, startMs, endMs } = shared;
  /** 拆开、打开以后接着选中同一批模型的同一下 */
  const continueIn = (sequenceId: number, offsetMs = 0) =>
    store.set({ shared: null, pending: { sequenceId, objectIds, startMs: startMs - offsetMs, endMs: endMs - offsetMs } });

  if (block.kind === "sequence-ref") {
    const source = sequences.find((item) => item.id === block.sequenceId);
    return (
      <div className="rounded-md bg-muted p-3">
        <p className="mb-3 text-body-sm text-muted-foreground">引用「{shared.label}」</p>
        <div className="flex flex-col gap-2">
          {source ? (
            <Choice
              onClick={() => {
                continueIn(source.id, block.atMs);
                handleSequenceSelect(source.id);
              }}
            >
              改「{source.name}」，引用处都跟着变
            </Choice>
          ) : null}
          <Choice
            onClick={() => {
              continueIn(sequence.id);
              handleExplodeSequenceRefs([block.id]);
            }}
          >
            拆开，只改这一处
          </Choice>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-md bg-muted p-3">
      <p className="mb-3 text-body-sm text-muted-foreground">
        {shared.label}，{block.orderedObjectIds.length} 台共用
      </p>
      <div className="flex flex-col gap-2">
        <Choice onClick={() => pickPoses({ objectIds: block.orderedObjectIds, blockIds: [block.id], focusIds: block.orderedObjectIds })}>
          {who(block.orderedObjectIds)}一起改
        </Choice>
        <Choice
          onClick={() => {
            continueIn(sequence.id);
            handleExplodePresets([block.id]);
          }}
        >
          拆开，只改这 {objectIds.length} 台
        </Choice>
      </div>
    </div>
  );
};
