"use client";

// S3-017, S3-018, S3-019: the header's Export menu. One button opens a list of the files:
// the target's reviews (CSV), its analysis (Markdown), and its latest Review Story as a
// slide outline or a report (Markdown). The file is made first, then the user can change
// its name before it is saved.
//
// The analysis files come from the backend. The story files are built in the browser from
// the latest story (lib/story-exports.ts), the same way the Story tab's format menu does,
// so both give the same file. The story is loaded only once the menu is opened.
import { useState } from "react";
import { ChevronDownIcon, DownloadIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/app/_components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/app/_components/ui/dropdown-menu";
import { errorMessage } from "@/lib/api";
import {
  cleanFilename,
  EXPORT_LABELS,
  fetchExport,
  saveFile,
  type ExportKind,
} from "@/lib/exports";
import { useGetLatestStory } from "@/lib/generated/api";
import {
  STORY_FORMAT_LABELS,
  storyFilename,
  storyMarkdown,
  suggestedStoryFilename,
  type StoryMarkdownFormat,
} from "@/lib/story-exports";
import { FilenameForm } from "./filename-form";

const EXPORT_KINDS: ExportKind[] = ["reviews", "analysis"];
const STORY_FILE_FORMATS: StoryMarkdownFormat[] = ["outline", "report"];

// A file that is made and waiting for the user to confirm its name.
type ReadyExport =
  | { kind: ExportKind; blob: Blob; filename: string }
  | { kind: StoryMarkdownFormat; blob: Blob; filename: string };

function isStoryFile(kind: ExportKind | StoryMarkdownFormat): kind is StoryMarkdownFormat {
  return (STORY_FILE_FORMATS as string[]).includes(kind);
}

export function ExportMenu({
  targetId,
  targetName,
  hasReviews,
}: {
  targetId: string;
  targetName: string;
  hasReviews: boolean;
}) {
  // True while a file is being fetched, so the button shows progress and the menu waits.
  const [exporting, setExporting] = useState(false);
  const [ready, setReady] = useState<ReadyExport | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The latest story, loaded the first time the menu opens (or already loaded by the
  // Story tab, which shares this query).
  const [menuOpened, setMenuOpened] = useState(false);
  const latest = useGetLatestStory(targetId, { query: { enabled: menuOpened } });
  const story = latest.data?.story ?? null;

  async function onChoose(kind: ExportKind) {
    setExporting(true);
    setReady(null);
    setFailure(null);
    try {
      const file = await fetchExport(targetId, kind);
      setReady({ kind, blob: file.blob, filename: file.filename });
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setExporting(false);
    }
  }

  function onChooseStory(format: StoryMarkdownFormat) {
    if (!story) return;
    setFailure(null);
    const markdown = storyMarkdown(story, targetName, format);
    setReady({
      kind: format,
      blob: new Blob([markdown], { type: "text/markdown" }),
      filename: suggestedStoryFilename(targetName, format),
    });
  }

  function onSave(typedName: string) {
    if (!ready) return;
    const filename = isStoryFile(ready.kind)
      ? storyFilename(typedName, ready.kind)
      : cleanFilename(typedName, ready.kind);
    saveFile(ready.blob, filename);
    setReady(null);
  }

  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && setMenuOpened(true)}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" disabled={exporting}>
            {exporting ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : (
              <DownloadIcon aria-hidden="true" />
            )}
            Export
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {EXPORT_KINDS.map((kind) => (
            <DropdownMenuItem
              key={kind}
              onSelect={() => onChoose(kind)}
              // A CSV of nothing is not useful; the Markdown still describes the analysis.
              disabled={kind === "reviews" && !hasReviews}
            >
              {EXPORT_LABELS[kind]}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {storyHeading(latest.isPending, latest.isError, story !== null)}
          </DropdownMenuLabel>
          {STORY_FILE_FORMATS.map((format) => (
            <DropdownMenuItem key={format} onSelect={() => onChooseStory(format)} disabled={!story}>
              {STORY_FORMAT_LABELS[format]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {ready && (
        // key: a newly fetched file starts from its own suggested name.
        <FilenameForm
          key={`${ready.kind}-${ready.filename}`}
          suggestedName={ready.filename}
          onSave={onSave}
          onCancel={() => setReady(null)}
        />
      )}
      {failure && (
        <p role="alert" className="w-full text-sm text-destructive">
          {failure}
        </p>
      )}
    </>
  );
}

// The heading over the story files, saying why they can't be chosen when they can't.
function storyHeading(loading: boolean, failed: boolean, hasStory: boolean): string {
  if (hasStory) return "Review Story";
  if (failed) return "Review Story: could not be loaded";
  if (loading) return "Review Story: loading…";
  return "Review Story: none yet";
}
