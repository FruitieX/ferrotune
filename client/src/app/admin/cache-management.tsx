import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { accountKey, serverConnectionAtom } from "@/lib/store/auth";
import { getClient } from "@/lib/api/client";
import { formatFileSize } from "@/lib/utils/format";

export function CacheManagement() {
  const [open, setOpen] = useState(false);
  const connection = useAtomValue(serverConnectionAtom);
  const queryKey = ["admin-cache", connection ? accountKey(connection) : null];
  const client = useQueryClient();
  const usage = useQuery({
    queryKey,
    queryFn: () => getClient()!.cacheUsage(),
    enabled: open && !!connection,
    refetchOnWindowFocus: false,
  });
  const clear = useMutation({
    mutationFn: (kind: "transcodes" | "artwork") =>
      getClient()!.clearCache(kind),
    onSuccess: (rows) => client.setQueryData(queryKey, rows),
  });
  const busy = usage.isFetching || clear.isPending;
  return (
    <section className="rounded-xl border p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Server cache</h2>
        <Button
          variant="outline"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide usage" : "Show usage"}
        </Button>
      </div>
      {open && (
        <>
          <p className="text-sm text-muted-foreground">
            Generated files are shared by all users. Clearing them keeps
            original music and artwork intact. The next request may take longer.
          </p>
          {usage.data?.map((row) => {
            const kind = row.kind;
            if (kind !== "transcodes" && kind !== "artwork") return null;
            const label = kind === "artwork" ? "Display artwork" : "Transcodes";
            return (
              <div
                key={kind}
                className="flex items-center justify-between flex-wrap gap-2 border-t pt-3"
              >
                <div>
                  <h3 className="font-medium">{label}</h3>
                  <p className="text-sm text-muted-foreground">
                    {formatFileSize(row.bytes)}
                    {row.limitBytes > 0 &&
                      ` of ${formatFileSize(row.limitBytes)}`}{" "}
                    · {row.files} files · {row.protected} protected
                  </p>
                  {row.removed > 0 && (
                    <p role="status">Removed {row.removed} files</p>
                  )}
                  {row.failures > 0 && (
                    <p role="alert">
                      {row.failures} deletions failed. Check server permissions
                      and refresh.
                    </p>
                  )}
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="outline"
                      disabled={busy || row.files <= row.protected}
                    >
                      Clear {label.toLowerCase()}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Clear {label.toLowerCase()}?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        Remove eligible files for all users. Active and
                        incomplete transcodes are protected.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction onClick={() => clear.mutate(kind)}>
                        Clear files
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            );
          })}
          {(usage.isError || clear.isError) && (
            <p role="alert">
              Cache operation failed. Refresh to check current usage.
            </p>
          )}
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() => {
              clear.reset();
              void usage.refetch();
            }}
          >
            {busy ? "Working…" : "Refresh usage"}
          </Button>
        </>
      )}
    </section>
  );
}
