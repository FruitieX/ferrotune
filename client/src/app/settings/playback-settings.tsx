import { endlessAutoplayAtom } from "@/lib/store/server-queue";
import { useAtom } from "jotai";
import { motion } from "motion/react";
import {
  Volume2,
  Music2,
  ListMusic,
  Clock,
  Activity,
  Shuffle,
} from "lucide-react";
import { ShuffleModePicker } from "@/components/shared/shuffle-mode-picker";
import {
  replayGainModeAtom,
  replayGainOffsetAtom,
  transcodingEnabledAtom,
  transcodingBitrateAtom,
  transcodingSeekModeAtom,
  clippingDetectionEnabledAtom,
  type ReplayGainMode,
  type SeekMode,
} from "@/lib/store/player";
import {
  applySearchTermsToQueueAtom,
  shuffleSettingsAtom,
} from "@/lib/store/ui";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function PlaybackSettings() {
  const [auto, setAuto] = useAtom(endlessAutoplayAtom);
  const [shuffle, setShuffle] = useAtom(shuffleSettingsAtom);
  const [applySearchTermsToQueue, setApplySearchTermsToQueue] = useAtom(
    applySearchTermsToQueueAtom,
  );
  const [replayGainMode, setReplayGainMode] = useAtom(replayGainModeAtom);
  const [replayGainOffset, setReplayGainOffset] = useAtom(replayGainOffsetAtom);
  const [clippingDetectionEnabled, setClippingDetectionEnabled] = useAtom(
    clippingDetectionEnabledAtom,
  );
  const [transcodingEnabled, setTranscodingEnabled] = useAtom(
    transcodingEnabledAtom,
  );
  const [transcodingBitrate, setTranscodingBitrate] = useAtom(
    transcodingBitrateAtom,
  );
  const [transcodingSeekMode, setTranscodingSeekMode] = useAtom(
    transcodingSeekModeAtom,
  );
  return (
    <motion.div
      id="settings-playback"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.17 }}
      className="scroll-mt-32"
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Music2 className="w-5 h-5" />
            Playback
          </CardTitle>
          <CardDescription>Audio playback preferences</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <label htmlFor="endless-autoplay" className="font-medium">
                Endless autoplay
              </label>
              <p className="text-xs text-muted-foreground">
                Keep playing suggested songs after any queue ends. Repeat and
                sleep timers take priority.
              </p>
            </div>
            <Switch
              id="endless-autoplay"
              checked={auto}
              onCheckedChange={setAuto}
            />
          </div>
          <Separator />
          {/* Queue search behavior */}
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <label
                htmlFor="queue-search"
                className="flex items-center gap-2 font-medium"
              >
                <ListMusic className="w-4 h-4" />
                Apply search terms to queues
              </label>
              <p className="text-xs text-muted-foreground">
                Queue only matching songs from filtered views. Turn off to
                search for a starting track while queueing the full view.
              </p>
            </div>
            <Switch
              id="queue-search"
              checked={applySearchTermsToQueue}
              onCheckedChange={setApplySearchTermsToQueue}
            />
          </div>

          <Separator />

          {/* Shuffle mode */}
          <div className="space-y-3">
            <div className="space-y-1">
              <h4 className="flex items-center gap-2 font-medium">
                <Shuffle className="w-4 h-4" />
                Shuffle mode
              </h4>
              <p className="text-xs text-muted-foreground">
                Used the next time you shuffle. In the player, hold or
                right-click the shuffle button to switch modes.
              </p>
            </div>
            <ShuffleModePicker settings={shuffle} onChange={setShuffle} />
          </div>

          <Separator />

          {/* Transcoding */}
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <label className="flex items-center gap-2 font-medium">
                <Activity className="w-4 h-4" />
                Audio Transcoding
              </label>
              <p className="text-xs text-muted-foreground">
                Convert to Opus for lower bandwidth and embedded ReplayGain
              </p>
            </div>
            <Switch
              checked={transcodingEnabled}
              onCheckedChange={setTranscodingEnabled}
            />
          </div>

          {/* Transcoding Bitrate - only show when transcoding is enabled */}
          {transcodingEnabled && (
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 font-medium">
                <Volume2 className="w-4 h-4" />
                Transcode Bitrate
              </label>
              <Select
                value={String(transcodingBitrate)}
                onValueChange={(v) => setTranscodingBitrate(Number(v))}
              >
                <SelectTrigger className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="64">64 kbps</SelectItem>
                  <SelectItem value="96">96 kbps</SelectItem>
                  <SelectItem value="128">128 kbps</SelectItem>
                  <SelectItem value="160">160 kbps</SelectItem>
                  <SelectItem value="192">192 kbps</SelectItem>
                  <SelectItem value="256">256 kbps</SelectItem>
                  <SelectItem value="320">320 kbps</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Seek Mode - only show when transcoding is enabled */}
          {transcodingEnabled && (
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <label className="flex items-center gap-2 font-medium">
                  <Clock className="w-4 h-4" />
                  Seek Mode
                </label>
                <p className="text-xs text-muted-foreground">
                  Accurate is slower but precise; Coarse is faster
                </p>
              </div>
              <Select
                value={transcodingSeekMode}
                onValueChange={(v: string) =>
                  setTranscodingSeekMode(v as SeekMode)
                }
              >
                <SelectTrigger className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="coarse">Coarse</SelectItem>
                  <SelectItem value="accurate">Accurate</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          <Separator />

          {/* ReplayGain Mode */}
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <label className="flex items-center gap-2 font-medium">
                <Activity className="w-4 h-4" />
                ReplayGain
              </label>
              <p className="text-xs text-muted-foreground">
                Normalize volume across tracks
              </p>
            </div>
            <Select
              value={replayGainMode}
              onValueChange={(v: string) =>
                setReplayGainMode(v as ReplayGainMode)
              }
            >
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="computed">Computed</SelectItem>
                <SelectItem value="original">Original Tags</SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* ReplayGain Offset - only show when ReplayGain is enabled */}
          {replayGainMode !== "disabled" && (
            <>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 font-medium">
                    <Volume2 className="w-4 h-4" />
                    ReplayGain Offset
                  </label>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {replayGainOffset >= 0 ? "+" : ""}
                    {replayGainOffset.toFixed(1)} dB
                  </span>
                </div>
                <Slider
                  value={[replayGainOffset]}
                  onValueChange={([v]) => setReplayGainOffset(v)}
                  min={-12}
                  max={12}
                  step={0.5}
                  className="w-full"
                />
                <p className="text-xs text-muted-foreground">
                  Adjust all tracks up or down from their computed gain
                </p>
              </div>

              <div className="flex items-center justify-between">
                <div className="space-y-1">
                  <label className="font-medium">Clipping Detection</label>
                  <p className="text-xs text-muted-foreground">
                    Show a warning when audio would clip at full volume
                  </p>
                </div>
                <Switch
                  checked={clippingDetectionEnabled}
                  onCheckedChange={setClippingDetectionEnabled}
                />
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </motion.div>
  );
}
