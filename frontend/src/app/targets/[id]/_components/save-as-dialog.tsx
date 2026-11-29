"use client";

// SaveAsButton (S3-003): copies the open analysis into a new, separate one with a new
// name, then opens the copy. The copy starts with the same reviews but no Q&A history
// (S3-BR-005, S3-BR-006). The backend checks the name (the same rules as creating a
// target). ui-ux-standards §5 (buttons), §6.2 (inline errors), §9 (feedback).
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CopyIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/app/_components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/app/_components/ui/dialog";
import { Input } from "@/app/_components/ui/input";
import { Label } from "@/app/_components/ui/label";
import { ApiError, errorMessage, isUnauthorized } from "@/lib/api";
import { getGetTargetQueryKey, getListTargetsQueryKey, useCopyTarget } from "@/lib/generated/api";
import type { Target } from "@/lib/targets";

// The backend's limit (MAX_NAME_LENGTH in backend/app/schemas/targets.py).
const MAX_NAME_LENGTH = 200;
const PREFIX = "Copy of ";

// "Copy of {name}", cut to fit, so the suggested name is never too long to save.
export function copyName(name: string): string {
  return PREFIX + name.slice(0, MAX_NAME_LENGTH - PREFIX.length).trimEnd();
}

// Why the last save failed. A 422 names the field; anything else is one message.
// A 401 redirects to sign in (QueryProvider), so it shows nothing here.
function saveError(error: Error | null): string | null {
  if (!error || isUnauthorized(error)) return null;
  if (error instanceof ApiError && error.code === "VALIDATION_ERROR") {
    return error.details.find((issue) => issue.field === "name")?.message ?? error.message;
  }
  return errorMessage(error);
}

export function SaveAsButton({ target }: { target: Target }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // Reloads the sidebar's list like useTargets().refresh, without subscribing to
  // it: this button mounts again after every rename, and a new subscription would
  // fetch the list again each time.
  const refreshSidebar = () =>
    queryClient.invalidateQueries({ queryKey: getListTargetsQueryKey() });
  const [open, setOpen] = useState(false);
  // What the user is typing: UI state, not server data.
  const [name, setName] = useState(() => copyName(target.name));
  const input = useRef<HTMLInputElement>(null);

  const copy = useCopyTarget({
    mutation: {
      // Stays "Saving…" until the sidebar lists the copy too.
      onSuccess: async (created) => {
        queryClient.setQueryData(getGetTargetQueryKey(created.id), created);
        await refreshSidebar();
        toast.success("Saved as a new analysis.");
        setOpen(false);
        router.push(`/targets/${created.id}`);
      },
      // §6.2: after a failed save, keyboard focus goes back to the field.
      onError: () => requestAnimationFrame(() => input.current?.focus()),
    },
  });
  const saving = copy.isPending;
  const error = useMemo(() => saveError(copy.error), [copy.error]);

  // Every time it opens, it starts again from the suggested name with no error.
  function onOpenChange(next: boolean) {
    if (saving) return;
    if (next) {
      copy.reset();
      setName(copyName(target.name));
    }
    setOpen(next);
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    copy.mutate({ targetId: target.id, data: { name } });
  }

  return (
    // The trigger opens the dialog, and Radix returns focus to it on close.
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          <CopyIcon aria-hidden="true" />
          Save As
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={!saving}
        // Focus the name with its text selected, so typing replaces the suggestion.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          input.current?.select();
        }}
      >
        <form onSubmit={onSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Save as a new analysis</DialogTitle>
            <DialogDescription>
              Makes a separate copy you can rename, refresh or delete without changing{" "}
              <span className="font-medium text-foreground">{target.name}</span>.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-2">
            <Label htmlFor="save-as-name">Name</Label>
            <Input
              ref={input}
              id="save-as-name"
              type="text"
              autoComplete="off"
              value={name}
              disabled={saving}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "save-as-name-error" : undefined}
            />
            {error && (
              <p
                id="save-as-name-error"
                role="alert"
                className="flex items-center gap-1 text-sm text-destructive"
              >
                <TriangleAlertIcon className="size-4 shrink-0" aria-hidden="true" />
                {error}
              </p>
            )}
          </div>

          <p className="flex gap-2 rounded-md border bg-muted/50 p-3 text-sm text-muted-foreground">
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              The copy starts with the same reviews. Q&amp;A history isn&apos;t copied, so the copy
              starts with no questions.
            </span>
          </p>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save copy"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
