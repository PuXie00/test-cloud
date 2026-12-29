import { useCallback } from "react";
import { sameIdList } from "../../3d/viz3d-selection-sync";
import { useSelection } from "../../hooks/use-selection";
import { usePoseEditStore, type SharedPick } from "./pose-edit-store";
import { selectionFromBlockIds, type SequenceSelection } from "./sequence-selection";
import { useActionBuilder } from "./use-action-builder";

/** 选谁、选哪一下 */
export type PosePick = {
  objectIds: readonly number[];
  blockIds: readonly string[];
  /** 点的是两下之间的运动：用它代替 blockIds，右侧先显示运动区间 */
  selection?: SequenceSelection;
  /** 游标挪到这里；不传就不动 */
  cursorMs?: number;
  /** 3D 里只露出这一组，其余变淡、点不中；null 是不限，不传就照旧 */
  focusIds?: readonly number[] | null;
  /** 只点了共用的预设、引用里的一部分 */
  shared?: SharedPick | null;
};

/** 点一格、点时刻、在小图里挑人：模型、位姿、游标一起定，时间轴、3D、右侧三处始终是同一批 */
export const usePosePick = (): ((pick: PosePick) => void) => {
  const { handleObjectsFollow, handleSelectionChange, handleCursorChange } = useActionBuilder();
  const { multiSelectedIds, replaceSelection } = useSelection();
  const store = usePoseEditStore();
  return useCallback(
    ({ objectIds, blockIds, selection, cursorMs, focusIds, shared = null }) => {
      store.set({ shared, ...(focusIds !== undefined && { focusIds }) });
      if (!sameIdList(objectIds, multiSelectedIds)) {
        handleObjectsFollow([...objectIds]);
        replaceSelection([...objectIds]);
      }
      handleSelectionChange(selection ?? selectionFromBlockIds(blockIds));
      if (cursorMs !== undefined) handleCursorChange(cursorMs);
    },
    [store, multiSelectedIds, replaceSelection, handleObjectsFollow, handleSelectionChange, handleCursorChange],
  );
};
