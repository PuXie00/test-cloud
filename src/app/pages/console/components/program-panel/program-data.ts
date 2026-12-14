import type { TrajectoryMode } from "@shared/action-sequence";
import type { ProgramItemRunOptions } from "@/app/project/project-document-types";
import type { ChannelTransitionConfig, ProgramEntryPlacement } from "@/app/project/program-channels";

export type ActionSequence = {
  id: number;
  name: string;
  note?: string;
  /** Display duration from `resolveActionSequence`; not an authored field. */
  durationMs: number;
  /** Missing or `non-forced` is unmarked on the control page. */
  trajectoryMode?: TrajectoryMode;
  /** Closed-path repeat. Missing or false stays unmarked on the fader. */
  loop?: boolean;
};

export type ChapterItem = ProgramEntryPlacement & {
  kind: "sequence";
  sequence: ActionSequence;
  note?: string;
  /** 推子槽运行选项，随条目保存与移动 */
  runOptions?: ProgramItemRunOptions;
};

export type Chapter = {
  id: string;
  name: string;
  note?: string;
  channelNotes?: string[];
  channelTransitions?: ChannelTransitionConfig[];
  items: ChapterItem[];
};

export type Program = {
  id: string;
  name: string;
  note?: string;
  chapters: Chapter[];
};
