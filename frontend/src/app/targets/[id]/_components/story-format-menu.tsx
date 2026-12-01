"use client";

// Review Story issue 7: how to take the story. The recommended format first, then the
// in-app slides or a PowerPoint deck. The deck is built in the browser from the same story
// the slides show (lib/story-pptx.ts), so their numbers always match; the user can rename
// the file before it is saved.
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
  suggestedStoryFilename,
  type StoryMenuFormat,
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
  // Whether the deck is waiting for the user to confirm its name.
  const [saving, setSaving] = useState(false);
  // Set when a file could not be built, so the user is told instead of nothing happening.
  const [failed, setFailed] = useState(false);

  function onChoose(format: StoryMenuFormat) {
    setFailed(false);
    if (format === "slides") {
      setSaving(false);
      onShowSlides();
    } else {
      setSaving(true);
    }
  }

  async function onSave(typedName: string) {
    if (!story || !saving) return;
    try {
      saveFile(await storyPresentation(story, targetName), storyFilename(typedName, "pptx"));
      setSaving(false);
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
        <FilenameForm
          suggestedName={suggestedStoryFilename(targetName, "pptx")}
          onSave={(name) => void onSave(name)}
          onCancel={() => setSaving(false)}
        />
      )}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          The PowerPoint file could not be made. Please try again.
        </p>
      )}
    </>
  );
}
