// Review Story: the story the API returns, and the slides it becomes. The Story tab, the
// slide outline and the Markdown report all read the slides from storySlides(), so they
// show the same things in the same order with the same numbers.
//
// The types are the ones Orval generates from the API (backend/app/schemas/stories.py),
// under the names the slides and exports use.

import type {
  EvidenceReview,
  Finding,
  Phase,
  ReviewStoryJob as ApiReviewStoryJob,
  ReviewStoryResponse,
  StoryContent as ApiStoryContent,
} from "@/lib/generated/api";

export type StoryQuote = EvidenceReview;
// Counts come from SQL, never from the model. Low-rated means 1 to 2 stars.
type Counts = Pick<Finding, "mentions" | "low_rated_mentions" | "average_rating">;
export type StoryFinding = Finding;
export type StoryPhase = Phase; // position: order in the journey, 1 first
export type StoryContent = ApiStoryContent; // phases: biggest gap first
// One story generation. A story is made by a background job, like an ingestion run.
export type ReviewStoryJob = ApiReviewStoryJob;
// A finished story: only a completed job has content.
export type ReviewStory = ReviewStoryResponse;

export type StorySlide =
  | {
      kind: "intro";
      headline: string;
      summary: string;
      reviewCount: number;
      averageRating: number | null;
    }
  | { kind: "keep-doing"; findings: StoryFinding[] }
  // rank: 1 is the phase with the biggest gap.
  | { kind: "phase"; rank: number; phase: StoryPhase };

// The slides in the order they are shown: the headline, what to keep doing, then each
// phase, biggest gap first (the order the backend saved them in).
export function storySlides(content: StoryContent): StorySlide[] {
  const slides: StorySlide[] = [
    {
      kind: "intro",
      headline: content.headline,
      summary: content.summary,
      reviewCount: content.review_count,
      averageRating: content.average_rating,
    },
  ];
  if (content.keep_doing.length > 0) {
    slides.push({ kind: "keep-doing", findings: content.keep_doing });
  }
  content.phases.forEach((phase, index) => slides.push({ kind: "phase", rank: index + 1, phase }));
  return slides;
}

// The reviews a finding quotes, in its order. A cited review that is no longer in the
// target's dataset has no quote, and is skipped.
export function quotesFor(story: ReviewStory, finding: StoryFinding): StoryQuote[] {
  const byId = new Map(story.quotes.map((quote) => [quote.id, quote]));
  return finding.review_ids.flatMap((id) => byId.get(id) ?? []);
}

// One place for how a number looks, so slides, outline and report never disagree.
export function formatAverage(rating: number): string {
  return rating.toFixed(1);
}

export function formatRating(rating: number | null): string {
  return rating === null ? "no ratings" : `${formatAverage(rating)} stars`;
}

// One review's own rating, a whole number of stars.
export function formatStars(rating: number): string {
  return `${rating} ${rating === 1 ? "star" : "stars"}`;
}

export function formatCounts(counts: Counts): string {
  return (
    `${counts.mentions} ${counts.mentions === 1 ? "mention" : "mentions"}, ` +
    `${counts.low_rated_mentions} low-rated, ${formatRating(counts.average_rating)}`
  );
}

// The share of mentions that are low-rated, as a whole percent: the one number the slides
// work out themselves. null when nothing mentions it, since there is no share to show.
export function lowRatedPercent(counts: Counts): number | null {
  if (counts.mentions === 0) return null;
  return Math.round((counts.low_rated_mentions / counts.mentions) * 100);
}
