"use client";

// Review Story issue 7: how to take the story. The recommended format first, then the
// in-app slides, a slide outline or a technical report. The two files are built in the
// browser from the same story the slides show (lib/story-exports.ts), so their numbers
// always match; the user can rename a file before it is saved.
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

  function onChoose(format: StoryFormat) {
    if (format === "slides") {
      setSaving(null);
      onShowSlides();
    } else {
      setSaving(format);
    }
  }

  function onSave(typedName: string) {
    if (!story || !saving) return;
    const markdown = storyMarkdown(story, targetName, saving);
    saveFile(new Blob([markdown], { type: "text/markdown" }), storyFilename(typedName, saving));
    setSaving(null);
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
          onSave={onSave}
          onCancel={() => setSaving(null)}
        />
      )}
    </>
  );
}
