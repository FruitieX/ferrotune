import { useAtom } from "jotai";
import { useTheme } from "next-themes";
import { motion } from "motion/react";
import { Palette, Sun, Moon, Monitor, Activity, Rows3 } from "lucide-react";
import { useAccentColor } from "@/lib/hooks/use-preferences-sync";
import {
  ACCENT_PRESETS,
  type AccentColor,
  progressBarStyleAtom,
  progressTimeLabelVisibilityAtom,
  type ProgressTimeLabelVisibility,
  sidebarItemSizeAtom,
  type SidebarItemSize,
} from "@/lib/store/ui";
import { useEffect, useState } from "react";
import {
  parseCssColorToOklch,
  clampOklchToSliderRanges,
} from "@/lib/utils/color";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";

const progressTimeLabelVisibilityOptions = [
  { value: "always", label: "Always" },
  { value: "hover", label: "On hover" },
  { value: "never", label: "Never" },
] satisfies { value: ProgressTimeLabelVisibility; label: string }[];

export function AppearanceSettings() {
  const [progressBarStyle, setProgressBarStyle] = useAtom(progressBarStyleAtom);
  const [progressTimeLabelVisibility, setProgressTimeLabelVisibility] = useAtom(
    progressTimeLabelVisibilityAtom,
  );
  const [sidebarItemSize, setSidebarItemSize] = useAtom(sidebarItemSizeAtom);
  const { theme, setTheme } = useTheme();
  // Use the centralized accent color hook that syncs with server
  const {
    accentColor,
    customHue,
    customLightness,
    customChroma,
    setAccentColor,
    setCustomHue,
    setCustomLightness,
    setCustomChroma,
  } = useAccentColor();

  // Local state for OKLCH input to prevent cursor jumping while typing
  const [oklchInputValue, setOklchInputValue] = useState("");
  const [oklchInputFocused, setOklchInputFocused] = useState(false);

  // Compute display values: use preset values when a preset is active, custom values otherwise
  // This ensures sliders always show correct values even before the sync effect runs
  // Provide defaults to handle hydration edge cases
  const displayValues =
    accentColor === "custom"
      ? {
          hue: customHue ?? 45,
          lightness: customLightness ?? 0.65,
          chroma: customChroma ?? 0.18,
        }
      : (() => {
          const preset = ACCENT_PRESETS.find((p) => p.name === accentColor);
          return preset
            ? { hue: preset.hue, lightness: 0.65, chroma: 0.18 }
            : {
                hue: customHue ?? 45,
                lightness: customLightness ?? 0.65,
                chroma: customChroma ?? 0.18,
              };
        })();

  // Sync custom atom values to preset values when a preset is active
  // This keeps the atoms in sync for when user switches to custom mode
  useEffect(() => {
    if (accentColor !== "custom") {
      const preset = ACCENT_PRESETS.find((p) => p.name === accentColor);
      if (preset) {
        // Update local state only, don't trigger server sync
        setCustomHue(preset.hue);
        setCustomLightness(0.65);
        setCustomChroma(0.18);
      }
    }
  }, [accentColor, setCustomHue, setCustomLightness, setCustomChroma]);

  const handleAccentColorChange = (color: AccentColor) => {
    setAccentColor(color);
  };

  const handleCustomHueChange = (hue: number) => {
    setCustomHue(hue);
  };

  const handleCustomLightnessChange = (lightness: number) => {
    setCustomLightness(lightness);
  };

  const handleCustomChromaChange = (chroma: number) => {
    setCustomChroma(chroma);
  };

  return (
    <motion.div
      id="settings-appearance"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.3 }}
      className="scroll-mt-32"
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Palette className="w-5 h-5" />
            Appearance
          </CardTitle>
          <CardDescription>Customize the look and feel</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center justify-between">
            <label className="font-medium">Theme</label>
            <div className="flex gap-2">
              <Button
                variant={theme === "light" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("light")}
                className="gap-1.5"
              >
                <Sun className="w-4 h-4" />
                Light
              </Button>
              <Button
                variant={theme === "dark" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("dark")}
                className="gap-1.5"
              >
                <Moon className="w-4 h-4" />
                Dark
              </Button>
              <Button
                variant={theme === "system" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("system")}
                className="gap-1.5"
              >
                <Monitor className="w-4 h-4" />
                System
              </Button>
            </div>
          </div>

          <Separator />

          {/* Accent Color */}
          <div className="space-y-3">
            <div className="text-sm font-medium">Accent Color</div>
            <div className="flex flex-wrap gap-2">
              {ACCENT_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  onClick={() => handleAccentColorChange(preset.name)}
                  className={`w-10 h-10 rounded-full transition-all hover:scale-110 ${
                    accentColor === preset.name
                      ? "ring-2 ring-offset-2 ring-offset-background ring-foreground"
                      : ""
                  }`}
                  style={{
                    backgroundColor: `oklch(0.65 0.18 ${preset.hue})`,
                  }}
                  title={preset.label}
                />
              ))}
            </div>

            <Separator />

            {/* Custom Color */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="text-sm font-medium">Custom Color</Label>
                <Button
                  variant={accentColor === "custom" ? "default" : "outline"}
                  size="sm"
                  onClick={() => handleAccentColorChange("custom")}
                >
                  {accentColor === "custom" ? "Active" : "Use Custom"}
                </Button>
              </div>

              <div className="space-y-4">
                {/* Color preview swatch */}
                <div className="flex items-center gap-3">
                  <div
                    className="w-12 h-12 rounded-full shrink-0 border border-border"
                    style={{
                      backgroundColor: `oklch(${displayValues.lightness} ${displayValues.chroma} ${displayValues.hue})`,
                    }}
                  />
                  <input
                    type="text"
                    value={
                      oklchInputFocused
                        ? oklchInputValue
                        : `oklch(${displayValues.lightness.toFixed(2)} ${displayValues.chroma.toFixed(2)} ${Math.round(displayValues.hue)})`
                    }
                    placeholder="#ff5500, rgb(255,85,0), hsl(20,100%,50%)"
                    onFocus={(e) => {
                      setOklchInputFocused(true);
                      setOklchInputValue(e.target.value);
                    }}
                    onChange={(e) => {
                      setOklchInputValue(e.target.value);
                    }}
                    onBlur={(e) => {
                      setOklchInputFocused(false);
                      const parsed = parseCssColorToOklch(
                        e.target.value.trim(),
                      );
                      if (parsed) {
                        const clamped = clampOklchToSliderRanges(parsed);
                        handleCustomLightnessChange(clamped.l);
                        handleCustomChromaChange(clamped.c);
                        handleCustomHueChange(clamped.h);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.currentTarget.blur();
                      }
                    }}
                    className="flex-1 px-3 py-1.5 text-sm font-mono bg-muted border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>

                {/* Hue slider */}
                <div className="flex items-center gap-4">
                  <div className="w-16 shrink-0">
                    <span className="text-xs text-muted-foreground">Hue</span>
                  </div>
                  <Slider
                    value={[displayValues.hue]}
                    onValueChange={([v]) => handleCustomHueChange(v)}
                    min={0}
                    max={360}
                    step={1}
                    className="flex-1"
                    style={{
                      background: `linear-gradient(to right,
                            oklch(${displayValues.lightness} ${displayValues.chroma} 0),
                            oklch(${displayValues.lightness} ${displayValues.chroma} 60),
                            oklch(${displayValues.lightness} ${displayValues.chroma} 120),
                            oklch(${displayValues.lightness} ${displayValues.chroma} 180),
                            oklch(${displayValues.lightness} ${displayValues.chroma} 240),
                            oklch(${displayValues.lightness} ${displayValues.chroma} 300),
                            oklch(${displayValues.lightness} ${displayValues.chroma} 360)
                          )`,
                      borderRadius: "9999px",
                    }}
                  />
                  <span className="text-xs text-muted-foreground w-10 text-right">
                    {Math.round(displayValues.hue)}°
                  </span>
                </div>

                {/* Lightness slider */}
                <div className="flex items-center gap-4">
                  <div className="w-16 shrink-0">
                    <span className="text-xs text-muted-foreground">
                      Lightness
                    </span>
                  </div>
                  <Slider
                    value={[displayValues.lightness]}
                    onValueChange={([v]) => handleCustomLightnessChange(v)}
                    min={0.3}
                    max={0.9}
                    step={0.01}
                    className="flex-1"
                    style={{
                      background: `linear-gradient(to right,
                            oklch(0.3 ${displayValues.chroma} ${displayValues.hue}),
                            oklch(0.6 ${displayValues.chroma} ${displayValues.hue}),
                            oklch(0.9 ${displayValues.chroma} ${displayValues.hue})
                          )`,
                      borderRadius: "9999px",
                    }}
                  />
                  <span className="text-xs text-muted-foreground w-10 text-right">
                    {Math.round(displayValues.lightness * 100)}%
                  </span>
                </div>

                {/* Chroma slider */}
                <div className="flex items-center gap-4">
                  <div className="w-16 shrink-0">
                    <span className="text-xs text-muted-foreground">
                      Saturation
                    </span>
                  </div>
                  <Slider
                    value={[displayValues.chroma]}
                    onValueChange={([v]) => handleCustomChromaChange(v)}
                    min={0.01}
                    max={0.3}
                    step={0.01}
                    className="flex-1"
                    style={{
                      background: `linear-gradient(to right,
                            oklch(${displayValues.lightness} 0.01 ${displayValues.hue}),
                            oklch(${displayValues.lightness} 0.15 ${displayValues.hue}),
                            oklch(${displayValues.lightness} 0.3 ${displayValues.hue})
                          )`,
                      borderRadius: "9999px",
                    }}
                  />
                  <span className="text-xs text-muted-foreground w-10 text-right">
                    {Math.round(displayValues.chroma * 100)}%
                  </span>
                </div>
              </div>
            </div>
          </div>

          <Separator />

          {/* Sidebar Item Size */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label className="flex items-center gap-2 text-sm font-medium">
                <Rows3 className="w-4 h-4" />
                Sidebar Item Size
              </Label>
              <p className="text-xs text-muted-foreground">
                Adjust the density of playlist items in the sidebar
              </p>
            </div>
            <div className="flex gap-2">
              {(["small", "medium", "large"] as const).map((size) => (
                <Button
                  key={size}
                  variant={sidebarItemSize === size ? "default" : "outline"}
                  size="sm"
                  onClick={() => setSidebarItemSize(size as SidebarItemSize)}
                  className="capitalize"
                >
                  {size}
                </Button>
              ))}
            </div>
          </div>

          <Separator />

          {/* Progress Bar Style */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label className="text-sm font-medium">Progress Bar Style</Label>
              <p className="text-xs text-muted-foreground">
                Choose between waveform or simple progress bar
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                variant={
                  progressBarStyle === "waveform" ? "default" : "outline"
                }
                size="sm"
                onClick={() => setProgressBarStyle("waveform")}
                className="gap-1.5"
              >
                <Activity className="w-4 h-4" />
                Waveform
              </Button>
              <Button
                variant={progressBarStyle === "simple" ? "default" : "outline"}
                size="sm"
                onClick={() => setProgressBarStyle("simple")}
                className="gap-1.5"
              >
                <div className="w-4 h-0.5 bg-current rounded-full" />
                Simple
              </Button>
            </div>
          </div>

          <Separator />

          {/* Progress Time Label */}
          <div
            data-testid="progress-time-label-visibility-setting"
            className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="space-y-0.5">
              <Label className="text-sm font-medium">
                Current / total duration label
              </Label>
              <p className="text-xs text-muted-foreground">
                Choose when the timeline time label appears
              </p>
            </div>
            <div className="flex flex-wrap gap-2 sm:justify-end">
              {progressTimeLabelVisibilityOptions.map((option) => (
                <Button
                  key={option.value}
                  variant={
                    progressTimeLabelVisibility === option.value
                      ? "default"
                      : "outline"
                  }
                  size="sm"
                  onClick={() => setProgressTimeLabelVisibility(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
