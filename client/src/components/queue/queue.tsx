import { useRef, useEffect } from "react";
import { useAtom, useAtomValue } from "jotai";
import { motion, AnimatePresence } from "motion/react";
import { ListMusic, PanelRightClose } from "lucide-react";
import { cn } from "@/lib/utils";
import { hapticTap } from "@/lib/utils/haptic";
import { queuePanelOpenAtom } from "@/lib/store/ui";
import {
  serverQueueStateAtom,
  isQueueLoadingAtom,
} from "@/lib/store/server-queue";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { Button } from "@/components/ui/button";

import {
  VirtualizedQueueDisplay,
  type VirtualizedQueueDisplayHandle,
} from "@/components/queue/virtualized-queue-display";
import { QueueTools } from "./queue-tools";

const QUEUE_SIDEBAR_WIDTH = 360;

interface QueuePanelBodyProps {
  /** Whether the panel is showing (scrolls to now playing when it opens). */
  isOpen: boolean;
  onClose: () => void;
  /** Visual style: the app sidebar or the translucent fullscreen panel. */
  variant?: "sidebar" | "fullscreen";
}

/** Header and the virtualized queue list. */
function QueuePanelBody({
  isOpen,
  onClose,
  variant = "sidebar",
}: QueuePanelBodyProps) {
  const queueState = useAtomValue(serverQueueStateAtom);
  const isQueueLoading = useAtomValue(isQueueLoadingAtom);
  const queueDisplayRef = useRef<VirtualizedQueueDisplayHandle>(null);

  // Track if we've already scrolled for this open state
  const hasScrolledRef = useRef(false);

  // Reset scroll tracking when the panel closes
  useEffect(() => {
    if (!isOpen) {
      hasScrolledRef.current = false;
    }
  }, [isOpen]);

  // Auto-scroll to current song when the panel opens (only once per open)
  useEffect(() => {
    if (
      isOpen &&
      !isQueueLoading &&
      queueState &&
      queueState.totalCount > 0 &&
      !hasScrolledRef.current
    ) {
      hasScrolledRef.current = true;
      // Wait for the layout animation to finish and the scroll container to
      // have stable dimensions before scrolling to the current track.
      const rafId = requestAnimationFrame(() => {
        queueDisplayRef.current?.scrollToNowPlaying("auto");
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [isOpen, isQueueLoading, queueState]);

  const handleJumpToNowPlaying = () => {
    hapticTap();
    queueDisplayRef.current?.scrollToNowPlaying("smooth");
  };

  const borderClass =
    variant === "fullscreen" ? "border-white/10" : "border-border";

  return (
    <>
      {/* Header */}
      <div
        className={cn(
          "flex items-center justify-between pl-4 pr-2 py-2 border-b shrink-0",
          borderClass,
        )}
      >
        <h2
          aria-label="Queue"
          className="font-semibold flex items-center gap-2 text-base"
        >
          <ListMusic className="w-4 h-4" />
          Queue
        </h2>
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <QueueTools
            onJump={handleJumpToNowPlaying}
            onReveal={(position) =>
              queueDisplayRef.current?.revealPosition(position)
            }
          />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => {
              hapticTap();
              onClose();
            }}
            className="h-8 w-8"
            aria-label="Close queue"
          >
            <PanelRightClose className="w-4 h-4" />
          </Button>
        </div>
      </div>

      <VirtualizedQueueDisplay
        ref={queueDisplayRef}
        key={queueState?.source?.instanceId ?? "no-queue"}
      />
    </>
  );
}

/**
 * Desktop-only queue sidebar.
 * Used on screens xl and larger.
 */
export function QueueSidebar() {
  const hydrated = useHydrated();
  const [isOpen, setIsOpen] = useAtom(queuePanelOpenAtom);

  // Wait for hydration to avoid flash
  if (!hydrated) {
    return null;
  }

  return (
    <motion.aside
      initial={{ width: 0 }}
      animate={{ width: isOpen ? QUEUE_SIDEBAR_WIDTH : 0 }}
      transition={{ duration: 0.2, ease: "easeInOut" }}
      className="shrink-0 overflow-hidden border-l border-border bg-card hidden xl:flex"
    >
      <AnimatePresence mode="wait">
        {isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex flex-col flex-1 min-h-0"
            style={{ width: QUEUE_SIDEBAR_WIDTH }}
          >
            <QueuePanelBody isOpen={isOpen} onClose={() => setIsOpen(false)} />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.aside>
  );
}

/**
 * Queue panel beside the desktop fullscreen player, filling the space the
 * centered artwork leaves on wide screens.
 */
export function FullscreenQueuePanel({ onClose }: { onClose: () => void }) {
  return (
    <motion.aside
      initial={{ opacity: 0, x: 24 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      aria-label="Queue"
      data-testid="fullscreen-queue-panel"
      className="flex flex-col min-h-0 shrink-0 my-4 mr-4 rounded-xl border border-white/10 bg-black/30 backdrop-blur-xl overflow-hidden"
      style={{ width: QUEUE_SIDEBAR_WIDTH + 40 }}
    >
      <QueuePanelBody isOpen onClose={onClose} variant="fullscreen" />
    </motion.aside>
  );
}
