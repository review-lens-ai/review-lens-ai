"use client";

// Review Story issue 7: how to take the story. The recommended format first, then the
// in-app slides, a PowerPoint deck, a slide outline or a technical report. The files are
// built in the browser from the same story the slides show (lib/story-exports.ts and
// lib/story-pptx.ts), so their numbers always match; the user can rename a file before
// it is saved.
import { useState } from "react";
import { ChevronDownIcon, PresentationIcon } from "lucide-react";
import { Badge } from "@/app/_components/ui/badge";
import { Button } from "@/app/_components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/app/_components/ui/dropdown-menu";
import { saveFile } from "@/lib/exports";
import type { ReviewStory } from "@/lib/story";
import {
  RECOMMENDED_FORMAT,
  STORY_FORMAT_LABELS,
  STORY_FORMATS,
  storyFilename,
  storyMarkdown,
  suggestedStoryFilename,
  type StoryFileFormat,
  type StoryFormat,
} from "@/lib/story-exports";
import { storyPresentation } from "@/lib/story-pptx";
import { FilenameForm } from "./filename-form";

export function StoryFormatMenu({
  story,
  targetName,
  onShowSlides,
}: {
  // null while there is no story yet (none generated, or not enough reviews).
  story: ReviewStory | null;
  targetName: string;
  onShowSlides: () => void;
}) {
  // The file format waiting for the user to confirm its name.
  const [saving, setSaving] = useState<StoryFileFormat | null>(null);
  // Set when a file could not be built, so the user is told instead of nothing happening.
  const [failed, setFailed] = useState(false);

  function onChoose(format: StoryFormat) {
    setFailed(false);
    if (format === "slides") {
      setSaving(null);
      onShowSlides();
    } else {
      setSaving(format);
    }
  }

  async function onSave(typedName: string) {
    if (!story || !saving) return;
    const format = saving;
    try {
      const blob =
        format === "pptx"
          ? await storyPresentation(story, targetName)
          : new Blob([storyMarkdown(story, targetName, format)], { type: "text/markdown" });
      saveFile(blob, storyFilename(typedName, format));
      setSaving(null);
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" disabled={!story}>
            <PresentationIcon aria-hidden="true" />
            Story format
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {STORY_FORMATS.map((format) => (
            <DropdownMenuItem key={format} onSelect={() => onChoose(format)}>
              {STORY_FORMAT_LABELS[format]}
              {format === RECOMMENDED_FORMAT && (
                <Badge variant="secondary" className="ml-auto">
                  Recommended
                </Badge>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {story && saving && (
        // key: switching format starts again from that format's suggested name.
        <FilenameForm
          key={saving}
          suggestedName={suggestedStoryFilename(targetName, saving)}
          onSave={(name) => void onSave(name)}
          onCancel={() => setSaving(null)}
        />
      )}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          The PowerPoint file could not be made. Try again, or save the slide outline instead.
        </p>
      )}
    </>
  );
}
