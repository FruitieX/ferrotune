import { useEffect, useRef, useState, type PointerEvent } from "react";
import { hapticTap, hapticConfirm, hapticTick } from "@/lib/utils/haptic";
import { TOUCH_PROGRESS_PREVIEW_DURATION_MS } from "./progress-constants";

type Gesture = {
  id: number;
  start: number;
  left: number;
  width: number;
  fine: boolean;
  last: number;
  hold: number;
};
function percent(g: Gesture, x: number) {
  const offset = g.start - g.left + (x - g.start) / (g.fine ? 10 : 1);
  return Math.max(0, Math.min(100, (offset / g.width) * 100));
}

// A hold anchors at the pressed time. Only release performs a seek, including
// for remote and transcoded playback where a seek can restart the stream.
export function useSeekGesture(
  trackId: string | undefined,
  seek: (percent: number) => void,
) {
  const gesture = useRef<Gesture | null>(null);
  const dismiss = useRef<number | undefined>(undefined);
  const [hoverPercent, setHoverPercent] = useState<number | null>(null);
  const [isDragging, setDragging] = useState(false);
  const [fine, setFine] = useState(false);
  const [isHovering, setHovering] = useState(false);
  useEffect(() => {
    setDragging(false);
    setFine(false);
    setHoverPercent(null);
    setHovering(false);
    return () => {
      window.clearTimeout(gesture.current?.hold);
      window.clearTimeout(dismiss.current);
      gesture.current = null;
    };
  }, [trackId]);

  function finish(e: PointerEvent<HTMLDivElement>, commit: boolean) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    window.clearTimeout(g.hold);
    gesture.current = null;
    setDragging(false);
    setFine(false);
    if (!commit) {
      setHoverPercent(null);
      setHovering(false);
      return;
    }
    const value = percent(g, e.clientX);
    setHoverPercent(value);
    hapticConfirm();
    seek(value);
    if (e.pointerType !== "mouse") {
      dismiss.current = window.setTimeout(() => {
        setHovering(false);
        setHoverPercent(null);
      }, TOUCH_PROGRESS_PREVIEW_DURATION_MS);
    } else if (e.clientX < g.left || e.clientX > g.left + g.width) {
      setHovering(false);
      setHoverPercent(null);
    }
  }

  return {
    hoverPercent,
    isDragging,
    isHovering,
    fine,
    handlers: {
      title: "Hold, then drag for fine seeking",
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      onPointerDown(e: PointerEvent<HTMLDivElement>) {
        e.stopPropagation();
        if (e.button !== 0 || gesture.current) return;
        const { left, width } = e.currentTarget.getBoundingClientRect();
        if (!width) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        window.clearTimeout(dismiss.current);
        const g: Gesture = {
          id: e.pointerId,
          start: e.clientX,
          left,
          width,
          fine: false,
          last: 0,
          hold: 0,
        };
        g.last = percent(g, e.clientX);
        g.hold = window.setTimeout(() => {
          g.fine = true;
          setFine(true);
          hapticTick();
        }, 500);
        gesture.current = g;
        setDragging(true);
        setHovering(true);
        setHoverPercent(g.last);
        hapticTap();
      },
      onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (!g) {
          if (e.pointerType === "mouse") {
            const { left, width } = e.currentTarget.getBoundingClientRect();
            setHoverPercent(
              Math.min(100, Math.max(0, ((e.clientX - left) / width) * 100)),
            );
          }
          return;
        }
        if (g.id !== e.pointerId) return;
        if (Math.abs(e.clientX - g.start) > 6) window.clearTimeout(g.hold);
        const value = percent(g, e.clientX);
        if (Math.abs(value - g.last) >= 1) {
          hapticTick();
          g.last = value;
        }
        setHoverPercent(value);
      },
      onPointerEnter(e: PointerEvent<HTMLDivElement>) {
        if (e.pointerType === "mouse") setHovering(true);
      },
      onPointerLeave(e: PointerEvent<HTMLDivElement>) {
        if (!gesture.current && e.pointerType === "mouse") {
          setHovering(false);
          setHoverPercent(null);
        }
      },
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => finish(e, true),
      onPointerCancel: (e: PointerEvent<HTMLDivElement>) => finish(e, false),
      onLostPointerCapture: (e: PointerEvent<HTMLDivElement>) =>
        finish(e, false),
    },
  };
}
