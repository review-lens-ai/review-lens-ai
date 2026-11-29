import { describe, expect, it } from "vitest";
import fixture from "../../../contracts/review_story_restaurant.json";
import { formatCounts, formatRating, quotesFor, storySlides, type ReviewStory } from "./story";

// Assigning the shared fixture to the type checks the two still agree.
// JSON gives status as a plain string; the backend contract test checks it is COMPLETED.
const story: ReviewStory = { ...fixture, status: "COMPLETED", error_code: null };

describe("storySlides", () => {
  it("starts with the headline, then what to keep doing, then phases biggest gap first", () => {
    const slides = storySlides(story.content);

    expect(slides.map((s) => (s.kind === "phase" ? s.phase.name : s.kind))).toEqual([
      "intro",
      "keep-doing",
      "Ordering",
      "The food",
      "Getting a table",
      "Service at the table",
      "Pickup and takeout",
    ]);
    expect(slides.flatMap((s) => (s.kind === "phase" ? [s.rank] : []))).toEqual([1, 2, 3, 4, 5]);
  });

  it("carries the overall numbers on the first slide", () => {
    expect(storySlides(story.content)[0]).toEqual({
      kind: "intro",
      headline: "Great pizza, let down at the counter",
      summary: story.content.summary,
      reviewCount: 42,
      averageRating: 3.67,
    });
  });

  it("has no keep-doing slide when there is no praise", () => {
    const kinds = storySlides({ ...story.content, keep_doing: [] }).map((s) => s.kind);

    expect(kinds).not.toContain("keep-doing");
  });
});

describe("quotesFor", () => {
  it("gives a finding's quotes in its own order", () => {
    const finding = story.content.phases[2].pain_points[0]; // Long wait for a table

    expect(quotesFor(story, finding).map((q) => q.rating)).toEqual([3, 2, 4]);
  });

  it("skips a cited review that is no longer in the dataset", () => {
    const finding = story.content.keep_doing[1]; // three quotes
    const missing = finding.review_ids[1];
    const withoutOne = { ...story, quotes: story.quotes.filter((q) => q.id !== missing) };

    expect(quotesFor(withoutOne, finding).map((q) => q.id)).toEqual([
      finding.review_ids[0],
      finding.review_ids[2],
    ]);
  });
});

describe("number formats", () => {
  it("shows an average to one decimal place", () => {
    expect(formatRating(2.56)).toBe("2.6 stars");
    expect(formatRating(5)).toBe("5.0 stars");
  });

  it("says so when nothing was rated", () => {
    expect(formatRating(null)).toBe("no ratings");
  });

  it("puts the three counts together", () => {
    expect(formatCounts({ mentions: 9, low_rated_mentions: 5, average_rating: 2.56 })).toBe(
      "9 mentions, 5 low-rated, 2.6 stars",
    );
    expect(formatCounts({ mentions: 1, low_rated_mentions: 0, average_rating: 4 })).toBe(
      "1 mention, 0 low-rated, 4.0 stars",
    );
  });
});
