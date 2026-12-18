import { useAtom } from "jotai";
import { LastfmCard } from "./lastfm-card";
import { motion } from "motion/react";
import {
  Settings as SettingsIcon,
  Server,
  Palette,
  Music2,
  BarChart3,
  Rows3,
  WifiOff,
} from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { useIsMounted } from "@/lib/hooks/use-is-mounted";
import { isOfflineModeAtom } from "@/lib/store/offline";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ConnectionSettings } from "./connection-settings";
import { LibrarySettings } from "./library-settings";
import { HomeSettings } from "./home-settings";
import { PlaybackSettings } from "./playback-settings";
import { AppearanceSettings } from "./appearance-settings";
import { AboutSettings } from "./about-settings";

export default function SettingsPage() {
  const { isReady, isLoading: authLoading } = useAuth({
    redirectToLogin: true,
  });
  const isMounted = useIsMounted();
  const [isOfflineMode] = useAtom(isOfflineModeAtom);
  // Always render the same loading state on server and during hydration
  // This prevents hydration mismatches
  if (!isMounted || authLoading) {
    return (
      <div className="min-h-dvh">
        <header className="sticky top-0 z-30 bg-background/80 backdrop-blur-lg border-b border-border">
          <div className="px-4 pb-4 pt-safe-4 lg:px-6">
            <Skeleton className="h-12 w-48" />
          </div>
        </header>
        <div className="px-4 lg:px-6 py-6 space-y-6">
          <Skeleton className="h-50 w-full" />
          <Skeleton className="h-50 w-full" />
        </div>
      </div>
    );
  }

  if (isOfflineMode) {
    return (
      <div className="min-h-dvh">
        <header className="sticky top-0 z-30 bg-background/80 backdrop-blur-lg border-b border-border">
          <div className="px-4 pb-4 pt-safe-4 lg:px-6">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex items-center gap-3"
            >
              <div className="w-12 h-12 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                <WifiOff className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-2xl font-bold">Settings</h1>
                <p className="text-sm text-muted-foreground">
                  Offline mode is active
                </p>
              </div>
            </motion.div>
          </div>
        </header>

        <div className="px-4 lg:px-6 py-6 pb-24 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <WifiOff className="w-5 h-5" />
                Offline settings
              </CardTitle>
              <CardDescription>
                Server-backed statistics and activity are hidden until the
                server is reachable.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-background/80 backdrop-blur-lg border-b border-border">
        <div className="px-4 pb-4 pt-safe-4 lg:px-6">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-center gap-3"
          >
            <div className="w-12 h-12 rounded-lg bg-muted flex items-center justify-center">
              <SettingsIcon className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold">Settings</h1>
              <p className="text-sm text-muted-foreground">
                Manage your preferences
              </p>
            </div>
          </motion.div>
        </div>
        {/* Section navigation tabs */}
        <nav className="px-4 lg:px-6 pb-2 flex gap-1 overflow-x-auto no-scrollbar">
          {[
            { id: "connection", label: "Connection", icon: Server },
            { id: "library", label: "Library", icon: BarChart3 },
            { id: "home", label: "Home", icon: Rows3 },
            { id: "playback", label: "Playback", icon: Music2 },
            { id: "appearance", label: "Appearance", icon: Palette },
            { id: "about", label: "About", icon: SettingsIcon },
          ].map((section) => (
            <button
              key={section.id}
              type="button"
              onClick={() => {
                document
                  .getElementById(`settings-${section.id}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors whitespace-nowrap shrink-0"
            >
              <section.icon className="w-3.5 h-3.5" />
              {section.label}
            </button>
          ))}
        </nav>
      </header>

      <div className="px-4 lg:px-6 py-6 pb-24 space-y-6">
        <ConnectionSettings />
        <LibrarySettings isReady={isReady} />
        <HomeSettings isReady={isReady} />
        <PlaybackSettings />
        <AppearanceSettings />
        {/* Last.fm Scrobbling */}
        <LastfmCard />

        <AboutSettings />
      </div>
    </div>
  );
}
