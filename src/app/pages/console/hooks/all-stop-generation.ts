let generation = 0;
let outstanding = 0;
const listeners = new Set<() => void>();

export const onAllStop = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** 总停发生在一次准备或 GO 的异步等待中时，旧回执不能重新点亮或继续下一条。 */
export const executionGeneration = () => outstanding === 0 ? generation : null;

export const beginAllStop = () => {
  generation += 1;
  outstanding += 1;
  for (const listener of listeners) listener();
  return () => { outstanding -= 1; };
};
