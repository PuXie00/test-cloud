import { toast } from "sonner";
import type { BatchRefusal, BatchResult } from "./batch-ops";

const RESULT_TOAST_ID = "batch-edit-result";
const NAMED_LIMIT = 3;

const REFUSAL_TEXT: Partial<Record<BatchRefusal, string>> = {
  "time-conflict": "同一时刻会有两个动作",
  "motion-overlap": "会和已有的动作重叠",
  "crosses-neighbor": "会越过它前一个或后一个动作",
  "invalid-time-range": "时长不合法",
  "invalid-preset": "预设无法解析",
};

const TRAVEL_LIMIT_TEXT = "行程不够，停在行程头上";
export const SPEED_LIMIT_TEXT = "已到速度上限";

/** 批量改完：没改成写原因，有的停在头上写是哪几台；都改成了不提示 */
export const toastBatchResult = (
  result: BatchResult,
  nameOf: (objectId: number) => string,
  limitText: string = TRAVEL_LIMIT_TEXT,
): void => {
  if (!result.ok) {
    const reason = REFUSAL_TEXT[result.reason];
    if (reason) toast.warning(`${reason}，没有改`, { id: RESULT_TOAST_ID });
    return;
  }
  const { clamped } = result;
  if (clamped.length === 0) return;
  const names = clamped.slice(0, NAMED_LIMIT).map(nameOf).join("、");
  const who = clamped.length > NAMED_LIMIT ? `${names} 等 ${clamped.length} 台` : names;
  toast.warning(`${who} ${limitText}`, { id: RESULT_TOAST_ID });
};
