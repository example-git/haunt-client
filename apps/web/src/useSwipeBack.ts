import { useEffect, type RefObject } from "react";

export function useSwipeBack(
  surface: RefObject<HTMLElement | null>,
  onBack?: () => void,
) {
  useEffect(() => {
    const node = surface.current;
    if (!node || !onBack) return;
    let origin: Touch | undefined;
    const cancel = () => {
      origin = undefined;
    };
    const start = (event: TouchEvent) => {
      cancel();
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.clientX > 36) return;
      // Touch browsers can retarget a gesture in the gutter to a nearby control.
      const target = node.ownerDocument.elementFromPoint(
        touch.clientX,
        touch.clientY,
      );
      if (
        (window.visualViewport?.scale ?? 1) === 1 &&
        target &&
        node.contains(target) &&
        target.closest("dialog") === node.closest("dialog") &&
        !target.closest(
          'input, textarea, select, [role="slider"], [contenteditable="true"], [draggable="true"], .message-gallery-track, video, audio, [role="menu"]',
        )
      )
        origin = touch;
    };
    const move = (event: TouchEvent) => {
      if (!origin) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.identifier !== origin.identifier)
        return cancel();
      const dx = touch.clientX - origin.clientX;
      const dy = Math.abs(touch.clientY - origin.clientY);
      if (dx < -8 || (dy > 8 && dy >= dx)) return cancel();
      if (dx > 8 && dx > dy * 1.5 && event.cancelable) event.preventDefault();
    };
    const end = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      if (
        origin &&
        !event.touches.length &&
        touch.identifier === origin.identifier
      ) {
        const dx = touch.clientX - origin.clientX;
        if (dx >= 64 && dx > Math.abs(touch.clientY - origin.clientY) * 1.5) {
          if (event.cancelable) event.preventDefault();
          onBack();
        }
      }
      cancel();
    };
    node.addEventListener("touchstart", start, { passive: true });
    node.addEventListener("touchmove", move, { passive: false });
    node.addEventListener("touchend", end, { passive: false });
    node.addEventListener("touchcancel", cancel);
    return () => {
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", move);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", cancel);
    };
  }, [surface, onBack]);
}
