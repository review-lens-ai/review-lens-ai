import { describe, expect, it } from "vitest";
import fixture from "../../../contracts/review_story_restaurant.json";
import { formatReviewDate } from "./reviews";
import { formatCounts, storySlides, type ReviewStory } from "./story";
import {
  RECOMMENDED_FORMAT,
  STORY_FORMATS,
  storyFilename,
  storyMarkdown,
  suggestedStoryFilename,
  type StoryFileFormat,
} from "./story-exports";

// JSON gives status as a plain string; the backend contract test checks it is COMPLETED.
const story: ReviewStory = { ...fixture, status: "COMPLETED", error_code: null };
const TARGET = "Joe's Pizza";
const FILE_FORMATS: StoryFileFormat[] = ["outline", "report"];

describe("STORY_FORMATS", () => {
  it("lists the recommended format first, then every other format once", () => {
    expect(STORY_FORMATS[0]).toBe(RECOMMENDED_FORMAT);
    expect([...STORY_FORMATS].sort()).toEqual(["outline", "report", "slides"]);
  });
});

describe.each(FILE_FORMATS)("the %s", (format) => {
  const markdown = storyMarkdown(story, TARGET, format);

  // Issue 7 is done when the files carry the same numbers as the slides.
  it("has the same numbers as every slide", () => {
    for (const slide of storySlides(story.content)) {
      if (slide.kind === "intro") {
        expect(markdown).toContain("42 reviews, 3.7 stars on average");
      } else if (slide.kind === "keep-doing") {
        for (const f of slide.findings) expect(markdown).toContain(f.label);
      } else {
        expect(markdown).toContain(formatCounts(slide.phase));
        for (const f of slide.phase.pain_points) expect(markdown).toContain(f.label);
      }
    }
  });

  it("puts the phases in slide order, biggest gap first", () => {
    const titles = story.content.phases.map((p, i) => `Biggest gap ${i + 1}: ${p.name}`);
    const positions = titles.map((title) => markdown.indexOf(title));

    expect(positions.every((p) => p > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("names the target and when the story was made, in the user's time zone", () => {
    expect(markdown).toMatch(/^# Joe's Pizza: Review Story/);
    expect(markdown).toContain(`Generated ${formatReviewDate(story.finished_at)} from 42 reviews.`);
  });

  it("quotes real review text and leaves out a review that is gone", () => {
    const gone = story.quotes.find((q) => q.review_text.startsWith("Our order was wrong twice"))!;
    const without = storyMarkdown(
      { ...story, quotes: story.quotes.filter((q) => q.id !== gone.id) },
      TARGET,
      format,
    );

    expect(markdown).toContain(gone.review_text);
    expect(without).not.toContain(gone.review_text);
    expect(without).toContain("Wrong orders"); // the finding itself stays
  });

  it("keeps model text from breaking the Markdown", () => {
    const content = structuredClone(story.content);
    content.phases[0].narration = "# Not a heading\nand a second line";
    content.phases[0].pain_points[0].label = "Wrong | orders";
    const broken = storyMarkdown({ ...story, content }, TARGET, format);

    expect(broken).not.toMatch(/^(- |> )?# Not a heading/m);
    expect(broken).not.toContain("\nand a second line");
  });

  it("escapes text that starts a bullet or quote, without a visible backslash", () => {
    const content = structuredClone(story.content);
    content.summary = "1. Ordering is slow";
    content.phases[0].narration = "3.7 stars overall, but the wait is long.";
    content.phases[0].pain_points[0].label = "Orders **always** wrong";
    content.headline = "Great **pizza**";
    content.phases[0].keywords = ["wrong `order`"];
    const quotes = story.quotes.map((q) => ({ ...q, review_text: `# WORST ${q.review_text}` }));
    const escaped = storyMarkdown({ ...story, content, quotes }, TARGET, format);

    // A number with "." is escaped at the ".", so nothing shows; a bare one is left alone.
    expect(escaped).toContain("1\\. Ordering is slow");
    expect(escaped).toContain("3.7 stars overall");
    expect(escaped).not.toContain("\\3");
    expect(escaped).not.toMatch(/^(- |> )?# WORST/m);
    if (format === "outline") expect(escaped).toContain("**Orders \\*\\*always\\*\\* wrong**");
    if (format === "report") {
      expect(escaped).toContain("**Great \\*\\*pizza\\*\\***");
      expect(escaped).toContain("`` wrong `order` ``");
    }
  });
});

describe("the outline", () => {
  const outline = storyMarkdown(story, TARGET, "outline");

  it("has one section per slide", () => {
    const slideCount = storySlides(story.content).length;

    expect(outline.match(/^## Slide \d+:/gm)).toHaveLength(slideCount);
    expect(outline).toContain("## Slide 1: Great pizza, let down at the counter");
    expect(outline).toContain("## Slide 2: Keep doing");
    expect(outline).toContain("## Slide 3: Biggest gap 1: Ordering");
  });

  it("gives each finding its first quote with its stars", () => {
    expect(outline).toContain(
      '- **Wrong orders**: 4 mentions, 3 low-rated, 1.8 stars\n  - "Our order was wrong twice',
    );
  });
});

describe("the report", () => {
  const report = storyMarkdown(story, TARGET, "report");

  it("tabulates each phase's findings", () => {
    expect(report).toContain("| Wrong orders | 4 | 3 | 1.8 stars |");
    expect(report).toContain("| Crispy crust, fresh sauce | 12 | 0 | 4.8 stars |");
  });

  it("shows the journey step, gap rank and keywords of each phase", () => {
    expect(report).toContain("- Journey step: 2\n- Gap rank: 1 of 5");
    expect(report).toContain("- Keywords searched: `order`, `cashier`, `counter`, `manager`");
  });

  it("quotes every cited review with its stars and date, in the user's time zone", () => {
    const quote = story.quotes.find((q) => q.review_text.startsWith("Our order was wrong twice"))!;
    expect(report).toContain(
      "> Our order was wrong twice and the manager didn't seem to care. Won't be back.\n>\n" +
        `> 1 star, ${formatReviewDate(quote.reviewed_at!)}`,
    );
  });

  it("says how the numbers were made", () => {
    expect(report).toContain("## How these numbers were made");
    expect(report).toContain("Low-rated means 1 or 2 stars.");
  });

  it("escapes a table cell's pipe", () => {
    const content = structuredClone(story.content);
    content.keep_doing[0].label = "Crust | sauce";

    expect(storyMarkdown({ ...story, content }, TARGET, "report")).toContain("| Crust \\| sauce |");
  });
});

describe("story file names", () => {
  it("suggests a name from the target", () => {
    expect(suggestedStoryFilename(TARGET, "report")).toBe("Joe's Pizza story report.md");
    expect(suggestedStoryFilename(TARGET, "outline")).toBe("Joe's Pizza slide outline.md");
  });

  it("cleans what the user typed, and falls back when nothing is left", () => {
    expect(storyFilename("q4/review", "report")).toBe("q4-review.md");
    expect(storyFilename("  ", "outline")).toBe("slide-outline.md");
  });
});
