import { useAtom } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { Rows3, Plus, Trash2, ArrowUp, ArrowDown, Pencil } from "lucide-react";
import { accountKey, accountLabel, savedAccountsAtom } from "@/lib/store/auth";
import { getClient } from "@/lib/api/client";
import { homeTilesAtom, homeSectionsAtom } from "@/lib/store/ui";
import {
  createHomeTileConfig,
  getDefaultHomeTileAction,
  getHomeTileOption,
  getHomeTilePresentation,
  getSupportedHomeTileActions,
  HOME_TILE_OPTIONS,
  isHomeTileKind,
  normalizeHomeTiles,
  type HomeTileActionMode,
  type HomeTileConfig,
  type HomeTileKind,
} from "@/lib/utils/home-tiles";
import {
  createPlaylistHomeSectionConfig,
  getHomeSectionPresentation,
  getHomeSectionOption,
  getMostPlayedRecentlyDays,
  getTopAlbumsDays,
  normalizeHomeSections,
  type HomeSectionConfig,
} from "@/lib/utils/home-sections";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { mixes } from "@/lib/utils/daily-mixes";
import { viewsAtom } from "@/lib/store/saved-views";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Label } from "@/components/ui/label";
import { ForgottenFavoritesSettings } from "@/components/settings/forgotten-favorites-settings";
import {
  hapticDestructive,
  hapticSelection,
  hapticTap,
} from "@/lib/utils/haptic";

const homeTileActionOptions = [
  { value: "open", label: "Open" },
  { value: "play", label: "Play" },
  { value: "shuffle", label: "Shuffle" },
] satisfies { value: HomeTileActionMode; label: string }[];

export function HomeSettings({ isReady }: { isReady: boolean }) {
  const [views] = useAtom(viewsAtom);
  const songViews = views.filter(
    (v) => v.scope === "songs" || v.scope === "search",
  );

  const [savedAccounts] = useAtom(savedAccountsAtom);
  const [homeTiles, setHomeTiles] = useAtom(homeTilesAtom);
  const [homeSections, setHomeSections] = useAtom(homeSectionsAtom);
  const [tileDraft, setTileDraft] = useState<HomeTileConfig | null>(null);
  const [sectionDraft, setSectionDraft] = useState<HomeSectionConfig | null>(
    null,
  );
  const [editingHomeTileId, setEditingHomeTileId] = useState<string | null>(
    null,
  );
  const [editingHomeSectionId, setEditingHomeSectionId] = useState<
    string | null
  >(null);

  const normalizedHomeTiles = normalizeHomeTiles(homeTiles);
  const normalizedHomeSections = normalizeHomeSections(homeSections);
  const activeSections = normalizedHomeSections.filter((s) => s.enabled);
  const availableSections = normalizedHomeSections.filter((s) => !s.enabled);
  const editingHomeTile =
    tileDraft ??
    normalizedHomeTiles.find((tile) => tile.id === editingHomeTileId);
  const editingHomeSection =
    sectionDraft ??
    normalizedHomeSections.find(
      (section) => section.id === editingHomeSectionId,
    );

  const needsPlaylistChoices =
    isReady &&
    (editingHomeTile?.kind === "playlist" ||
      editingHomeSection?.kind === "playlistSongs");
  const { data: playlistFoldersData } = useQuery({
    queryKey: ["playlistFolders", "homeTiles"],
    queryFn: async () => {
      const client = getClient();
      if (!client) throw new Error("Not connected");
      return client.getPlaylistFoldersWithStructure();
    },
    enabled: needsPlaylistChoices,
  });

  const { data: smartPlaylists } = useQuery({
    queryKey: ["smartPlaylists", "homeTiles"],
    queryFn: async () => {
      const client = getClient();
      if (!client) throw new Error("Not connected");
      const response = await client.getSmartPlaylists();
      return response.smartPlaylists ?? [];
    },
    enabled: needsPlaylistChoices,
  });

  const playlistChoices = [
    ...(playlistFoldersData?.playlists ?? []).map((playlist) => ({
      value: `playlist:${playlist.id}`,
      id: playlist.id,
      name: playlist.name,
      type: "playlist" as const,
      label: playlist.name,
    })),
    ...(smartPlaylists ?? []).map((playlist) => ({
      value: `smartPlaylist:${playlist.id}`,
      id: playlist.id,
      name: playlist.name,
      type: "smartPlaylist" as const,
      label: `${playlist.name} (smart)`,
    })),
  ];

  const updateHomeTile = (tileId: string, patch: Partial<HomeTileConfig>) => {
    hapticSelection();
    if (tileDraft) return setTileDraft({ ...tileDraft, ...patch });
    setHomeTiles((current) =>
      normalizeHomeTiles(current).map((tile) =>
        tile.id === tileId ? { ...tile, ...patch } : tile,
      ),
    );
  };

  const updateHomeSection = (
    sectionId: string,
    patch: Partial<HomeSectionConfig>,
  ) => {
    hapticSelection();
    if (sectionDraft) return setSectionDraft({ ...sectionDraft, ...patch });
    setHomeSections((current) =>
      normalizeHomeSections(current).map((section) =>
        section.id === sectionId ? { ...section, ...patch } : section,
      ),
    );
  };

  const numberFromInput = (value: string) => Math.max(1, Number(value) || 1);

  const moveHomeTile = (tileId: string, direction: -1 | 1) => {
    hapticSelection();
    setHomeTiles((current) => {
      const next = [...normalizeHomeTiles(current)];
      const index = next.findIndex((tile) => tile.id === tileId);
      const targetIndex = index + direction;
      if (index < 0 || targetIndex < 0 || targetIndex >= next.length) {
        return current;
      }

      const [tile] = next.splice(index, 1);
      next.splice(targetIndex, 0, tile);
      return next;
    });
  };

  const moveHomeSection = (sectionId: string, direction: -1 | 1) => {
    hapticSelection();
    setHomeSections((current) => {
      const all = normalizeHomeSections(current);
      const next = all.filter((s) => s.enabled);
      const index = next.findIndex((section) => section.id === sectionId);
      const targetIndex = index + direction;
      if (index < 0 || targetIndex < 0 || targetIndex >= next.length) {
        return current;
      }

      const [section] = next.splice(index, 1);
      next.splice(targetIndex, 0, section);
      return [...next, ...all.filter((s) => !s.enabled)];
    });
  };

  const removeHomeTile = (tileId: string) => {
    hapticDestructive();
    setHomeTiles((current) => {
      const next = normalizeHomeTiles(current).filter(
        (tile) => tile.id !== tileId,
      );
      return normalizeHomeTiles(next);
    });
  };

  const addHomeTile = () => {
    if (!tileDraft) return;
    hapticTap();
    setHomeTiles((current) => [...normalizeHomeTiles(current), tileDraft]);
    setTileDraft(null);
  };

  const handleEditTileKindChange = (tile: HomeTileConfig, value: string) => {
    if (!isHomeTileKind(value)) {
      return;
    }

    const nextKind = value as HomeTileKind;
    updateHomeTile(tile.id, {
      kind: nextKind,
      action: getDefaultHomeTileAction(nextKind),
      mixId: undefined,
      savedView: undefined,
      playlistId: undefined,
      playlistName: undefined,
      playlistType: undefined,
      accountKey: undefined,
      accountLabel: undefined,
    });
  };

  const handleEditTilePlaylistChange = (
    tile: HomeTileConfig,
    value: string,
  ) => {
    const selectedPlaylist = playlistChoices.find(
      (playlist) => playlist.value === value,
    );
    if (!selectedPlaylist) {
      return;
    }

    updateHomeTile(tile.id, {
      playlistId: selectedPlaylist.id,
      playlistName: selectedPlaylist.name,
      playlistType: selectedPlaylist.type,
    });
  };

  const handleEditSectionPlaylistChange = (
    section: HomeSectionConfig,
    value: string,
  ) => {
    const selectedPlaylist = playlistChoices.find(
      (playlist) => playlist.value === value,
    );
    if (!selectedPlaylist) {
      return;
    }

    updateHomeSection(section.id, {
      playlistId: selectedPlaylist.id,
      playlistName: selectedPlaylist.name,
      playlistType: selectedPlaylist.type,
    });
  };

  const handleEditTileAccountChange = (tile: HomeTileConfig, value: string) => {
    const account = savedAccounts.find(
      (savedAccount) => accountKey(savedAccount) === value,
    );
    if (!account) {
      return;
    }

    updateHomeTile(tile.id, {
      accountKey: value,
      accountLabel: account.label || accountLabel(account),
    });
  };

  const addHomeSection = () => {
    hapticTap();
    if (!sectionDraft) return;
    const next = sectionDraft;
    setHomeSections((current) => [
      ...normalizeHomeSections(current).filter((s) => s.id !== next.id),
      next,
    ]);
    setSectionDraft(null);
  };

  const removeHomeSection = (sectionId: string) => {
    hapticDestructive();
    setHomeSections((current) =>
      normalizeHomeSections(current)
        .filter((s) => s.id !== sectionId || s.kind !== "playlistSongs")
        .map((s) => (s.id === sectionId ? { ...s, enabled: false } : s)),
    );
    if (editingHomeSectionId === sectionId) {
      setEditingHomeSectionId(null);
    }
  };

  const editingTileOption = editingHomeTile
    ? getHomeTileOption(editingHomeTile.kind)
    : undefined;
  const editingTilePresentation = editingHomeTile
    ? getHomeTilePresentation(editingHomeTile, {
        homeSections: normalizedHomeSections,
      })
    : undefined;
  const editingTilePlaylistValue =
    editingHomeTile?.playlistType && editingHomeTile.playlistId
      ? `${editingHomeTile.playlistType}:${editingHomeTile.playlistId}`
      : "";
  const editingSectionOption = editingHomeSection
    ? getHomeSectionOption(editingHomeSection.kind)
    : undefined;
  const editingSectionPresentation = editingHomeSection
    ? getHomeSectionPresentation(editingHomeSection)
    : undefined;
  const editingSectionPlaylistValue =
    editingHomeSection?.playlistType && editingHomeSection.playlistId
      ? `${editingHomeSection.playlistType}:${editingHomeSection.playlistId}`
      : "";

  return (
    <>
      {/* Home Tiles */}
      <motion.div
        id="settings-home"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.16 }}
        className="scroll-mt-32"
      >
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Rows3 className="w-5 h-5" />
              Home Tiles
            </CardTitle>
            <CardDescription>
              Choose the quick actions shown at the top of Home
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2">
              {normalizedHomeTiles.map((tile, index) => {
                const presentation = getHomeTilePresentation(tile, {
                  homeSections: normalizedHomeSections,
                });
                const TileIcon = presentation.icon;
                return (
                  <div
                    key={tile.id}
                    className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-lg bg-muted/30 p-2 sm:flex sm:items-center sm:gap-3 sm:p-3"
                  >
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background sm:h-10 sm:w-10 ${presentation.iconClassName}`}
                    >
                      <TileIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 overflow-hidden sm:flex-1">
                      <p className="truncate font-medium">
                        {presentation.label}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {presentation.subtitle}
                      </p>
                    </div>
                    <div className="col-span-2 flex min-w-0 items-center justify-end gap-1 sm:col-auto sm:shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Edit ${presentation.label}`}
                        onClick={() => {
                          hapticTap();
                          setEditingHomeTileId(tile.id);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Move ${presentation.label} up`}
                        onClick={() => moveHomeTile(tile.id, -1)}
                        disabled={index === 0}
                      >
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Move ${presentation.label} down`}
                        onClick={() => moveHomeTile(tile.id, 1)}
                        disabled={index === normalizedHomeTiles.length - 1}
                      >
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        aria-label={`Remove ${presentation.label}`}
                        onClick={() => removeHomeTile(tile.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            <Separator />

            <Button
              className="gap-2"
              onClick={() => {
                hapticTap();
                setTileDraft(createHomeTileConfig("forgottenFavorites"));
              }}
            >
              <Plus className="h-4 w-4" /> Add Tile
            </Button>
            <Dialog
              open={Boolean(editingHomeTile)}
              onOpenChange={(open) => {
                if (!open) {
                  setEditingHomeTileId(null);
                  setTileDraft(null);
                }
              }}
            >
              <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>
                    {tileDraft ? "Add Home Tile" : "Edit Home Tile"}
                  </DialogTitle>
                  <DialogDescription>
                    Choose what this tile points at and what it does when
                    pressed.
                  </DialogDescription>
                </DialogHeader>

                {editingHomeTile && editingTileOption ? (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <Label>Tile</Label>
                      <Select
                        value={editingHomeTile.kind}
                        onValueChange={(value) =>
                          handleEditTileKindChange(editingHomeTile, value)
                        }
                      >
                        <SelectTrigger
                          aria-label={tileDraft ? "Tile to add" : "Tile"}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {HOME_TILE_OPTIONS.map((option) => (
                            <SelectItem key={option.kind} value={option.kind}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {editingHomeTile.kind === "dailyMix" && (
                      <Select
                        value={editingHomeTile.mixId ?? "blend"}
                        onValueChange={(mixId) =>
                          updateHomeTile(editingHomeTile.id, { mixId })
                        }
                      >
                        <SelectTrigger aria-label="Daily mix">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {mixes.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.title}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {editingHomeTile.kind === "savedSearch" &&
                      (songViews.length ? (
                        <Select
                          value={String(
                            songViews.findIndex(
                              (v) =>
                                v.name === editingHomeTile.savedView?.name &&
                                v.scope === editingHomeTile.savedView.scope,
                            ),
                          )}
                          onValueChange={(i) =>
                            updateHomeTile(editingHomeTile.id, {
                              savedView: songViews[Number(i)],
                            })
                          }
                        >
                          <SelectTrigger aria-label="Saved song search">
                            <SelectValue>
                              {editingHomeTile.savedView?.name ??
                                "Choose a saved song search"}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {songViews.map((v, i) => (
                              <SelectItem key={i} value={String(i)}>
                                {v.name} ({v.scope})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <p>
                          {editingHomeTile.savedView?.name ??
                            "Save a search in Search or Library → Songs first."}
                        </p>
                      ))}
                    {getSupportedHomeTileActions(editingHomeTile.kind).length >
                    1 ? (
                      <div className="space-y-2">
                        <Label>Action</Label>
                        <Select
                          value={editingHomeTile.action ?? "open"}
                          onValueChange={(value) =>
                            updateHomeTile(editingHomeTile.id, {
                              action: value as HomeTileActionMode,
                            })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {homeTileActionOptions
                              .filter((option) =>
                                getSupportedHomeTileActions(
                                  editingHomeTile.kind,
                                ).includes(option.value),
                              )
                              .map((option) => (
                                <SelectItem
                                  key={option.value}
                                  value={option.value}
                                >
                                  {option.label}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}

                    {editingTileOption.requirement === "playlist" ? (
                      <div className="space-y-2">
                        <Label>Playlist</Label>
                        <Select
                          value={editingTilePlaylistValue || undefined}
                          onValueChange={(value) =>
                            handleEditTilePlaylistChange(editingHomeTile, value)
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Choose playlist" />
                          </SelectTrigger>
                          <SelectContent>
                            {playlistChoices.map((playlist) => (
                              <SelectItem
                                key={playlist.value}
                                value={playlist.value}
                              >
                                {playlist.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}

                    {editingTileOption.requirement === "account" ? (
                      <div className="space-y-2">
                        <Label>Account</Label>
                        <Select
                          value={editingHomeTile.accountKey}
                          onValueChange={(value) =>
                            handleEditTileAccountChange(editingHomeTile, value)
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Choose account" />
                          </SelectTrigger>
                          <SelectContent>
                            {savedAccounts.map((account) => {
                              const key = accountKey(account);
                              return (
                                <SelectItem key={key} value={key}>
                                  {account.label || accountLabel(account)}
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}

                    {editingTilePresentation?.isIncomplete ? (
                      <p className="text-sm text-muted-foreground">
                        Choose the missing setting before this tile can be used.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <DialogFooter>
                  {tileDraft ? (
                    <>
                      <DialogClose asChild>
                        <Button variant="outline">Cancel</Button>
                      </DialogClose>
                      <Button
                        disabled={editingTilePresentation?.isIncomplete}
                        onClick={addHomeTile}
                      >
                        Add Tile
                      </Button>
                    </>
                  ) : (
                    <DialogClose asChild>
                      <Button>Done</Button>
                    </DialogClose>
                  )}
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </CardContent>
        </Card>
      </motion.div>

      {/* Home Sections */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.18 }}
      >
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Rows3 className="w-5 h-5" />
              Home Sections
            </CardTitle>
            <CardDescription>
              Reorder Home rows and choose which ones are shown
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2">
              {activeSections.map((section, index) => {
                const presentation = getHomeSectionPresentation(section);
                const SectionIcon = presentation.icon;
                return (
                  <div
                    key={section.id}
                    className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-lg bg-muted/30 p-2 sm:flex sm:items-center sm:gap-3 sm:p-3"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground sm:h-10 sm:w-10">
                      <SectionIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 overflow-hidden sm:flex-1">
                      <p className="truncate font-medium">
                        {presentation.label}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {presentation.description}
                      </p>
                    </div>
                    <div className="col-span-2 flex min-w-0 items-center justify-end gap-1 sm:col-auto sm:shrink-0">
                      {presentation.hasSettings && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={`Edit ${presentation.label}`}
                          onClick={() => {
                            hapticTap();
                            setEditingHomeSectionId(section.id);
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Move ${presentation.label} up`}
                        onClick={() => moveHomeSection(section.id, -1)}
                        disabled={index === 0}
                      >
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Move ${presentation.label} down`}
                        onClick={() => moveHomeSection(section.id, 1)}
                        disabled={index === activeSections.length - 1}
                      >
                        <ArrowDown className="h-4 w-4" />
                      </Button>

                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        aria-label={`Remove ${presentation.label}`}
                        onClick={() => removeHomeSection(section.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            <Separator />

            <Button
              className="gap-2"
              onClick={() => {
                hapticTap();
                setSectionDraft(
                  availableSections[0]
                    ? { ...availableSections[0], enabled: true }
                    : createPlaylistHomeSectionConfig(),
                );
              }}
            >
              <Plus className="h-4 w-4" /> Add Section
            </Button>
            <Dialog
              open={Boolean(editingHomeSection)}
              onOpenChange={(open) => {
                if (!open) {
                  setEditingHomeSectionId(null);
                  setSectionDraft(null);
                }
              }}
            >
              <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>
                    {sectionDraft
                      ? "Add Home Section"
                      : (editingSectionPresentation?.label ??
                        editingSectionOption?.label ??
                        "Edit Home Section")}
                  </DialogTitle>
                  <DialogDescription>
                    Tune how this section chooses its items.
                  </DialogDescription>
                </DialogHeader>

                {editingHomeSection ? (
                  <div className="space-y-4">
                    {sectionDraft && (
                      <div className="space-y-2">
                        <Label>Section</Label>{" "}
                        <Select
                          value={
                            sectionDraft.kind === "playlistSongs"
                              ? "playlist"
                              : sectionDraft.id
                          }
                          onValueChange={(value) => {
                            const section = availableSections.find(
                              (s) => s.id === value,
                            );
                            setSectionDraft(
                              section
                                ? { ...section, enabled: true }
                                : createPlaylistHomeSectionConfig(),
                            );
                          }}
                        >
                          <SelectTrigger
                            className="min-w-40 flex-1"
                            aria-label="Section to add"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {availableSections.map((s) => (
                              <SelectItem key={s.id} value={s.id}>
                                {getHomeSectionPresentation(s).label}
                              </SelectItem>
                            ))}
                            <SelectItem value="playlist">
                              Playlist songs
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    {editingHomeSection.kind === "mostPlayedRecently" ? (
                      <div className="space-y-2">
                        <Label htmlFor="most-played-days">Days back</Label>
                        <Input
                          id="most-played-days"
                          type="number"
                          min={1}
                          value={getMostPlayedRecentlyDays(editingHomeSection)}
                          onChange={(event) =>
                            updateHomeSection(editingHomeSection.id, {
                              mostPlayedRecentlyDays: numberFromInput(
                                event.target.value,
                              ),
                            })
                          }
                        />
                      </div>
                    ) : null}

                    {editingHomeSection.kind === "topAlbums" ? (
                      <div className="space-y-2">
                        <Label htmlFor="top-albums-days">Days back</Label>
                        <Input
                          id="top-albums-days"
                          type="number"
                          min={1}
                          value={getTopAlbumsDays(editingHomeSection)}
                          onChange={(event) =>
                            updateHomeSection(editingHomeSection.id, {
                              topAlbumsDays: numberFromInput(
                                event.target.value,
                              ),
                            })
                          }
                        />
                      </div>
                    ) : null}

                    {editingHomeSection.kind === "playlistSongs" ? (
                      <div className="space-y-2">
                        <Label>Playlist</Label>
                        <Select
                          value={editingSectionPlaylistValue}
                          onValueChange={(value) =>
                            handleEditSectionPlaylistChange(
                              editingHomeSection,
                              value,
                            )
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Choose playlist" />
                          </SelectTrigger>
                          <SelectContent>
                            {playlistChoices.length > 0 ? (
                              playlistChoices.map((playlist) => (
                                <SelectItem
                                  key={playlist.value}
                                  value={playlist.value}
                                >
                                  {playlist.label}
                                </SelectItem>
                              ))
                            ) : (
                              <SelectItem value="no-playlists" disabled>
                                No playlists found
                              </SelectItem>
                            )}
                          </SelectContent>
                        </Select>
                        {!editingSectionPresentation?.isConfigured ? (
                          <p className="text-sm text-muted-foreground">
                            Choose the playlist before this section appears on
                            Home.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <DialogFooter>
                  {sectionDraft ? (
                    <>
                      <DialogClose asChild>
                        <Button variant="outline">Cancel</Button>
                      </DialogClose>
                      <Button
                        disabled={!editingSectionPresentation?.isConfigured}
                        onClick={addHomeSection}
                      >
                        Add Section
                      </Button>
                    </>
                  ) : (
                    <DialogClose asChild>
                      <Button>Done</Button>
                    </DialogClose>
                  )}
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {(activeSections.some((s) => s.kind === "forgottenFavorites") ||
              normalizedHomeTiles.some(
                (t) => t.kind === "forgottenFavorites",
              )) && <ForgottenFavoritesSettings />}
          </CardContent>
        </Card>
      </motion.div>
    </>
  );
}
