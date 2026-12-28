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
  /** 单帧动作：durationMs 是末次出发时刻，走多久要准备时才知道 */
  singleFrame?: boolean;
  /** 引用了错峰单帧，实际总时长在准备时才能确定。 */
  staggeredRefs?: boolean;
  /** 单帧里每台的出发时刻，按时间排好 */
  departures?: readonly { objectId: number; departMs: number }[];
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
