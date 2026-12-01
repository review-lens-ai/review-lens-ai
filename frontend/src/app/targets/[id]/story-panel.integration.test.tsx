// The Story tab on its own, against the fake backend (MSW): the Generate button and every
// state a story goes through, from none yet to the slides.
import { describe, expect, it, vi } from "vitest";
import {
  API,
  apiErrorResponse,
  fireEvent,
  http,
  HttpResponse,
  queryWrapper,
  render,
  screen,
  server,
  STORY,
} from "@/test";
import type { LatestReviewStory, ReviewStoryJob } from "@/lib/generated/api";
import { nextStoryDate, StoryPanel } from "./_components/story-panel";

// apiFetch asks Supabase for the session token before each request.
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

const TARGET = "target-1";
const STORIES = `${API}/api/v1/targets/${TARGET}/stories`;
const NONE: LatestReviewStory = { story: null, job: null };

function job(overrides: Partial<ReviewStoryJob> = {}): ReviewStoryJob {
  return {
    id: "story-2",
    target_id: TARGET,
    status: "QUEUED",
    queued_at: new Date().toISOString(),
    started_at: null,
    finished_at: null,
    error_code: null,
    ...overrides,
  };
}

function latest(body: LatestReviewStory) {
  server.use(http.get(`${STORIES}/latest`, () => HttpResponse.json(body)));
}

function renderPanel() {
  render(<StoryPanel targetId={TARGET} targetName="Joe's Pizza" />, {
    wrapper: queryWrapper(),
  });
}

const lastMonth = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();

describe("StoryPanel", () => {
  it("with no story, offers Generate and shows the job as soon as it is queued", async () => {
    latest(NONE);
    server.use(http.post(STORIES, () => HttpResponse.json(job(), { status: 202 })));
    renderPanel();

    expect(await screen.findByText(/No story yet/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Generate story" }));

    expect(await screen.findByText("Making your story")).toBeDefined();
    const button = screen.getByRole("button", { name: "Generating…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/No story yet/)).toBeNull();
  });

  it("explains why a story can't be made yet, in the backend's words", async () => {
    latest(NONE);
    const message = "This analysis has 12 reviews; a story needs at least 30.";
    server.use(http.post(STORIES, () => apiErrorResponse(409, "NOT_ENOUGH_REVIEWS", message)));
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Generate story" }));

    expect(await screen.findByText(message)).toBeDefined();
  });

  it("shows the slides, and keeps Generate off until next month after this month's story", async () => {
    latest({ story: { ...STORY, queued_at: new Date().toISOString() }, job: null });
    renderPanel();

    expect(await screen.findByRole("region", { name: "Story slides" })).toBeDefined();
    expect(screen.getByText("Slide 1 of 7")).toBeDefined();
    const button = screen.getByRole("button", { name: /^Next story / });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets a new story be made once the last one is from an earlier month", async () => {
    latest({ story: { ...STORY, queued_at: lastMonth }, job: null });
    renderPanel();

    const button = await screen.findByRole("button", { name: "Generate a new story" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the previous story on screen while a new one is being made", async () => {
    latest({ story: { ...STORY, queued_at: lastMonth }, job: job({ status: "RUNNING" }) });
    renderPanel();

    expect(await screen.findByText("Making your story")).toBeDefined();
    expect(screen.getByText("Slide 1 of 7")).toBeDefined();
  });

  it("offers Generate again once a story has been stuck for too long", async () => {
    const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    latest({ story: null, job: job({ queued_at: twentyMinutesAgo }) });
    renderPanel();

    expect(await screen.findByText("This is taking longer than expected")).toBeDefined();
    expect(screen.queryByText("Making your story")).toBeNull();
    const button = screen.getByRole("button", { name: "Generate story" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("says why a story failed and retries the same one", async () => {
    latest({
      story: null,
      job: job({
        status: "FAILED",
        started_at: lastMonth,
        finished_at: lastMonth,
        error_code: "MODEL_UNAVAILABLE",
      }),
    });
    server.use(
      http.post(`${STORIES}/story-2/retry`, () => HttpResponse.json(job(), { status: 202 })),
    );
    renderPanel();

    expect(await screen.findByText(/The AI model could not be reached/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Making your story")).toBeDefined();
    expect(screen.queryByText("The story could not be made")).toBeNull();
  });

  it("says a story that ran out of time took too long, and offers Try again", async () => {
    latest({
      story: null,
      job: job({
        status: "FAILED",
        started_at: lastMonth,
        finished_at: lastMonth,
        error_code: "TIMEOUT",
      }),
    });
    renderPanel();

    expect(await screen.findByText(/It took too long/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });

  it("says so when the story can't be loaded", async () => {
    server.use(
      http.get(`${STORIES}/latest`, () => apiErrorResponse(500, "INTERNAL_ERROR", "Boom.")),
    );
    renderPanel();

    expect(await screen.findByText("The story could not be loaded")).toBeDefined();
  });
});

describe("nextStoryDate", () => {
  const now = new Date("2026-11-29T12:00:00Z");

  it("is the 1st of next month for a story made this month (UTC)", () => {
    expect(nextStoryDate("2026-11-03T08:00:00Z", now)?.toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("is null once the story's month is over", () => {
    expect(nextStoryDate("2026-10-31T23:59:00Z", now)).toBeNull();
  });
});
