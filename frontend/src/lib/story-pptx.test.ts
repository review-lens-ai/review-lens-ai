// The PowerPoint file is a zip of XML parts. These tests open the real file the code
// builds and read the text of its slides and speaker notes, so they check what
// PowerPoint will show, not how it was made.
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { STORY } from "@/test/factories";
import { formatCounts, formatRating, quotesFor, storySlides, type ReviewStory } from "./story";
import { PPTX_MIME, storyPresentation } from "./story-pptx";

const TARGET = "Joe's Pizza";

async function open(story: ReviewStory) {
  const blob = await storyPresentation(story, TARGET);
  const zip = await JSZip.loadAsync(await new Response(blob).arrayBuffer());
  return { blob, zip };
}

// The words in one XML part, as PowerPoint shows them.
function words(xml: string): string {
  return xml
    .replace(/<\/a:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

async function slideText(zip: JSZip, position: number): Promise<string> {
  return words(await zip.file(`ppt/slides/slide${position}.xml`)!.async("string"));
}

async function notesText(zip: JSZip, position: number): Promise<string> {
  const part = zip.file(`ppt/notesSlides/notesSlide${position}.xml`);
  return part ? words(await part.async("string")) : "";
}

describe("storyPresentation", () => {
  it("is a PowerPoint file with one slide for every slide of the story", async () => {
    const { blob, zip } = await open(STORY);

    expect(blob.type).toBe(PPTX_MIME);
    const slides = Object.keys(zip.files).filter((name) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(name),
    );
    expect(slides).toHaveLength(storySlides(STORY.content).length);
  });

  it("opens on the place, the headline, the summary and the overall rating", async () => {
    const { zip } = await open(STORY);
    const intro = await slideText(zip, 1);

    expect(intro).toContain(TARGET);
    expect(intro).toContain(STORY.content.headline);
    expect(intro).toContain(STORY.content.summary);
    const [first] = storySlides(STORY.content);
    if (first.kind !== "intro") throw new Error("the story should open on its intro");
    expect(intro).toContain(
      `${first.reviewCount} reviews, ${formatRating(first.averageRating)} on average`,
    );
  });

  it("has the same numbers as the in-app slides, in the same order", async () => {
    const { zip } = await open(STORY);
    const slides = storySlides(STORY.content);

    for (const [index, slide] of slides.entries()) {
      const text = await slideText(zip, index + 1);
      if (slide.kind === "keep-doing") {
        expect(text).toContain("Keep doing");
        for (const finding of slide.findings) {
          expect(text).toContain(`${finding.label}: ${formatCounts(finding)}`);
        }
      } else if (slide.kind === "phase") {
        expect(text).toContain(`Biggest gap ${slide.rank}: ${slide.phase.name}`);
        expect(text).toContain(slide.phase.narration);
        expect(text).toContain(formatCounts(slide.phase));
        for (const finding of slide.phase.pain_points) {
          expect(text).toContain(`${finding.label}: ${formatCounts(finding)}`);
        }
      }
    }
  });

  it("puts every quote behind a finding in the speaker notes, in full", async () => {
    const { zip } = await open(STORY);
    const slides = storySlides(STORY.content);

    for (const [index, slide] of slides.entries()) {
      if (slide.kind === "intro") continue;
      const findings = slide.kind === "keep-doing" ? slide.findings : slide.phase.pain_points;
      const notes = await notesText(zip, index + 1);
      for (const finding of findings) {
        for (const quote of quotesFor(STORY, finding)) {
          expect(notes).toContain(quote.review_text.replace(/\s+/g, " ").trim());
        }
      }
    }
  });

  it("keeps text with &, < and quotes in it readable instead of breaking the file", async () => {
    const odd: ReviewStory = {
      ...STORY,
      content: { ...STORY.content, headline: `Fish & chips <3 "crispy" 'fresh'` },
    };

    const { zip } = await open(odd);

    expect(await slideText(zip, 1)).toContain(`Fish & chips <3 "crispy" 'fresh'`);
  });

  it("builds a deck even when a phase has no complaints", async () => {
    const quiet: ReviewStory = {
      ...STORY,
      content: {
        ...STORY.content,
        phases: STORY.content.phases.map((phase) => ({ ...phase, pain_points: [] })),
      },
    };

    const { zip } = await open(quiet);

    expect(await slideText(zip, 3)).toContain("Biggest gap");
  });
});
