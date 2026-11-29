// Review Story issue 7: the format menu on its own, with the shared story fixture (contracts/). It is
// not on the target page yet; the Story tab (issue 6) will place it there.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/test";
import fixture from "../../../../../contracts/review_story_restaurant.json";
import type { ReviewStory } from "@/lib/story";
import { StoryFormatMenu } from "./_components/story-format-menu";

const { saveFile } = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock("@/lib/exports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/exports")>()),
  saveFile,
}));

// JSON gives status as a plain string; the backend contract test checks it is COMPLETED.
const story: ReviewStory = { ...fixture, status: "COMPLETED", error_code: null };

function renderMenu(props: { story?: ReviewStory | null; onShowSlides?: () => void } = {}) {
  render(
    <StoryFormatMenu
      story={props.story === undefined ? story : props.story}
      targetName="Joe's Pizza"
      onShowSlides={props.onShowSlides ?? (() => {})}
    />,
  );
}

async function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Story format" }), { key: "Enter" });
  return screen.findAllByRole("menuitem");
}

async function savedFile(): Promise<{ name: string; text: string }> {
  await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
  const [blob, name] = saveFile.mock.calls[0] as [Blob, string];
  return { name, text: await blob.text() };
}

describe("StoryFormatMenu", () => {
  beforeEach(() => {
    saveFile.mockReset();
  });

  it("lists the recommended format first, then the others", async () => {
    renderMenu();

    const items = await openMenu();

    expect(items.map((item) => item.textContent)).toEqual([
      "In-app slidesRecommended",
      "Slide outline (Markdown)",
      "Technical report (Markdown)",
    ]);
  });

  it("shows the slides without saving a file", async () => {
    const onShowSlides = vi.fn();
    renderMenu({ onShowSlides });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /In-app slides/ }));

    expect(onShowSlides).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Save as")).toBeNull();
    expect(saveFile).not.toHaveBeenCalled();
  });

  it("saves the report under the suggested name once the user confirms", async () => {
    renderMenu();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Technical report (Markdown)" }));
    const nameBox = await screen.findByLabelText<HTMLInputElement>("Save as");

    expect(nameBox.value).toBe("Joe's Pizza story report.md");
    expect(saveFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const file = await savedFile();
    expect(file.name).toBe("Joe's Pizza story report.md");
    expect(file.text).toContain("# Joe's Pizza: Review Story");
    expect(file.text).toContain("9 mentions, 5 low-rated, 2.6 stars");
    expect(screen.queryByLabelText("Save as")).toBeNull();
  });

  it("saves the outline under the name the user typed", async () => {
    renderMenu();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Slide outline (Markdown)" }));
    fireEvent.change(await screen.findByLabelText("Save as"), {
      target: { value: "deck plan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const file = await savedFile();
    expect(file.name).toBe("deck plan.md");
    expect(file.text).toContain("## Slide 3: Biggest gap 1: Ordering");
  });

  it("switching file format starts again from that format's suggested name", async () => {
    renderMenu();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Technical report (Markdown)" }));
    fireEvent.change(await screen.findByLabelText("Save as"), {
      target: { value: "my typed name" },
    });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Slide outline (Markdown)" }));

    const nameBox = await screen.findByLabelText<HTMLInputElement>("Save as");
    expect(nameBox.value).toBe("Joe's Pizza slide outline.md");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const file = await savedFile();
    expect(file.name).toBe("Joe's Pizza slide outline.md");
    expect(file.text).toContain("## Slide 3: Biggest gap 1: Ordering");
  });

  it("choosing the slides while a name is waiting closes it and saves nothing", async () => {
    const onShowSlides = vi.fn();
    renderMenu({ onShowSlides });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Technical report (Markdown)" }));
    await screen.findByLabelText("Save as");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /In-app slides/ }));

    expect(onShowSlides).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByLabelText("Save as")).toBeNull());
    expect(saveFile).not.toHaveBeenCalled();
  });

  it("saves nothing when the user cancels", async () => {
    renderMenu();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Technical report (Markdown)" }));
    await screen.findByLabelText("Save as");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Save as")).toBeNull();
    expect(saveFile).not.toHaveBeenCalled();
  });

  it("cannot be opened while there is no story", () => {
    renderMenu({ story: null });

    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Story format" }).disabled).toBe(
      true,
    );
  });
});
