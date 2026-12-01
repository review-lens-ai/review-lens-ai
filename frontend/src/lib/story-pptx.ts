// The Review Story as a PowerPoint file, built in the browser from the same story the
// slides show. It uses the same slide order (storySlides) and number formats
// (formatCounts), so the deck, the in-app slides and the Markdown files all agree.
// The library is loaded when a deck is asked for, so pages that never export a story do
// not download it.
import {
  formatCounts,
  formatRating,
  formatStars,
  quotesFor,
  storySlides,
  type ReviewStory,
  type StoryFinding,
  type StorySlide,
} from "@/lib/story";

export const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

// 16:9, 13.33 x 7.5 inches.
const INK = "1F2937";
const MUTED = "6B7280";
const ACCENT = "B45309";
const FONT = "Calibri";
const LEFT = 0.6;
const WIDTH = 12.1;

type PptxSlide = {
  addText: (text: string | object[], options: object) => unknown;
  addNotes: (notes: string) => unknown;
};

export async function storyPresentation(story: ReviewStory, targetName: string): Promise<Blob> {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = `${oneLine(targetName)}: Review Story`;

  for (const slide of storySlides(story.content)) {
    const page = pptx.addSlide() as unknown as PptxSlide;
    if (slide.kind === "intro") introSlide(page, slide, targetName);
    else if (slide.kind === "keep-doing") findingsSlide(page, story, "Keep doing", slide.findings);
    else phaseSlide(page, story, slide);
  }

  const data = (await pptx.write({ outputType: "arraybuffer" })) as ArrayBuffer;
  return new Blob([data], { type: PPTX_MIME });
}

function introSlide(
  page: PptxSlide,
  slide: Extract<StorySlide, { kind: "intro" }>,
  targetName: string,
) {
  text(page, oneLine(targetName), { y: 0.7, h: 0.5, fontSize: 18, color: ACCENT, bold: true });
  text(page, oneLine(slide.headline), { y: 1.4, h: 1.8, fontSize: 40, bold: true });
  text(page, oneLine(slide.summary), { y: 3.5, h: 1.8, fontSize: 20, color: MUTED });
  const reviews = `${slide.reviewCount} ${slide.reviewCount === 1 ? "review" : "reviews"}`;
  text(page, `${reviews}, ${formatRating(slide.averageRating)} on average`, {
    y: 6.2,
    h: 0.5,
    fontSize: 16,
    color: MUTED,
  });
}

function findingsSlide(
  page: PptxSlide,
  story: ReviewStory,
  title: string,
  findings: StoryFinding[],
  intro: string[] = [],
) {
  text(page, title, { y: 0.4, h: 0.8, fontSize: 32, bold: true });
  let y = 1.3;
  for (const line of intro) {
    text(page, oneLine(line), { y, h: 0.7, fontSize: 18, color: MUTED });
    y += 0.8;
  }
  // One bullet per finding: its label in bold, then its numbers.
  if (findings.length > 0) {
    page.addText(
      findings.map((finding) => ({
        text: `${oneLine(finding.label)}: ${formatCounts(finding)}`,
        options: { bullet: true, breakLine: true },
      })),
      {
        x: LEFT,
        y,
        w: WIDTH,
        h: 2.6,
        fontFace: FONT,
        fontSize: 20,
        color: INK,
        valign: "top",
        fit: "shrink",
      },
    );
  }
  const quote = findings.flatMap((finding) => quotesFor(story, finding))[0];
  if (quote) {
    text(page, `“${oneLine(quote.review_text)}”  ${formatStars(quote.rating)}`, {
      y: 4.7,
      h: 2.2,
      fontSize: 18,
      italic: true,
      color: MUTED,
    });
  }
  page.addNotes(notes(story, findings));
}

function phaseSlide(
  page: PptxSlide,
  story: ReviewStory,
  slide: Extract<StorySlide, { kind: "phase" }>,
) {
  const { phase, rank } = slide;
  findingsSlide(page, story, `Biggest gap ${rank}: ${oneLine(phase.name)}`, phase.pain_points, [
    phase.narration,
    formatCounts(phase),
  ]);
}

// What the presenter can say: every quote behind the slide, in full.
function notes(story: ReviewStory, findings: StoryFinding[]): string {
  return findings
    .flatMap((finding) =>
      quotesFor(story, finding).map(
        (quote) =>
          `${oneLine(finding.label)}: “${oneLine(quote.review_text)}” (${formatStars(quote.rating)})`,
      ),
    )
    .join("\n");
}

function text(page: PptxSlide, value: string, options: Record<string, unknown>) {
  page.addText(value, {
    x: LEFT,
    w: WIDTH,
    fontFace: FONT,
    color: INK,
    valign: "top",
    fit: "shrink",
    ...options,
  });
}

// Model and review text on one line, so a stray line break cannot spill out of its box.
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
