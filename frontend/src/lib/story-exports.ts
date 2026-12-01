// Review Story formats: the in-app slides, a slide outline, or a technical report. The
// outline and report are built here from the same story the slides show, using the same
// slide order (storySlides) and number formats (formatCounts), so all three agree.
import { safeFilename } from "@/lib/filenames";
import { formatReviewDate } from "@/lib/reviews";
import {
  formatCounts,
  formatRating,
  formatStars,
  quotesFor,
  storySlides,
  type ReviewStory,
  type StoryFinding,
  type StoryQuote,
  type StorySlide,
} from "@/lib/story";

export type StoryFormat = "slides" | "pptx" | "outline" | "report";

export const STORY_FORMAT_LABELS: Record<StoryFormat, string> = {
  slides: "In-app slides",
  pptx: "PowerPoint (.pptx)",
  outline: "Slide outline (Markdown)",
  report: "Technical report (Markdown)",
};

// What the Story format menu offers: the story as it is meant to be seen, and a PowerPoint
// deck for taking it somewhere else. The Markdown files below are not in this menu.
export type StoryMenuFormat = Extract<StoryFormat, "slides" | "pptx">;

export const RECOMMENDED_FORMAT: StoryMenuFormat = "slides";

// The menu's order: the recommended format first, then the others.
export const STORY_FORMATS: StoryMenuFormat[] = [RECOMMENDED_FORMAT, "pptx"];

export type StoryFileFormat = Exclude<StoryFormat, "slides">;

// The two files written as Markdown here; the PowerPoint deck is built in story-pptx.ts.
export type StoryMarkdownFormat = Exclude<StoryFileFormat, "pptx">;

const FILE_SUFFIXES: Record<StoryFileFormat, string> = {
  pptx: "story slides",
  outline: "slide outline",
  report: "story report",
};

const FILE_EXTENSIONS: Record<StoryFileFormat, string> = {
  pptx: ".pptx",
  outline: ".md",
  report: ".md",
};

// The suggested name, e.g. "Joe's Pizza story report.md" or "Joe's Pizza story slides.pptx".
export function storyFilename(typed: string, format: StoryFileFormat): string {
  const extension = FILE_EXTENSIONS[format];
  return safeFilename(typed, extension, `${FILE_SUFFIXES[format].replace(" ", "-")}${extension}`);
}

export function suggestedStoryFilename(targetName: string, format: StoryFileFormat): string {
  return storyFilename(`${targetName} ${FILE_SUFFIXES[format]}`, format);
}

export function storyMarkdown(
  story: ReviewStory,
  targetName: string,
  format: StoryMarkdownFormat,
): string {
  const lines = format === "outline" ? outline(story, targetName) : report(story, targetName);
  return `${lines.join("\n")}\n`;
}

// One section per slide, in slide order: what a presenter needs to build the deck.
function outline(story: ReviewStory, targetName: string): string[] {
  const lines = [`# ${inline(targetName)}: Review Story slide outline`, "", generated(story)];
  storySlides(story.content).forEach((slide, index) => {
    lines.push("", `## Slide ${index + 1}: ${slideTitle(slide)}`);
    if (slide.kind === "intro") {
      lines.push(`- ${paragraph(slide.summary)}`, `- ${overall(slide)}`);
    } else if (slide.kind === "keep-doing") {
      for (const finding of slide.findings) lines.push(...outlineFinding(story, finding));
    } else {
      lines.push(`- ${paragraph(slide.phase.narration)}`, `- ${formatCounts(slide.phase)}`);
      for (const finding of slide.phase.pain_points) lines.push(...outlineFinding(story, finding));
    }
  });
  return lines;
}

function outlineFinding(story: ReviewStory, finding: StoryFinding): string[] {
  const quote = quotesFor(story, finding)[0];
  const lines = [`- **${strong(finding.label)}**: ${formatCounts(finding)}`];
  if (quote) lines.push(`  - "${inline(quote.review_text)}" (${formatStars(quote.rating)})`);
  return lines;
}

// The same slides written out in full, with every quote and how the numbers were made.
function report(story: ReviewStory, targetName: string): string[] {
  const lines = [`# ${inline(targetName)}: Review Story`, "", generated(story)];
  for (const slide of storySlides(story.content)) {
    if (slide.kind === "intro") {
      lines.push("", "## Summary", "", `**${strong(slide.headline)}**`, "");
      lines.push(paragraph(slide.summary), "", overall(slide));
    } else if (slide.kind === "keep-doing") {
      lines.push("", "## Keep doing", "", ...findingTable(slide.findings));
      for (const finding of slide.findings) lines.push(...reportFinding(story, finding));
    } else {
      const { phase, rank } = slide;
      lines.push("", `## ${slideTitle(slide)}`, "", paragraph(phase.narration), "");
      lines.push(
        `- Journey step: ${phase.position}`,
        `- Gap rank: ${rank} of ${story.content.phases.length}`,
        `- ${formatCounts(phase)}`,
        `- Keywords searched: ${phase.keywords.map(code).join(", ")}`,
      );
      if (phase.pain_points.length > 0) {
        lines.push("", ...findingTable(phase.pain_points));
        for (const finding of phase.pain_points) lines.push(...reportFinding(story, finding));
      }
    }
  }
  lines.push(
    "",
    "## How these numbers were made",
    "",
    "- Every count is calculated from the saved reviews, not by the AI model.",
    "- A mention is a review that contains one of the keywords, matched by word stem, " +
      "so counts are approximate.",
    "- Low-rated means 1 or 2 stars.",
    "- Phases are ranked by low-rated mentions; the earlier journey step breaks a tie.",
    "- Quotes are the reviews' own text, read from the saved reviews.",
  );
  return lines;
}

function findingTable(findings: StoryFinding[]): string[] {
  return [
    "| Finding | Mentions | Low-rated (1-2 stars) | Average |",
    "|---|---:|---:|---:|",
    ...findings.map(
      (f) =>
        `| ${cell(f.label)} | ${f.mentions} | ${f.low_rated_mentions} | ` +
        `${formatRating(f.average_rating)} |`,
    ),
  ];
}

function reportFinding(story: ReviewStory, finding: StoryFinding): string[] {
  const lines = ["", `### ${inline(finding.label)}`, "", paragraph(finding.description)];
  for (const quote of quotesFor(story, finding)) {
    lines.push(
      "",
      `> ${paragraph(quote.review_text)}`,
      ">",
      `> ${formatStars(quote.rating)}${date(quote)}`,
    );
  }
  return lines;
}

function slideTitle(slide: StorySlide): string {
  if (slide.kind === "intro") return inline(slide.headline);
  if (slide.kind === "keep-doing") return "Keep doing";
  return `Biggest gap ${slide.rank}: ${inline(slide.phase.name)}`;
}

// Dates are saved in UTC and shown in the user's own time zone, as the app shows them.
function generated(story: ReviewStory): string {
  const count = story.content.review_count;
  return `Generated ${formatReviewDate(story.finished_at)} from ${count} ${count === 1 ? "review" : "reviews"}.`;
}

function overall(slide: Extract<StorySlide, { kind: "intro" }>): string {
  return `${slide.reviewCount} reviews, ${formatRating(slide.averageRating)} on average`;
}

function date(quote: StoryQuote): string {
  return quote.reviewed_at ? `, ${formatReviewDate(quote.reviewed_at)}` : "";
}

// Model and review text on one line, so a stray line break cannot start a new heading,
// list or quote.
function inline(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// Text that starts a line, or follows a "- " or "> ": also escape a leading "#", ">" or
// list marker, so it stays plain text. A number is only a list marker when a space
// follows its "." or ")" ("1. Slow", not "3.7 stars"), and it is escaped at the "." or
// ")", since a backslash before a digit is not an escape and would show.
function paragraph(text: string): string {
  return inline(text)
    .replace(/^([#>*+-])/, "\\$1")
    .replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2");
}

// Text inside **bold**: a "*" of its own would end the bold early.
function strong(text: string): string {
  return inline(text).replace(/\*/g, "\\*");
}

// A keyword as code. A backtick inside would end a single-backtick span, so such a
// keyword gets a double-backtick one.
function code(text: string): string {
  const value = inline(text);
  return value.includes("`") ? `\`\` ${value} \`\`` : `\`${value}\``;
}

function cell(text: string): string {
  return inline(text).replace(/\|/g, "\\|");
}
