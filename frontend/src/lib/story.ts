// Review Story: the story the API returns, and the slides it becomes. The Story tab, the
// slide outline and the Markdown report all read the slides from storySlides(), so they
// show the same things in the same order with the same numbers.
//
// The types mirror backend/app/schemas/stories.py (contract: docs/architecture/review-story.md).
// Once the story routes exist, Orval generates ReviewStoryResponse; use that type instead.

export type StoryQuote = {
  id: string;
  rating: number;
  review_text: string;
  reviewed_at: string | null;
};

// Counts come from SQL, never from the model. Low-rated means 1 to 2 stars.
type Counts = {
  mentions: number;
  low_rated_mentions: number;
  average_rating: number | null; // null when nothing mentions it
};

export type StoryFinding = Counts & {
  label: string;
  description: string;
  review_ids: string[];
};

export type StoryPhase = Counts & {
  position: number; // order in the journey, 1 first
  name: string;
  keywords: string[];
  narration: string;
  pain_points: StoryFinding[];
};

export type StoryContent = {
  schema_version: number;
  review_count: number;
  average_rating: number | null;
  headline: string;
  summary: string;
  keep_doing: StoryFinding[];
  phases: StoryPhase[]; // biggest gap first
};

// One story generation. A story is made by a background job, like an ingestion run.
export type ReviewStoryJob = {
  id: string;
  target_id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
  queued_at: string;
  started_at: string | null;
  finished_at: string | null;
  error_code: "MODEL_UNAVAILABLE" | "INVALID_MODEL_REPLY" | "TIMEOUT" | "UNEXPECTED" | null;
};

// A finished story: only a completed job has content.
export type ReviewStory = ReviewStoryJob & {
  status: "COMPLETED";
  finished_at: string;
  error_code: null;
  content: StoryContent;
  quotes: StoryQuote[];
};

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
export function formatRating(rating: number | null): string {
  return rating === null ? "no ratings" : `${rating.toFixed(1)} stars`;
}

export function formatCounts(counts: Counts): string {
  return (
    `${counts.mentions} ${counts.mentions === 1 ? "mention" : "mentions"}, ` +
    `${counts.low_rated_mentions} low-rated, ${formatRating(counts.average_rating)}`
  );
}
