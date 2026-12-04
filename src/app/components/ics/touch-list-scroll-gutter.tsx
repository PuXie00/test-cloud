/** A separate hit target keeps taps near the edge from being redirected to a draggable row. */
export const TouchListScrollGutter = ({ onTap }: { onTap?: () => void }) => (
  <div
    aria-hidden
    className="hidden w-6 shrink-0 touch-pan-y any-pointer-coarse:block"
    onClick={(event) => {
      event.stopPropagation();
      onTap?.();
    }}
  />
);
