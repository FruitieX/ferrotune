import {
  AudioLines,
  Clock,
  HeartPlus,
  History,
  ListMusic,
  Play,
  Sparkles,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";

export const homeSectionHrefs = {
  continueListening: "/home/continue-listening",
  mostPlayedRecently: "/home/most-played-recently",
  mostLiked: "/home/most-liked",
  recentlyAdded: "/home/recently-added",
  forgottenFavorites: "/home/forgotten-favorites",
  discover: "/home/discover",
  similarTracks: "/home/similar-tracks",
};

export const REDISCOVER_SECTIONS = [
  {
    kind: "onThisDay",
    id: "on-this-day",
    label: "On this day",
    description: "Songs heard on this date in earlier years",
    icon: History,
  },
  {
    kind: "forgottenAlbums",
    id: "forgotten-albums",
    label: "Forgotten albums",
    description: "Albums last heard over 90 days ago",
    icon: Clock,
  },
  {
    kind: "hiddenGems",
    id: "hidden-gems",
    label: "Hidden gems",
    description: "Favorites and highly rated tracks with at most two plays",
    icon: HeartPlus,
  },
  {
    kind: "deepCuts",
    id: "deep-cuts",
    label: "Deep cuts",
    description: "Rarely played tracks from albums with a repeat favorite",
    icon: AudioLines,
  },
  {
    kind: "heavyRotation",
    id: "heavy-rotation",
    label: "Heavy rotation",
    description: "Tracks heard at least twice in the past week",
    icon: TrendingUp,
  },
  {
    kind: "rediscoverGenre",
    id: "rediscover-genre",
    label: "Rediscover a genre",
    description: "Songs from a genre last heard over a month ago",
    icon: Sparkles,
  },
  {
    kind: "finishAlbum",
    id: "finish-album",
    label: "Finish an album",
    description: "Continue a recently started album in track order",
    icon: Play,
  },
  {
    kind: "neverPlayed",
    id: "never-played",
    label: "Never played",
    description: "Unheard songs from your library",
    icon: Sparkles,
  },
] as const;
export type RediscoverKind = (typeof REDISCOVER_SECTIONS)[number]["kind"];
export function isRediscoverKind(kind: string): kind is RediscoverKind {
  return REDISCOVER_SECTIONS.some((s) => s.kind === kind);
}

export type HomeSectionKind =
  | RediscoverKind
  | "dailyMixes"
  | "continueListening"
  | "mostPlayedRecently"
  | "mostLiked"
  | "recentlyAdded"
  | "forgottenFavorites"
  | "discover"
  | "similarTracks"
  | "topAlbums"
  | "recentAlbums"
  | "playlistSongs";

export type HomeSectionPlaylistType = "playlist" | "smartPlaylist";

export interface HomeSectionConfig {
  id: string;
  kind: HomeSectionKind;
  enabled: boolean;
  mostPlayedRecentlyDays?: number;
  topAlbumsDays?: number;
  playlistId?: string;
  playlistName?: string;
  playlistType?: HomeSectionPlaylistType;
}

export interface HomeSectionOption {
  kind: HomeSectionKind;
  label: string;
  description: string;
  icon: LucideIcon;
  href?: string;
  hasSettings?: boolean;
}

export interface HomeSectionPresentation {
  label: string;
  description: string;
  icon: LucideIcon;
  href?: string;
  hasSettings?: boolean;
  isConfigured: boolean;
}

export const DEFAULT_MOST_PLAYED_RECENTLY_DAYS = 30;
export const DEFAULT_TOP_ALBUMS_DAYS = 90;

export const HOME_SECTION_OPTIONS: HomeSectionOption[] = [
  {
    kind: "continueListening",
    label: "Continue Listening",
    description: "Recent albums, playlists, and generated sources",
    icon: Play,
    href: homeSectionHrefs.continueListening,
  },
  {
    kind: "dailyMixes",
    label: "Daily mixes",
    description: "Fresh finds, Daily blend and In rotation",
    icon: AudioLines,
  },
  {
    kind: "mostPlayedRecently",
    label: "Most Played Recently",
    description: "Tracks played most in a chosen recent period",
    icon: TrendingUp,
    href: homeSectionHrefs.mostPlayedRecently,
    hasSettings: true,
  },
  {
    kind: "mostLiked",
    label: "Most Liked",
    description: "Tracks you've liked the most",
    icon: HeartPlus,
    href: homeSectionHrefs.mostLiked,
  },
  {
    kind: "recentlyAdded",
    label: "Recently Added",
    description: "Newly added albums",
    icon: Clock,
    href: homeSectionHrefs.recentlyAdded,
  },
  {
    kind: "forgottenFavorites",
    label: "Forgotten Favorites",
    description: "Older favorites worth revisiting",
    icon: History,
    href: homeSectionHrefs.forgottenFavorites,
  },
  {
    kind: "discover",
    label: "Discover Something New",
    description: "Random album discovery",
    icon: Sparkles,
    href: homeSectionHrefs.discover,
  },
  {
    kind: "similarTracks",
    label: "Similar To What You've Heard",
    description: "Tracks similar to your recent listening",
    icon: AudioLines,
    href: homeSectionHrefs.similarTracks,
  },
  {
    kind: "topAlbums",
    label: "Top Albums",
    description: "Albums played most in a chosen recent period",
    icon: TrendingUp,
    hasSettings: true,
  },
  {
    kind: "recentAlbums",
    label: "Recently Played Albums",
    description: "Albums ordered by last played time",
    icon: History,
  },
  ...REDISCOVER_SECTIONS.map((s) => ({
    ...s,
    href: "/home/rediscover/" + s.kind,
  })),
  {
    kind: "playlistSongs",
    label: "Playlist Songs",
    description: "Songs from a chosen playlist or smart playlist",
    icon: ListMusic,
    hasSettings: true,
  },
];

export const DEFAULT_HOME_SECTIONS: HomeSectionConfig[] = [
  { id: "continue-listening", kind: "continueListening", enabled: true },
  { id: "daily-mixes", kind: "dailyMixes", enabled: true },
  {
    id: "most-played-recently",
    kind: "mostPlayedRecently",
    enabled: true,
    mostPlayedRecentlyDays: DEFAULT_MOST_PLAYED_RECENTLY_DAYS,
  },
  { id: "most-liked", kind: "mostLiked", enabled: false },
  { id: "recently-added", kind: "recentlyAdded", enabled: true },
  {
    id: "forgotten-favorites",
    kind: "forgottenFavorites",
    enabled: false,
  },
  { id: "discover", kind: "discover", enabled: true },
  { id: "similar-tracks", kind: "similarTracks", enabled: true },
  {
    id: "top-albums",
    kind: "topAlbums",
    enabled: false,
    topAlbumsDays: DEFAULT_TOP_ALBUMS_DAYS,
  },
  { id: "recent-albums", kind: "recentAlbums", enabled: false },
  ...REDISCOVER_SECTIONS.map(({ id, kind }) => ({ id, kind, enabled: false })),
];

const homeSectionKinds: readonly string[] = HOME_SECTION_OPTIONS.map(
  (option) => option.kind,
);

export function isHomeSectionKind(value: string): value is HomeSectionKind {
  return homeSectionKinds.includes(value);
}

export function getHomeSectionOption(kind: HomeSectionKind): HomeSectionOption {
  return (
    HOME_SECTION_OPTIONS.find((option) => option.kind === kind) ??
    HOME_SECTION_OPTIONS[0]
  );
}

function getDefaultHomeSection(kind: HomeSectionKind): HomeSectionConfig {
  return (
    DEFAULT_HOME_SECTIONS.find((section) => section.kind === kind) ?? {
      id: kind,
      kind,
      enabled: false,
    }
  );
}

export function createPlaylistHomeSectionConfig(
  config: Partial<HomeSectionConfig> = {},
): HomeSectionConfig {
  return {
    id: `playlist-songs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: "playlistSongs",
    enabled: true,
    ...config,
  };
}

export function normalizeHomeSections(
  value: HomeSectionConfig[],
): HomeSectionConfig[] {
  const normalized = value
    .filter((section) => isHomeSectionKind(section.kind))
    .map((section) => ({
      ...getDefaultHomeSection(section.kind),
      ...section,
    }));
  const configuredKinds = new Set(normalized.map((section) => section.kind));

  return [
    ...normalized,
    ...DEFAULT_HOME_SECTIONS.filter(
      (section) => !configuredKinds.has(section.kind),
    ),
  ];
}

export function getEnabledHomeSections(
  value: HomeSectionConfig[],
): HomeSectionConfig[] {
  return normalizeHomeSections(value).filter((section) => section.enabled);
}

export function getMostPlayedRecentlyDays(section?: HomeSectionConfig): number {
  return Math.max(
    1,
    section?.mostPlayedRecentlyDays ?? DEFAULT_MOST_PLAYED_RECENTLY_DAYS,
  );
}

export function getTopAlbumsDays(section?: HomeSectionConfig): number {
  return Math.max(1, section?.topAlbumsDays ?? DEFAULT_TOP_ALBUMS_DAYS);
}

function getDaysAgoIso(days: number) {
  const since = new Date();
  since.setDate(since.getDate() - days);
  return { since: since.toISOString() };
}

export function getMostPlayedRecentlyFilters(
  days = DEFAULT_MOST_PLAYED_RECENTLY_DAYS,
) {
  return getDaysAgoIso(Math.max(1, days));
}

export function getTopAlbumsFilters(days = DEFAULT_TOP_ALBUMS_DAYS) {
  return getDaysAgoIso(Math.max(1, days));
}

export function getHomeSectionQueueFilters(
  kind: HomeSectionKind,
  section?: HomeSectionConfig,
): Record<string, unknown> | undefined {
  switch (kind) {
    case "mostPlayedRecently":
      return getMostPlayedRecentlyFilters(getMostPlayedRecentlyDays(section));
    default:
      return undefined;
  }
}

export function getHomeSectionHref(
  section: HomeSectionConfig,
  randomState?: {
    seed?: number;
    count?: number;
    excludeRecentDays?: number;
    seedSongId?: string;
  },
): string | undefined {
  if (section.kind === "playlistSongs") {
    if (!section.playlistId || !section.playlistType) {
      return undefined;
    }

    const encodedId = encodeURIComponent(section.playlistId);
    return section.playlistType === "smartPlaylist"
      ? `/playlists/smart?id=${encodedId}`
      : `/playlists/details?id=${encodedId}`;
  }

  const href = getHomeSectionOption(section.kind).href;
  if (!href) return undefined;

  const params = new URLSearchParams();

  if (section.kind === "mostPlayedRecently") {
    params.set("days", String(getMostPlayedRecentlyDays(section)));
  }

  if (
    (section.kind === "discover" ||
      section.kind === "forgottenFavorites" ||
      section.kind === "similarTracks") &&
    randomState?.seed !== undefined
  ) {
    params.set("seed", String(randomState.seed));
  }

  if (section.kind === "similarTracks") {
    if (randomState?.count !== undefined) {
      params.set("count", String(randomState.count));
    }
    if (randomState?.excludeRecentDays !== undefined) {
      params.set("excludeRecentDays", String(randomState.excludeRecentDays));
    }
    if (randomState?.seedSongId) {
      params.set("seedSongId", randomState.seedSongId);
    }
  }

  const query = params.toString();
  return query ? `${href}?${query}` : href;
}

export function getHomeSectionPresentation(
  section: HomeSectionConfig,
): HomeSectionPresentation {
  const option = getHomeSectionOption(section.kind);

  if (section.kind === "playlistSongs") {
    const isConfigured = Boolean(section.playlistId && section.playlistType);
    const isSmartPlaylist = section.playlistType === "smartPlaylist";

    return {
      label: section.playlistName || option.label,
      description: isConfigured
        ? isSmartPlaylist
          ? "Smart playlist songs"
          : "Playlist songs"
        : "Choose a playlist or smart playlist",
      icon: isSmartPlaylist ? Sparkles : ListMusic,
      href: getHomeSectionHref(section),
      hasSettings: true,
      isConfigured,
    };
  }

  return {
    label: option.label,
    description: option.description,
    icon: option.icon,
    href: getHomeSectionHref(section),
    hasSettings: option.hasSettings,
    isConfigured: true,
  };
}
