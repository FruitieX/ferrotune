import { MediaCard } from "./media-card";
import { VirtualizedHorizontalScroll } from "./virtualized-horizontal-scroll";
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

export function DailyMixes(props: {
  itemWidth: number;
  gap: number;
  paddingX: number;
}) {
  return (
    <VirtualizedHorizontalScroll
      {...props}
      items={mixes}
      getItemKey={(mix) => mix.id}
      renderItem={({ id, title, icon: Icon, description }) => (
        <MediaCard
          title={title}
          subtitle={description}
          titleIcon={<Icon className="size-4" />}
          coverType={
            id === "familiar"
              ? "favorites"
              : id === "blend"
                ? "playlist"
                : "discover"
          }
          href={"/radio/daily?id=" + id}
        />
      )}
    />
  );
}
