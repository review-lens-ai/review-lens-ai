"use client";

// The Story tab: the button that makes a Review Story, what is happening to it, and the
// slides once there is one. A story is a background job (docs/architecture/review-story.md),
// so the tab polls while it is being made and keeps the previous story on screen meanwhile.
import { useRef } from "react";
import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/app/_components/ui/alert";
import { Button } from "@/app/_components/ui/button";
import { errorMessage } from "@/lib/api";
import type { ReviewStoryJob } from "@/lib/generated/api";
import { isMaking, useLatestStory } from "@/lib/hooks/use-latest-story";
import { StoryFormatMenu } from "./story-format-menu";
import { StorySlides } from "./story-slides";

// Why a story failed, in the user's words, by the job's error code.
const FAILURE: Record<NonNullable<ReviewStoryJob["error_code"]>, string> = {
  MODEL_UNAVAILABLE: "The AI model could not be reached.",
  INVALID_MODEL_REPLY: "The AI model's answers did not pass our checks.",
  TIMEOUT: "It took too long.",
  UNEXPECTED: "Something went wrong on our side.",
};

export function StoryPanel({ targetId, targetName }: { targetId: string; targetName: string }) {
  const { story, job, stuck, loaded, loadFailed, generate, retry, starting, startError } =
    useLatestStory(targetId);
  const slidesRef = useRef<HTMLDivElement>(null);

  if (!loaded) {
    return <p className="text-sm text-muted-foreground">Loading the story…</p>;
  }
  if (loadFailed) {
    return (
      <Alert variant="destructive">
        <AlertTitle>The story could not be loaded</AlertTitle>
        <AlertDescription>Refresh the page to try again.</AlertDescription>
      </Alert>
    );
  }

  // A stuck job no longer counts as being made: the tab offers Generate again.
  const making = isMaking(job) && !stuck;
  const failed = job?.status === "FAILED" ? job : null;
  // One story per analysis per calendar month (UTC); a failed one does not count.
  const nextStory = story ? nextStoryDate(story.queued_at) : null;

  return (
    <section aria-labelledby="story-heading" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-prose">
          <h2 id="story-heading" className="text-lg font-semibold">
            Review Story
          </h2>
          <p className="text-sm text-muted-foreground">
            What guests praise, and where their visit goes wrong, from the saved reviews.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {story && (
            <StoryFormatMenu
              story={story}
              targetName={targetName}
              onShowSlides={() =>
                slidesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
              }
            />
          )}
          <Button
            onClick={generate}
            disabled={starting || making || nextStory !== null}
            variant={story ? "outline" : "default"}
          >
            {(starting || making) && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {generateLabel({ starting, making, nextStory, hasStory: story !== null })}
          </Button>
        </div>
      </div>

      {making && (
        <Alert>
          <Loader2Icon className="animate-spin" aria-hidden="true" />
          <AlertTitle>Making your story</AlertTitle>
          <AlertDescription>
            This takes a few minutes. You can exit this page.
          </AlertDescription>
        </Alert>
      )}

      {stuck && (
        <Alert variant="destructive">
          <AlertTitle>This is taking longer than expected</AlertTitle>
          <AlertDescription>
            The story may be stuck. Generate it again; this one will be stopped first.
          </AlertDescription>
        </Alert>
      )}

      {failed && !making && (
        <Alert variant="destructive">
          <AlertTitle>The story could not be made</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>
              {FAILURE[failed.error_code ?? "UNEXPECTED"]} It does not count toward this
              month&apos;s story.
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => retry(failed.id)}
              disabled={starting}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {startError && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(startError)}</AlertDescription>
        </Alert>
      )}

      {story ? (
        <div ref={slidesRef} className="flex justify-center">
          <StorySlides story={story} targetName={targetName} />
        </div>
      ) : (
        !making && (
          <div className="rounded-lg border border-dashed p-8 text-sm text-muted-foreground">
            No story yet. Generate one to see this analysis as a short slide deck: what to keep
            doing, then each part of the visit, biggest gap first.
          </div>
        )
      )}
    </section>
  );
}

function generateLabel({
  starting,
  making,
  nextStory,
  hasStory,
}: {
  starting: boolean;
  making: boolean;
  nextStory: Date | null;
  hasStory: boolean;
}): string {
  if (starting) return "Starting…";
  if (making) return "Generating…";
  if (nextStory) return `Next story ${formatDay(nextStory)}`;
  return hasStory ? "Generate a new story" : "Generate story";
}

// The 1st of the month after the one this story counts for, or null when that month is
// over and a new story can be made.
export function nextStoryDate(queuedAt: string, now: Date = new Date()): Date | null {
  const queued = new Date(queuedAt);
  const sameMonth =
    queued.getUTCFullYear() === now.getUTCFullYear() && queued.getUTCMonth() === now.getUTCMonth();
  return sameMonth ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) : null;
}

// e.g. "Dec 1". The month boundary is in UTC, so the day is shown in UTC too.
function formatDay(day: Date): string {
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}
