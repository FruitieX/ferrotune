import { Link } from "react-router-dom";
import { Compass, Heart, AudioLines } from "lucide-react";

export const mixes = [
  {
    id: "discover",
    title: "Fresh finds",
    familiarity: 10,
    icon: Compass,
    description: "Mostly new to you",
  },
  {
    id: "blend",
    title: "Daily blend",
    familiarity: 50,
    icon: AudioLines,
    description: "A little of both",
  },
  {
    id: "familiar",
    title: "In rotation",
    familiarity: 90,
    icon: Heart,
    description: "More familiar songs",
  },
];

export function DailyMixes() {
  return (
    <section
      aria-label="Daily mixes"
      className="px-3 sm:px-4 lg:px-6 space-y-2"
    >
      <h2 className="text-xl font-semibold">Daily mixes</h2>
      <div className="grid gap-2 sm:grid-cols-3">
        {mixes.map(({ id, title, icon: Icon, description }) => (
          <Link
            key={id}
            to={"/radio/daily?id=" + id}
            className="flex items-center gap-3 rounded-xl bg-primary/10 hover:bg-primary/20 p-3"
          >
            <Icon className="size-6 text-primary" />
            <div>
              <div className="font-semibold">{title}</div>
              <div className="text-xs text-muted-foreground">{description}</div>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
