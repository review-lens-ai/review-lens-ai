// The Review Story slides on their own, with the shared story fixture (contracts/). They are
// not on the target page yet; the Story tab will place them there.
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@/test";
import { quotesFor } from "@/lib/story";
import { STORY } from "@/test/factories";
import { StorySlides } from "./_components/story-slides";

function renderSlides() {
  render(<StorySlides story={STORY} targetName="Joe's Pizza" />);
}

function slide(position: number) {
  return screen.getByRole("group", { name: `${position} of 7` });
}

function segments() {
  return within(screen.getByRole("group", { name: "Slides" })).getAllByRole("button");
}

describe("StorySlides", () => {
  it("opens on the headline, with the place and the average rating", () => {
    renderSlides();

    const intro = within(slide(1));
    expect(intro.getByText("Joe's Pizza")).toBeDefined();
    expect(intro.getByText("from 42 Google reviews")).toBeDefined();
    expect(intro.getByText("Average 3.7 stars")).toBeDefined();
    expect(
      intro.getByRole("heading", { name: "Great pizza, let down at the counter" }),
    ).toBeDefined();
  });

  it("shows each praised finding's mentions and average, and the top quote", () => {
    renderSlides();

    const keepDoing = within(slide(2));
    expect(keepDoing.getByText("Keep doing")).toBeDefined();
    // The most praised finding is the slide's big number.
    expect(keepDoing.getByText("12 reviews praise Crispy crust, fresh sauce")).toBeDefined();
    const rows = keepDoing.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toEqual([
      "Crispy crust, fresh sauce12 mentions4.8, 4.8 stars",
      "Friendly, attentive staff8 mentions4.8, 4.8 stars",
      "Hot slices, fast at lunch3 mentions5.0, 5.0 stars",
    ]);
    expect(keepDoing.getByText(/The crust is thin and crispy/)).toBeDefined();
    expect(keepDoing.getByText("5 stars")).toBeDefined();
  });

  it("links a praise quote to its full review, in a new tab", () => {
    renderSlides();

    const quote = quotesFor(STORY, STORY.content.keep_doing[0])[0];
    const link = within(slide(2)).getByRole("link", { name: "Open in Reviews" });

    expect(link.getAttribute("href")).toBe(`/targets/${STORY.target_id}?review=${quote.id}`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("keeps a long quote to three lines, with the link to the full review under it", () => {
    const words = Array.from({ length: 250 }, (_, i) => `word${i}`).join(" ");
    const long = { ...STORY, quotes: STORY.quotes.map((q) => ({ ...q, review_text: words })) };
    render(<StorySlides story={long} targetName="Joe's Pizza" />);

    const slide2 = within(slide(2));

    expect(slide2.getByText(new RegExp("word0 .* word249")).className).toMatch(/line-clamp-3/);
    expect(slide2.getByRole("link", { name: "Open in Reviews" })).toBeDefined();
  });

  it("links a gap's quote to its full review", () => {
    renderSlides();

    const link = within(slide(3)).getByRole("link", { name: "Open in Reviews" });

    const href = link.getAttribute("href") ?? "";
    expect(href.startsWith(`/targets/${STORY.target_id}?review=`)).toBe(true);
    expect(href.split("review=")[1]).not.toBe("");
  });

  it("shows each gap's 1–2 star mentions, pain points and quote, biggest first", () => {
    renderSlides();

    const ordering = within(slide(3));
    expect(ordering.getByText("Biggest gap · 1 of 5")).toBeDefined();
    expect(ordering.getByRole("heading", { name: "Ordering" })).toBeDefined();
    expect(ordering.getByText("5 of 9 mentions are 1–2 stars · avg 2.6 stars")).toBeDefined();
    expect(ordering.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "Wrong orders3 of 4",
      "Rude at the counter2 of 3",
    ]);
    expect(ordering.getByText(/Our order was wrong twice/)).toBeDefined();
    expect(ordering.getByText("1 star")).toBeDefined();

    // The big number is what the gaps are ranked by, so it never grows as the rank drops.
    const others = [
      [4, "Biggest gap · 2 of 5", "5 of 30 mentions are 1–2 stars · avg 4.0 stars"],
      [5, "Biggest gap · 3 of 5", "4 of 11 mentions are 1–2 stars · avg 2.9 stars"],
      [6, "Biggest gap · 4 of 5", "3 of 14 mentions are 1–2 stars · avg 3.8 stars"],
      [7, "Biggest gap · 5 of 5", "3 of 5 mentions are 1–2 stars · avg 2.2 stars"],
    ] as const;
    for (const [position, label, spoken] of others) {
      const phase = within(slide(position));
      expect(phase.getByText(label)).toBeDefined();
      expect(phase.getByText(spoken)).toBeDefined();
    }
  });

  it("has one progress segment per slide, the first one current", () => {
    renderSlides();

    expect(segments()).toHaveLength(screen.getAllByRole("group", { name: /^\d of 7$/ }).length);
    expect(segments()).toHaveLength(7);
    expect(segments()[0].getAttribute("aria-current")).toBe("step");
    expect(screen.getByText("Slide 1 of 7")).toBeDefined();
  });

  it("jumps to a slide when its segment is clicked", async () => {
    renderSlides();

    fireEvent.click(segments()[4]);

    expect(await screen.findByText("Slide 5 of 7")).toBeDefined();
    expect(segments()[4].getAttribute("aria-current")).toBe("step");
    expect(segments()[0].getAttribute("aria-current")).toBeNull();
  });

  it("moves with the next and previous buttons and the arrow keys", async () => {
    renderSlides();

    fireEvent.click(await screen.findByRole("button", { name: "Next slide" }));
    expect(await screen.findByText("Slide 2 of 7")).toBeDefined();

    fireEvent.keyDown(segments()[1], { key: "ArrowRight" });
    expect(await screen.findByText("Slide 3 of 7")).toBeDefined();
    expect(segments()[2].getAttribute("aria-current")).toBe("step");

    fireEvent.click(screen.getByRole("button", { name: "Previous slide" }));
    expect(await screen.findByText("Slide 2 of 7")).toBeDefined();
  });
});
