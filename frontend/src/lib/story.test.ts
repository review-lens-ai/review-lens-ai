import { describe, expect, it } from "vitest";
import { STORY } from "@/test/factories";
import {
  formatCounts,
  formatRating,
  formatStars,
  lowRatedPercent,
  quotesFor,
  storySlides,
} from "./story";

// STORY is the contract's example story, typed as the generated ReviewStory, so the
// typecheck fails if the fixture and the API stop agreeing.
const story = STORY;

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

  it("shows one review's rating as whole stars", () => {
    expect(formatStars(1)).toBe("1 star");
    expect(formatStars(4)).toBe("4 stars");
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

describe("lowRatedPercent", () => {
  it("rounds the low-rated share of mentions to a whole percent", () => {
    const ordering = story.content.phases[0]; // 5 of 9 low-rated

    expect(lowRatedPercent(ordering)).toBe(56);
  });

  it("is 0 or 100 at the ends", () => {
    expect(lowRatedPercent({ mentions: 4, low_rated_mentions: 0, average_rating: 5 })).toBe(0);
    expect(lowRatedPercent({ mentions: 4, low_rated_mentions: 4, average_rating: 1 })).toBe(100);
  });

  it("has no share when nothing mentions it", () => {
    expect(lowRatedPercent({ mentions: 0, low_rated_mentions: 0, average_rating: null })).toBe(
      null,
    );
  });
});
