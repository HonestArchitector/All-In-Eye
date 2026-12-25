import { useCallback, useEffect, useState, type RefObject } from "react";

export interface ScrollFadeState {
  hasScrollTop: boolean;
  hasScrollBottom: boolean;
  onScroll: () => void;
}

/**
 * Tracks whether a scrollable container has overflowing content above or below
 * its current viewport so panels can render subtle top/bottom gradient fades.
 */
export function useScrollFades(
  ref: RefObject<HTMLElement | null>,
  depsKey: string | number
): ScrollFadeState {
  const [fades, setFades] = useState({ hasScrollTop: false, hasScrollBottom: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) {
      setFades((prev) =>
        prev.hasScrollTop || prev.hasScrollBottom
          ? { hasScrollTop: false, hasScrollBottom: false }
          : prev
      );
      return;
    }
    const top = el.scrollTop > 2;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 2;
    setFades((prev) =>
      prev.hasScrollTop === top && prev.hasScrollBottom === bottom
        ? prev
        : { hasScrollTop: top, hasScrollBottom: bottom }
    );
  }, [ref]);

  useEffect(() => {
    update();
    const el = ref.current;
    if (!el) return;
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => update()) : null;
    resizeObserver?.observe(el);
    const mutationObserver =
      typeof MutationObserver !== "undefined" ? new MutationObserver(() => update()) : null;
    mutationObserver?.observe(el, { childList: true, subtree: true });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [ref, update, depsKey]);

  return {
    hasScrollTop: fades.hasScrollTop,
    hasScrollBottom: fades.hasScrollBottom,
    onScroll: update,
  };
}
