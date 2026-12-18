import { Link } from "react-router-dom";
import { useRef, useEffect, useLayoutEffect, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import {
  motion,
  AnimatePresence,
  useMotionValue,
  useTransform,
  animate,
  type PanInfo,
} from "motion/react";
import {
  ListMusic,
  X,
  Disc3,
  Radio,
  User,
  ListMusic as PlaylistIcon,
  Music2,
  Search,
  Heart,
  History,
  Library,
  ListStart,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getQueueSourceHref } from "@/lib/utils/source-links";
import {
  releaseDragPointerCapture,
  stopMainScrollInertia,
  stopScrollInertiaAfterGesture,
  watchNextTapAfterGesture,
} from "@/lib/utils/gesture";
import {
  cleanUpHistoryState,
  hasClosingOverlay,
  hasOpenOverlay,
  isHistoryCleanup,
} from "@/lib/hooks/use-back-button-close";
import { queuePanelOpenAtom, fullscreenPlayerOpenAtom } from "@/lib/store/ui";
import { useIsDesktop } from "@/lib/hooks/use-media-query";
import { accountKey, serverConnectionAtom } from "@/lib/store/auth";
import {
  serverQueueStateAtom,
  isQueueLoadingAtom,
} from "@/lib/store/server-queue";
import { Button } from "@/components/ui/button";
import {
  VirtualizedQueueDisplay,
  type VirtualizedQueueDisplayHandle,
} from "@/components/queue/virtualized-queue-display";
import { QueueTools } from "./queue-tools";
import { QueueClearMenu } from "@/components/queue/queue-clear-menu";

const SHEET_WIDTH = 400; // px

// Queue source icon component - renders the appropriate icon based on source type
function QueueSourceIcon({
  type,
  className,
}: {
  type: string;
  className?: string;
}) {
  switch (type) {
    case "library":
      return <Library className={className} />;
    case "album":
      return <Disc3 className={className} />;
    case "artist":
      return <User className={className} />;
    case "playlist":
      return <PlaylistIcon className={className} />;
    case "artistRadio":
    case "albumRadio":
    case "dailyRadio":
    case "songRadio":
      return <Radio className={className} />;
    case "genre":
      return <Music2 className={className} />;
    case "search":
      return <Search className={className} />;
    case "favorites":
      return <Heart className={className} />;
    case "history":
      return <History className={className} />;
    default:
      return <ListMusic className={className} />;
  }
}

// Queue source display component
function QueueSourceDisplay({ onNavigate }: { onNavigate?: () => void }) {
  const queueState = useAtomValue(serverQueueStateAtom);

  // Don't show if queue is empty or no meaningful source
  if (
    !queueState ||
    queueState.totalCount === 0 ||
    !queueState.source ||
    queueState.source.type === "other"
  ) {
    return null;
  }

  const queueSource = queueState.source;
  const link = getQueueSourceHref(queueSource);

  const content = (
    <div className="flex items-center gap-2 text-muted-foreground text-sm">
      <QueueSourceIcon
        type={queueSource.type}
        className="w-3.5 h-3.5 shrink-0"
      />
      <span className="truncate">
        Playing from{" "}
        {queueSource.name ||
          (queueSource.type === "library" ? "Library" : "Queue")}
      </span>
    </div>
  );

  if (link) {
    return (
      <Link
        to={link}
        className="block px-4 py-2 border-b border-border hover:bg-muted/50 transition-colors"
        onClick={onNavigate}
      >
        {content}
      </Link>
    );
  }

  return <div className="px-4 py-2 border-b border-border">{content}</div>;
}

/**
 * Mobile queue sheet that slides in from the right and can be swiped to dismiss.
 * Similar to the fullscreen player swipe-to-close behavior.
 */
export function MobileQueueSheet() {
  const [isOpen, setIsOpen] = useAtom(queuePanelOpenAtom);
  const [isFullscreen, setIsFullscreen] = useAtom(fullscreenPlayerOpenAtom);
  const connection = useAtomValue(serverConnectionAtom);
  const queueState = useAtomValue(serverQueueStateAtom);
  const isQueueLoading = useAtomValue(isQueueLoadingAtom);
  const queueDisplayRef = useRef<VirtualizedQueueDisplayHandle>(null);
  const currentAccountKey = connection ? accountKey(connection) : null;
  const isDesktop = useIsDesktop();

  // On mobile, the queue sheet should never auto-open from persisted state.
  // Close it before paint on the first mount and whenever the active account changes.
  const prevAccountKeyRef = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (isDesktop) {
      prevAccountKeyRef.current = currentAccountKey;
      return;
    }

    if (prevAccountKeyRef.current === undefined) {
      prevAccountKeyRef.current = currentAccountKey;
      if (isOpen) {
        setIsOpen(false);
      }
      return;
    }

    if (prevAccountKeyRef.current !== currentAccountKey) {
      prevAccountKeyRef.current = currentAccountKey;
      if (isOpen) {
        setIsOpen(false);
      }
    }
  }, [currentAccountKey, isDesktop, isOpen, setIsOpen]);

  // Track if we're in the middle of a gesture-based close animation
  const [isClosingViaGesture, setIsClosingViaGesture] = useState(false);
  // Keep the sheet mounted for one render after the visual close so the
  // AnimatePresence exit can use the instant gesture-close path.
  const [keepGestureCloseRendered, setKeepGestureCloseRendered] =
    useState(false);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  // Track whether the entry animation has finished so queue work can stay off
  // the critical animation path.
  const [isSheetSettled, setIsSheetSettled] = useState(false);

  // Generation counter for active drag gestures. Used to invalidate
  // stale animation callbacks (snap-back or close) when the user starts
  // a new drag before the previous animation has settled.
  const dragGenerationRef = useRef(0);

  // Motion values for swipe-to-close (horizontal)
  const dragX = useMotionValue(0);
  // Opacity fades as the view is dragged right
  const backdropOpacity = useTransform(dragX, [0, SHEET_WIDTH], [1, 0]);
  const backdropBlur = useTransform(
    backdropOpacity,
    (opacity) => `blur(${Math.max(0, opacity) * 8}px)`,
  );

  // Track if we've already scrolled for this open state
  const hasScrolledRef = useRef(false);

  // Reset scroll tracking when panel closes
  useEffect(() => {
    if (!isOpen) {
      hasScrolledRef.current = false;
      setIsSheetSettled(false);
      if (!isClosingViaGesture && !keepGestureCloseRendered) {
        dragX.set(0);
      }
    } else {
      setIsSheetSettled(false);
    }
  }, [isOpen, isClosingViaGesture, keepGestureCloseRendered, dragX]);

  // Auto-scroll to current song when queue panel opens (only once per open)
  useEffect(() => {
    if (
      isOpen &&
      isSheetSettled &&
      !isQueueLoading &&
      queueState &&
      queueState.totalCount > 0 &&
      !hasScrolledRef.current
    ) {
      hasScrolledRef.current = true;
      const rafId = requestAnimationFrame(() => {
        queueDisplayRef.current?.scrollToNowPlaying("auto");
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [isOpen, isSheetSettled, isQueueLoading, queueState]);

  // Handle Escape key to close
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && e.key === "Escape") {
        e.preventDefault();
        setIsOpen(false);
      }
    };

    // Radix keeps a dismissed overlay mounted during its exit transition.
    // Its document listener can otherwise swallow a second, rapid Escape.
    const handleClosingOverlay = (event: KeyboardEvent) => {
      if (
        (!isDesktop || isFullscreen) &&
        event.key === "Escape" &&
        hasClosingOverlay() &&
        !hasOpenOverlay()
      ) {
        handleKeyDown(event);
      }
    };
    window.addEventListener("keydown", handleClosingOverlay, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleClosingOverlay, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, setIsOpen, isDesktop, isFullscreen]);

  // Track whether queue was closed via the back button (popstate)
  const closedViaPopstateRef = useRef(false);
  // Track whether we've pushed a history entry that needs cleanup
  const pushedHistoryRef = useRef(false);
  // Refs to the sheet and backdrop so we can release pointer capture
  // synchronously after a swipe gesture.
  const sheetRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  // Push history state when queue opens on mobile for proper back navigation.
  // When queue closes via non-back-button means (X, swipe, backdrop tap),
  // call history.back() to remove the stale entry so back navigation works.
  useEffect(() => {
    const isMobile =
      typeof window !== "undefined" &&
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
        navigator.userAgent,
      );

    if (!isMobile || !isOpen) return;

    closedViaPopstateRef.current = false;
    window.history.pushState({ queuePanel: true }, "");
    pushedHistoryRef.current = true;

    const handlePopState = (event: PopStateEvent) => {
      if (isHistoryCleanup(event) || hasOpenOverlay()) return;
      closedViaPopstateRef.current = true;
      setIsOpen(false);
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      // Clean up the pushed history entry if queue was closed by
      // something other than the back button (X, swipe, backdrop tap)
      if (pushedHistoryRef.current && !closedViaPopstateRef.current) {
        cleanUpHistoryState();
      }
      pushedHistoryRef.current = false;
    };
  }, [isOpen, setIsOpen]);

  const handleJumpToNowPlaying = () => {
    queueDisplayRef.current?.scrollToNowPlaying("smooth");
  };

  // Handler for swipe-to-close gesture end
  const handleDragEnd = (
    event: MouseEvent | TouchEvent | PointerEvent,
    info: PanInfo,
  ) => {
    // Ignore synthetic cancel events dispatched by releaseDragPointerCapture
    // to avoid re-entering this handler recursively.
    if (event.type === "pointercancel" || event.type === "touchcancel") {
      return;
    }

    const { offset, velocity } = info;
    // Close if swiped right far enough or fast enough
    const shouldClose = offset.x > 100 || velocity.x > 500;
    // Capture the drag generation that this drag-end belongs to. If a new
    // drag starts before the resulting animation settles, the generation
    // will have changed and the stale callback must not mutate state.
    const generation = dragGenerationRef.current;

    if (shouldClose) {
      // Mark that we're closing via gesture so the layer becomes
      // non-interactive while the motion value handles the visual close.
      setIsDraggingSheet(false);
      setIsClosingViaGesture(true);
      setKeepGestureCloseRendered(true);
      setIsOpen(false);
      // Release pointer capture on the drag target. On Android browsers,
      // the pointer-capture model can leak: after a
      // fast swipe, the next tap is dispatched to whatever element
      // captured the pointer during the drag. Explicitly releasing the
      // capture on the drag container drops the ghost tap.
      releaseDragPointerCapture(event, sheetRef.current);
      stopScrollInertiaAfterGesture(() =>
        queueDisplayRef.current?.stopScrollInertia(),
      );
      watchNextTapAfterGesture("queue-swipe-close");
      // Animate off-screen then close - use window width to ensure fully offscreen
      const targetX =
        typeof window !== "undefined" ? window.innerWidth : SHEET_WIDTH;
      animate(dragX, targetX, {
        type: "tween",
        duration: 0.5,
        ease: [0.32, 0.72, 0, 1],
      }).then(() => {
        if (dragGenerationRef.current !== generation) return;
        stopScrollInertiaAfterGesture(() =>
          queueDisplayRef.current?.stopScrollInertia(),
        );
        requestAnimationFrame(() => {
          if (dragGenerationRef.current !== generation) return;
          setKeepGestureCloseRendered(false);
        });
      });
    } else {
      // Snap back to origin — also release capture here in case the
      // browser leaked it on a slow swipe that ends in a cancel.
      releaseDragPointerCapture(event, sheetRef.current);
      stopScrollInertiaAfterGesture(() =>
        queueDisplayRef.current?.stopScrollInertia(),
      );
      animate(dragX, 0, { type: "spring", stiffness: 500, damping: 30 }).then(
        () => {
          if (dragGenerationRef.current === generation) {
            setIsDraggingSheet(false);
          }
        },
      );
    }
  };

  const shouldRender = isOpen || keepGestureCloseRendered;

  const handleExitComplete = () => {
    if (!isClosingViaGesture) return;
    setIsClosingViaGesture(false);
    setIsDraggingSheet(false);
    setKeepGestureCloseRendered(false);
    dragX.set(0);
  };

  const handleSheetAnimationComplete = () => {
    if (isOpen && !isClosingViaGesture) {
      setIsSheetSettled(true);
    }
  };

  // After the sheet has visually opened and the layout has settled, remeasure
  // the virtualized list so its first visible range is computed against real
  // container dimensions.
  useEffect(() => {
    if (!isSheetSettled) return;
    const rafId = requestAnimationFrame(() => {
      queueDisplayRef.current?.scrollToNowPlaying("auto");
    });
    return () => cancelAnimationFrame(rafId);
  }, [isSheetSettled]);

  // Only render on mobile (when fullscreen is open and queue is requested)
  // The desktop version is handled by QueueSidebar
  if (!isFullscreen && isDesktop) {
    return null;
  }

  const useGestureBackdrop = isDraggingSheet || isClosingViaGesture;

  return (
    <AnimatePresence onExitComplete={handleExitComplete}>
      {shouldRender && (
        <>
          {/* Backdrop */}
          <motion.div
            ref={backdropRef}
            initial={{
              opacity: 0,
              backdropFilter: "blur(0px)",
            }}
            animate={{
              opacity: 1,
              backdropFilter: "blur(8px)",
            }}
            exit={
              isClosingViaGesture
                ? { transition: { duration: 0 } }
                : {
                    opacity: 0,
                    backdropFilter: "blur(0px)",
                  }
            }
            transition={{ duration: 0.3 }}
            style={{
              opacity: useGestureBackdrop ? backdropOpacity : undefined,
              backdropFilter: useGestureBackdrop ? backdropBlur : undefined,
              pointerEvents: isOpen && !isClosingViaGesture ? "auto" : "none",
            }}
            className="fixed inset-0 z-60 bg-black/50"
            onClick={() => setIsOpen(false)}
          />

          {/* Sheet */}
          <motion.div
            data-queue-panel="open"
            data-gesture-closing={isClosingViaGesture ? "true" : undefined}
            data-sheet-settled={isSheetSettled ? "true" : "false"}
            role="dialog"
            aria-label="Queue"
            aria-modal="true"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={
              isClosingViaGesture
                ? { transition: { duration: 0 } }
                : { x: "100%" }
            }
            transition={{
              type: "tween",
              duration: 0.4,
              ease: [0.32, 0.72, 0, 1],
            }}
            style={{
              x: dragX,
              pointerEvents: isOpen && !isClosingViaGesture ? "auto" : "none",
            }}
            drag="x"
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={{ left: 0, right: 0.5 }}
            dragDirectionLock
            ref={sheetRef}
            onDragStart={() => {
              dragGenerationRef.current += 1;
              // Cancel inertial scrolling on the main page and queue list
              // so the browser doesn't swallow the next tap to stop scroll.
              stopMainScrollInertia();
              queueDisplayRef.current?.stopScrollInertia();
              setIsDraggingSheet(true);
            }}
            onDragEnd={handleDragEnd}
            onAnimationComplete={handleSheetAnimationComplete}
            className={cn(
              "fixed top-0 right-0 bottom-0 z-60 w-full sm:w-100 bg-background border-l border-border flex flex-col",
              // Disable text selection during swipe
              "select-none",
              // Allow vertical scroll gestures to pass through, horizontal gestures control sheet
              "touch-pan-y",
              // Safe area padding for mobile status bar
              "pt-safe",
            )}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
              <h2
                aria-label="Queue"
                className="font-semibold flex items-center gap-2"
              >
                <ListMusic className="w-5 h-5" />
                Queue
              </h2>
              <div className="flex items-center gap-1">
                {queueState && queueState.totalCount > 0 && !isQueueLoading && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={handleJumpToNowPlaying}
                      className="text-muted-foreground hover:text-foreground h-8 w-8"
                      aria-label="Jump to now playing"
                    >
                      <ListStart className="w-4 h-4" />
                    </Button>
                    <QueueClearMenu />
                  </>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setIsOpen(false)}
                  className="h-8 w-8"
                  aria-label="Close queue"
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            </div>

            <QueueSourceDisplay
              onNavigate={() => {
                setIsOpen(false);
                setIsFullscreen(false);
              }}
            />
            <QueueTools />
            <VirtualizedQueueDisplay
              ref={queueDisplayRef}
              key={queueState?.source?.instanceId ?? "no-queue"}
              suspendWork={!isSheetSettled || isClosingViaGesture}
              onNavigate={() => {
                // Close both the queue sheet and fullscreen player when navigating
                setIsOpen(false);
                setIsFullscreen(false);
              }}
            />
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
