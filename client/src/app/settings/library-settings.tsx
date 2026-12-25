import { Link } from "react-router-dom";
import { useAtomValue } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import {
  Music2,
  HardDrive,
  BarChart3,
  Disc,
  Users,
  ListMusic,
  Clock,
  PlayCircle,
  Tag,
} from "lucide-react";
import { canEditLibraryAtom } from "@/lib/store/user";
import { getClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTotalDuration, formatFileSize } from "@/lib/utils/format";

export function LibrarySettings({ isReady }: { isReady: boolean }) {
  const canEditLibrary = useAtomValue(canEditLibraryAtom);
  // Fetch server stats
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ["serverStats"],
    queryFn: async () => {
      const client = getClient();
      if (!client) throw new Error("Not connected");
      return client.getStats();
    },
    enabled: isReady,
    staleTime: 60000, // Cache for 1 minute
  });
  return (
    <motion.div
      id="settings-library"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.15 }}
      className="scroll-mt-32"
    >
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="w-5 h-5" />
              Library Statistics
            </CardTitle>
            <CardDescription>Overview of your music library</CardDescription>
          </div>
          {canEditLibrary && (
            <Button size="sm" variant="outline" className="gap-2" asChild>
              <Link to="/tagger">
                <Tag className="w-4 h-4" />
                Tag Editor
              </Link>
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {statsLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="p-3 rounded-lg bg-muted/30">
                  <Skeleton className="h-4 w-16 mb-2" />
                  <Skeleton className="h-6 w-12" />
                </div>
              ))}
            </div>
          ) : stats ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Music2 className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Songs
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {stats.songCount.toLocaleString()}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Disc className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Albums
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {stats.albumCount.toLocaleString()}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Users className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Artists
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {stats.artistCount.toLocaleString()}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <ListMusic className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Playlists
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {stats.playlistCount.toLocaleString()}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Clock className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Total Duration
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {formatTotalDuration(stats.totalDurationSeconds)}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <HardDrive className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Library Size
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {formatFileSize(stats.totalSizeBytes)}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <PlayCircle className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Total Plays
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {stats.totalPlays.toLocaleString()}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Music2 className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Genres
                  </span>
                </div>
                <p className="text-xl font-bold">
                  {stats.genreCount.toLocaleString()}
                </p>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </motion.div>
  );
}
