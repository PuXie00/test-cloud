import { useMemo } from "react";

/** 成员不变时引用不变，位置刷新不会让用到它的地方重算 */
export const useStableIdSet = (ids: readonly number[]): ReadonlySet<number> => {
  const key = ids.join(",");
  return useMemo(() => new Set(key === "" ? [] : key.split(",").map(Number)), [key]);
};
