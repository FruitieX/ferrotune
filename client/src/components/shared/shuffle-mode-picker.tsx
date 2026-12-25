import { useId, useState } from "react";
import { Slider } from "@/components/ui/slider";
import type { ShuffleMode, ShuffleSettings } from "@/lib/api/generated";
import { SHUFFLE_MODES } from "@/lib/utils/shuffle-modes";
import { cn } from "@/lib/utils";

interface ShuffleModePickerProps {
  settings: ShuffleSettings;
  /** Called with the new settings; a slider reports once it is released. */
  onChange: (settings: ShuffleSettings) => void;
  /** Also called when the current mode is picked again. */
  onPick?: (mode: ShuffleMode) => void;
}

/** The shuffle modes with their descriptions and the chosen mode's settings. */
export function ShuffleModePicker({
  settings,
  onChange,
  onPick,
}: ShuffleModePickerProps) {
  const group = useId();

  return (
    <div role="radiogroup" aria-label="Shuffle mode" className="space-y-1">
      {SHUFFLE_MODES.map(({ mode, label, description, icon: Icon }) => {
        const selected = settings.mode === mode;
        return (
          <div
            key={mode}
            className={cn(
              "rounded-lg transition-colors",
              selected ? "bg-accent" : "hover:bg-accent/50",
            )}
          >
            <label className="flex cursor-pointer items-start gap-3 rounded-lg p-3 has-focus-visible:ring-2 has-focus-visible:ring-ring">
              <input
                type="radio"
                name={group}
                value={mode}
                checked={selected}
                onChange={() => onChange({ ...settings, mode })}
                onClick={() => {
                  if (selected) onPick?.(mode);
                }}
                aria-label={label}
                aria-describedby={`${group}-${mode}`}
                className="sr-only"
              />
              <Icon
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  selected ? "text-primary" : "text-muted-foreground",
                )}
              />
              <span className="min-w-0 space-y-0.5">
                <span
                  className={cn(
                    "block text-sm font-medium",
                    selected && "text-primary",
                  )}
                >
                  {label}
                </span>
                <span
                  id={`${group}-${mode}`}
                  className="block text-xs text-muted-foreground"
                >
                  {description}
                </span>
              </span>
            </label>
            {selected && mode === "rediscover" && (
              <ModeSettings>
                <ModeSlider
                  label="Strength"
                  value={settings.rediscoverStrength}
                  min={10}
                  max={100}
                  step={10}
                  format={(value) => `${value}%`}
                  hint="Higher sticks closer to longest unheard first."
                  onCommit={(rediscoverStrength) =>
                    onChange({ ...settings, rediscoverStrength })
                  }
                />
              </ModeSettings>
            )}
            {selected && mode === "drift" && (
              <ModeSettings>
                <ModeSlider
                  label="Looseness"
                  value={settings.driftLooseness}
                  min={0}
                  max={50}
                  step={5}
                  format={(value) =>
                    value === 0 ? "In order" : `Up to ${value} places`
                  }
                  hint="How far songs move from their place in the list."
                  onCommit={(driftLooseness) =>
                    onChange({ ...settings, driftLooseness })
                  }
                />
                <ModeSlider
                  label="Detours"
                  value={settings.driftDetours}
                  min={0}
                  max={50}
                  step={5}
                  format={(value) =>
                    value === 0 ? "None" : `${value}% of songs`
                  }
                  hint="Songs picked from anywhere in the list."
                  onCommit={(driftDetours) =>
                    onChange({ ...settings, driftDetours })
                  }
                />
              </ModeSettings>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ModeSettings({ children }: { children: React.ReactNode }) {
  return <div className="space-y-4 px-3 pt-1 pb-4 pl-10">{children}</div>;
}

interface ModeSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  hint: string;
  onCommit: (value: number) => void;
}

function ModeSlider({
  label,
  value,
  min,
  max,
  step,
  format,
  hint,
  onCommit,
}: ModeSliderProps) {
  const [dragged, setDragged] = useState<number | null>(null);
  const shown = dragged ?? value;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">
          {format(shown)}
        </span>
      </div>
      <Slider
        aria-label={label}
        value={[shown]}
        min={min}
        max={max}
        step={step}
        onValueChange={([next]) => setDragged(next)}
        onValueCommit={([next]) => {
          setDragged(null);
          onCommit(next);
        }}
      />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
