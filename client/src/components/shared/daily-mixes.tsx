import { MediaCard } from "./media-card";
import { VirtualizedHorizontalScroll } from "./virtualized-horizontal-scroll";
import { mixes } from "@/lib/utils/daily-mixes";
export { mixes } from "@/lib/utils/daily-mixes";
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
