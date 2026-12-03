/** DOM constructors are distinct in each physical window. */
export const targetWindow = (target: EventTarget | null | undefined) =>
  (target as Node | null)?.ownerDocument?.defaultView ?? window;
