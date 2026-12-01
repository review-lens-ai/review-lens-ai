// Integration tests for the target workspace page: the Start ingestion and
// Try again buttons (#55). The whole page is rendered, and MSW plays the backend.
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkippedReason } from "@/lib/generated/api";
import { type IngestionRun, runDetail } from "@/lib/ingestion-runs";
import { REVIEWS_PAGE_SIZE } from "@/lib/reviews";
import { storySlides } from "@/lib/story";
import {
  act,
  API,
  apiErrorResponse,
  fireEvent,
  http,
  HttpResponse,
  ingestionRun,
  jsonResponse,
  queryWrapper,
  render,
  review,
  reviewPage,
  screen,
  server,
  STORY,
  target,
  waitFor,
  within,
} from "@/test";

const TARGET_ID = "11111111-1111-1111-1111-111111111111";
const TARGET_URL = `${API}/api/v1/targets/${TARGET_ID}`;
const REVIEWS_URL = `${TARGET_URL}/reviews`;
const RUNS_URL = `${TARGET_URL}/ingestion-runs`;
const LATEST_RUN_URL = `${RUNS_URL}/latest`;

// --- Replace the parts of the app this page uses but these tests don't cover ---

// One router object for every render, as in the app, so the page's effects don't re-run.
const router = { replace: vi.fn() };
const refreshSidebar = vi.fn(async () => {});

// Which target the URL names. The sidebar changes it without leaving the page.
let currentTargetId = TARGET_ID;
// The page's query string, e.g. "review=<id>". Empty unless a test sets it.
let searchString = "";
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => ({ id: currentTargetId }),
  useSearchParams: () => new URLSearchParams(searchString),
}));
vi.mock("@/lib/hooks/use-targets", () => ({
  useTargets: () => ({ refresh: refreshSidebar }),
}));
const showToast = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (message: string) => showToast(message) } }));
// The real deck is built, except in the one test that makes that fail.
const { storyPresentation } = vi.hoisted(() => ({ storyPresentation: vi.fn() }));
vi.mock("@/lib/story-pptx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/story-pptx")>();
  storyPresentation.mockImplementation(actual.storyPresentation);
  return { ...actual, storyPresentation };
});
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

import TargetWorkspacePage from "./page";

// --- Test data ---

const queuedRun = ingestionRun({
  target_id: TARGET_ID,
  status: "QUEUED",
  started_at: null,
  finished_at: null,
});
const runningRun = ingestionRun({ target_id: TARGET_ID, status: "RUNNING", finished_at: null });
const failedRun = ingestionRun({ target_id: TARGET_ID, status: "FAILED", error_code: "TIMEOUT" });

// --- Helpers ---

// Sets up the endpoints the page calls when it opens.
// latestRun is the newest ingestion run, or null if the target was never ingested.
// skippedReasons says why that run skipped records (S2-007); none by default.
function backendHas(latestRun: IngestionRun | null, skippedReasons: SkippedReason[] = []) {
  let status: IngestionRun["status"] | null = null;
  if (latestRun !== null) {
    status = latestRun.status;
  }

  server.use(
    http.get(TARGET_URL, () => jsonResponse(target({ id: TARGET_ID, ingestion_status: status }))),
    http.get(REVIEWS_URL, () => jsonResponse(reviewPage([]))),
    http.get(LATEST_RUN_URL, () =>
      jsonResponse({ run: latestRun, skipped_reasons: skippedReasons }),
    ),
    // The Ingestion tab shows the review summary for a target that has a run (S2-006), so
    // every test that opens it needs this endpoint. An empty summary adds almost no text;
    // a test that cares about the numbers adds its own handler after this one.
    http.get(`${TARGET_URL}/summary`, () =>
      jsonResponse({
        review_count: 0,
        average_rating: null,
        rating_counts: [1, 2, 3, 4, 5].map((rating) => ({ rating, count: 0 })),
      }),
    ),
  );
}

// Sets what the backend answers when the page asks to start a run.
// Returns a mock, so a test can check how many times a run was started.
function startingARunReturns(respond: () => Response | Promise<Response>) {
  const startRun = vi.fn(respond);
  server.use(http.post(RUNS_URL, startRun));
  return startRun;
}

// Renders the page and waits until it has finished loading.
async function openWorkspace(expectedStatus: string) {
  // As in the app: a 401 from any request goes to /login (QueryProvider does this there).
  render(<TargetWorkspacePage />, { wrapper: queryWrapper(() => router.replace("/login")) });
  await screen.findByRole("heading", { name: "Joe's Pizza" });
  await screen.findByText(expectedStatus);

  // Let the page's other first requests finish, so a click doesn't race with them.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// The ingest button(s) on the page (the header has the only one today). S3-009: it reads
// "Refresh reviews" once the target has reviews.
function ingestButtons() {
  return screen.getAllByRole<HTMLButtonElement>("button", {
    name: /^(Ingest|Refresh) reviews$/,
  });
}

function expectAllDisabled(buttons: HTMLButtonElement[]) {
  for (const button of buttons) {
    expect(button.disabled).toBe(true);
  }
}

// --- Tests ---

describe("while a run is active", () => {
  it("the ingest button is disabled when the run is queued", async () => {
    backendHas(queuedRun);

    await openWorkspace("Queued");

    expectAllDisabled(ingestButtons());
  });

  it("the ingest button is disabled when the run is running", async () => {
    backendHas(runningRun);

    await openWorkspace("Ingesting…");

    expectAllDisabled(ingestButtons());
  });
});

// The status moves queued -> running -> finished without a manual reload.
// Only the interval timer is faked, so the checks happen at once instead of every 3 s.
describe("checking an active run", () => {
  function runStartedAgo(minutes: number, status: IngestionRun["status"] = "RUNNING") {
    const startedAt = new Date(Date.now() - minutes * 60_000).toISOString();
    return ingestionRun({
      target_id: TARGET_ID,
      status,
      queued_at: startedAt,
      started_at: startedAt,
      finished_at: null,
    });
  }

  // Answers the latest-run checks with `respond`, and counts them.
  function latestRunAnswers(respond: () => Response) {
    const checks = vi.fn(respond);
    server.use(http.get(LATEST_RUN_URL, checks));
    return checks;
  }

  it("checks a running run until it finishes, then stops", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      backendHas(runStartedAgo(1));
      await openWorkspace("Ingesting…");
      const checks = latestRunAnswers(() =>
        jsonResponse({ run: ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }) }),
      );

      await act(() => vi.advanceTimersByTimeAsync(3_000));
      await screen.findByText("Ingested");
      const checksUntilFinished = checks.mock.calls.length;

      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(checksUntilFinished).toBeGreaterThan(0);
      expect(checks.mock.calls.length).toBe(checksUntilFinished);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops checking a run that has been going for over 5 minutes", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const stuck = runStartedAgo(6);
      backendHas(stuck);
      const checks = latestRunAnswers(() => jsonResponse({ run: stuck }));
      await openWorkspace("Ingesting…");
      const checksOnOpen = checks.mock.calls.length;

      await act(() => vi.advanceTimersByTimeAsync(30_000));

      expect(checks.mock.calls.length).toBe(checksOnOpen);
    } finally {
      vi.useRealTimers();
    }
  });

  it("while a new run is going, the list still has what the previous run saved", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      // Run A is going; the target has 5 reviews so far.
      let saved = 5;
      backendHas({ ...runStartedAgo(1), id: "run-a" });
      server.use(
        http.get(REVIEWS_URL, () =>
          jsonResponse(
            reviewPage(
              Array.from({ length: saved }, () => review()),
              { total: saved },
            ),
          ),
        ),
      );
      await openWorkspace("Ingesting…");
      await screen.findByText("Showing 1–5 of 5");

      // Run A finishes and saves 3 more.
      saved = 8;
      latestRunAnswers(() =>
        jsonResponse({
          run: ingestionRun({ id: "run-a", target_id: TARGET_ID, reviews_ingested: 3 }),
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      await screen.findByText("Showing 1–8 of 8");

      // Run B starts. Its reviews list must not fall back to the one from before run A finished.
      startingARunReturns(() => jsonResponse({ ...queuedRun, id: "run-b" }, 202));
      fireEvent.click(ingestButtons()[0]);
      await screen.findByText("Queued");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.getByText("Showing 1–8 of 8")).toBeTruthy();
      expect(screen.queryByText("Showing 1–5 of 5")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("when no run is active", () => {
  it("a target that was never ingested can start a run", async () => {
    backendHas(null);
    const startRun = startingARunReturns(() => jsonResponse(queuedRun, 202));
    await openWorkspace("Not ingested");
    expect(ingestButtons()[0].disabled).toBe(false);

    fireEvent.click(ingestButtons()[0]);

    await screen.findByText("Queued");
    expect(startRun).toHaveBeenCalledTimes(1);
    expectAllDisabled(ingestButtons());
  });

  it("the button shows it is working until the request finishes", async () => {
    backendHas(null);
    let finishRequest = () => {};
    startingARunReturns(async () => {
      await new Promise<void>((resolve) => {
        finishRequest = resolve;
      });
      return jsonResponse(queuedRun, 202);
    });
    await openWorkspace("Not ingested");

    fireEvent.click(ingestButtons()[0]);

    const working = await screen.findAllByRole<HTMLButtonElement>("button", {
      name: "Starting…",
    });
    expectAllDisabled(working);
    finishRequest();
    await screen.findByText("Queued");
  });

  it("try again on a failed run starts a new one", async () => {
    backendHas(failedRun);
    const startRun = startingARunReturns(() => jsonResponse(queuedRun, 202));
    await openWorkspace("Failed");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await screen.findByText("Queued");
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("starting a run reloads the sidebar's statuses", async () => {
    backendHas(null);
    startingARunReturns(() => jsonResponse(queuedRun, 202));
    await openWorkspace("Not ingested");
    refreshSidebar.mockClear();

    fireEvent.click(ingestButtons()[0]);

    await waitFor(() => expect(refreshSidebar).toHaveBeenCalled());
  });
});

describe("when starting a run is refused", () => {
  it("a 409 shows the message and the run that is already active", async () => {
    const message = "Reviews are already being collected for this target.";
    backendHas(null);
    startingARunReturns(() => apiErrorResponse(409, "CONFLICT", message));
    await openWorkspace("Not ingested");
    // Meanwhile, someone else started a run.
    server.use(http.get(LATEST_RUN_URL, () => jsonResponse({ run: runningRun })));

    fireEvent.click(ingestButtons()[0]);

    await screen.findByText(message);
    await screen.findByText("Ingesting…");
    expectAllDisabled(ingestButtons());
  });

  it("a 401 redirects to /login", async () => {
    backendHas(null);
    startingARunReturns(() => apiErrorResponse(401, "UNAUTHENTICATED", "Please sign in."));
    await openWorkspace("Not ingested");

    fireEvent.click(ingestButtons()[0]);

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });

  it("a 404 shows the not found page", async () => {
    backendHas(null);
    startingARunReturns(() => apiErrorResponse(404, "NOT_FOUND", "Target not found."));
    await openWorkspace("Not ingested");

    fireEvent.click(ingestButtons()[0]);

    await screen.findByRole("heading", { name: "Target not found" });
  });

  it("a network failure shows a message and allows another try", async () => {
    backendHas(null);
    startingARunReturns(() => HttpResponse.error());
    await openWorkspace("Not ingested");

    fireEvent.click(ingestButtons()[0]);

    await screen.findByText("Could not reach the server. Please try again.");
    await waitFor(() => expect(ingestButtons()[0].disabled).toBe(false));
  });
});

// Layout rules from the #59 review (ui-ux-standards.md §1, §3.1, §7.3).
describe("workspace layout", () => {
  it("a never-ingested target opens on the Ingestion tab", async () => {
    backendHas(null);

    await openWorkspace("Not ingested");

    const ingestionTab = screen.getByRole("tab", { name: "Ingestion" });
    expect(ingestionTab.getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("heading", { name: "No ingestion runs yet" });
  });

  it("a target with data opens on the Reviews tab", async () => {
    backendHas(failedRun);

    await openWorkspace("Failed");

    const reviewsTab = screen.getByRole("tab", { name: "Reviews" });
    expect(reviewsTab.getAttribute("aria-selected")).toBe("true");
  });

  it("has exactly one Ingest reviews button", async () => {
    backendHas(null);

    await openWorkspace("Not ingested");

    expect(ingestButtons()).toHaveLength(1);
    expect(ingestButtons()[0].textContent).toBe("Ingest reviews");
  });

  it("shows the Ingestion, Reviews and Story tabs", async () => {
    backendHas(null);

    await openWorkspace("Not ingested");

    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Ingestion", "Reviews", "Story"]);
  });

  it("the Ingestion tab shows the latest run's counts", async () => {
    backendHas(
      ingestionRun({
        target_id: TARGET_ID,
        status: "PARTIAL",
        reviews_ingested: 38,
        reviews_rejected: 4,
      }),
    );

    await openWorkspace("Partially ingested");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("Saved, with some reviews skipped as unusable");
    expect(screen.getByText("38")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
  });

  it("a run that failed before starting says it never started", async () => {
    backendHas(
      ingestionRun({
        target_id: TARGET_ID,
        status: "FAILED",
        error_code: "QUOTA_EXCEEDED",
        started_at: null,
      }),
    );

    await openWorkspace("Failed");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("Never started");
    expect(screen.queryByText("Not started yet")).toBeNull();
  });

  // S2-006: the Ingestion tab shows the summary card above the latest run. The summary is
  // only asked for once that tab is opened, so the other tests here don't need a handler.
  it("the Ingestion tab shows the review count and average above the latest run", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, status: "COMPLETED" }));
    const summaryAsked = vi.fn();
    server.use(
      http.get(`${TARGET_URL}/summary`, () => {
        summaryAsked();
        return jsonResponse({
          review_count: 5,
          average_rating: 3.4,
          rating_counts: [1, 1, 0, 1, 2].map((count, i) => ({ rating: i + 1, count })),
        });
      }),
    );

    await openWorkspace("Ingested");
    expect(summaryAsked).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    const card = await screen.findByRole("region", {
      name: "Review summary for Joe's Pizza · Google Maps",
    });
    expect(await within(card).findByText("5 reviews")).toBeTruthy();
    expect(within(card).getByText("3.4 out of 5")).toBeTruthy();
    expect(summaryAsked).toHaveBeenCalledOnce();
    // The summary comes first, and the latest run below it.
    const latestRun = screen.getByRole("heading", { name: "Latest run" });
    expect(card.compareDocumentPosition(latestRun) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a never-ingested target shows no summary card and asks for no summary", async () => {
    backendHas(null);
    const summaryAsked = vi.fn();
    server.use(
      http.get(`${TARGET_URL}/summary`, () => {
        summaryAsked();
        return jsonResponse({ review_count: 0, average_rating: null, rating_counts: [] });
      }),
    );

    await openWorkspace("Not ingested");

    expect(screen.queryByRole("region", { name: /Review summary for/ })).toBeNull();
    expect(summaryAsked).not.toHaveBeenCalled();
  });
});

// The reviews endpoint is paginated (#68): items is one page, total is every review.
describe("reviews list", () => {
  const completedRun = ingestionRun({ target_id: TARGET_ID, status: "COMPLETED" });

  function reviewsNumbered(from: number, count: number) {
    return Array.from({ length: count }, (_, i) =>
      review({ id: `review-${from + i}`, review_text: `Review number ${from + i}` }),
    );
  }

  // The backend holds `total` reviews and answers each request from its limit and
  // offset, like the real endpoint. Returns the offsets asked for, so a test can
  // check which pages were fetched.
  function backendHoldsReviews(total: number) {
    const offsetsAsked: number[] = [];
    server.use(
      http.get(REVIEWS_URL, ({ request }) => {
        const query = new URL(request.url).searchParams;
        const limit = Number(query.get("limit") ?? 50);
        const offset = Number(query.get("offset") ?? 0);
        offsetsAsked.push(offset);
        const size = Math.max(0, Math.min(limit, total - offset));
        return jsonResponse(reviewPage(reviewsNumbered(offset, size), { total, limit, offset }));
      }),
    );
    return offsetsAsked;
  }

  function button(name: string) {
    return screen.getByRole<HTMLButtonElement>("button", { name });
  }

  // A link to one review (?review=<id>, e.g. from a Q&A source) opens the Reviews tab on
  // the page that holds it, and marks that review.
  describe("opened from a review link", () => {
    afterEach(() => {
      searchString = "";
    });

    it("asks for the page around that review and highlights it", async () => {
      searchString = "review=review-14";
      backendHas(completedRun);
      const around: (string | null)[] = [];
      server.use(
        http.get(REVIEWS_URL, ({ request }) => {
          around.push(new URL(request.url).searchParams.get("around"));
          return jsonResponse(
            reviewPage(reviewsNumbered(12, 12), { total: 30, limit: 12, offset: 12 }),
          );
        }),
      );

      await openWorkspace("Ingested");

      await screen.findByText("Showing 13–24 of 30");
      expect(around).toEqual(["review-14"]);
      const linked = screen.getByText("Review number 14").closest("[data-highlighted]");
      expect(linked?.id).toBe("review-review-14");
      expect(document.querySelectorAll("[data-highlighted]")).toHaveLength(1);
    });

    it("shows the first page when that review no longer exists", async () => {
      searchString = "review=gone";
      backendHas(completedRun);
      server.use(
        http.get(REVIEWS_URL, ({ request }) => {
          const query = new URL(request.url).searchParams;
          if (query.get("around")) {
            return apiErrorResponse(404, "NOT_FOUND", "Review not found.");
          }
          return jsonResponse(
            reviewPage(reviewsNumbered(0, 12), { total: 30, limit: 12, offset: 0 }),
          );
        }),
      );

      await openWorkspace("Ingested");

      await screen.findByText("Showing 1–12 of 30");
      expect(document.querySelector("[data-highlighted]")).toBeNull();
    });
  });

  it("shows the first page and counts every review of the target", async () => {
    backendHas(completedRun);
    backendHoldsReviews(30);

    await openWorkspace("Ingested");

    await screen.findByText("Showing 1–12 of 30");
    expect(screen.getByText("Review number 0")).toBeTruthy();
    expect(screen.queryByText("Review number 12")).toBeNull();
    expect(button("Previous").disabled).toBe(true);
    expect(button("Next").disabled).toBe(false);
  });

  it("next fetches the next page from the server; previous reuses the page already loaded", async () => {
    backendHas(completedRun);
    const offsetsAsked = backendHoldsReviews(30);
    await openWorkspace("Ingested");
    await screen.findByText("Showing 1–12 of 30");

    fireEvent.click(button("Next"));
    await screen.findByText("Showing 13–24 of 30");
    expect(screen.getByText("Review number 12")).toBeTruthy();
    expect(screen.queryByText("Review number 0")).toBeNull();

    fireEvent.click(button("Previous"));
    await screen.findByText("Showing 1–12 of 30");

    // Page 1 is cached for this run (saved reviews only change when a run saves them),
    // so going back to it asks the server for nothing.
    expect(offsetsAsked).toEqual([0, 12]);
  });

  it("scrolls to the first review of the new page when Next is pressed", async () => {
    backendHas(completedRun);
    backendHoldsReviews(30);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled; // jsdom has none
    await openWorkspace("Ingested");
    await screen.findByText("Showing 1–12 of 30");
    scrolled.mockClear();

    fireEvent.click(button("Next"));

    await screen.findByText("Showing 13–24 of 30");
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    expect(scrolled.mock.calls[0][0]).toMatchObject({ block: "start" });
  });

  it("next is disabled on the last page", async () => {
    backendHas(completedRun);
    backendHoldsReviews(15);
    await openWorkspace("Ingested");
    await screen.findByText("Showing 1–12 of 15");

    fireEvent.click(button("Next"));

    await screen.findByText("Showing 13–15 of 15");
    await waitFor(() => expect(button("Next").disabled).toBe(true));
    expect(button("Previous").disabled).toBe(false);
  });

  it("a target with one page of reviews has no page buttons", async () => {
    backendHas(completedRun);
    backendHoldsReviews(5);

    await openWorkspace("Ingested");

    await screen.findByText("Showing 1–5 of 5");
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull();
  });

  // The list reloads page 1 whenever the run's finished_at changes. Starting a run
  // changes it (to null) without waiting for a poll, so it exercises the same reload
  // a finishing run triggers.
  it("goes back to page 1 when the latest run changes", async () => {
    backendHas(completedRun);
    const offsetsAsked = backendHoldsReviews(30);
    startingARunReturns(() => jsonResponse(queuedRun, 202));
    await openWorkspace("Ingested");
    fireEvent.click(button("Next"));
    await screen.findByText("Showing 13–24 of 30");

    fireEvent.click(ingestButtons()[0]);

    await screen.findByText("Queued");
    await screen.findByText("Showing 1–12 of 30");
    expect(offsetsAsked).toEqual([0, 12, 0]);
  });

  it("the success banner says how many reviews were added and the new total", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3, reviews_duplicate: 2 }));
    backendHoldsReviews(8);

    await openWorkspace("Ingested");

    await screen.findByText("3 reviews added from Google Maps · 8 in total saved.");
  });

  it("the success banner says when a refresh found nothing new", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 0, reviews_duplicate: 5 }));
    backendHoldsReviews(5);

    await openWorkspace("Ingested");

    await screen.findByText("Up to date: no new reviews on Google Maps.");
  });

  // S3-009: new reviews can appear at any time, and an up-to-date refresh costs one search.
  it("the refresh button stays on after a run that found nothing new", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 0, reviews_duplicate: 5 }));
    backendHoldsReviews(5);

    await openWorkspace("Ingested");

    for (const button of ingestButtons()) {
      expect(button.disabled).toBe(false);
    }
  });

  // S3-012: a failed refresh says the reviews already collected are still there.
  it("a failed refresh says the existing reviews are unchanged", async () => {
    backendHas(failedRun);
    backendHoldsReviews(12);

    await openWorkspace("Failed");

    await screen.findByText(/Your existing 12 reviews are unchanged\./);
    expect(screen.getByText(/Showing 12 reviews from earlier runs/)).toBeTruthy();
  });

  // S3-010: the status line counts the whole dataset, not only what the refresh added.
  it("the status line shows the total after a refresh that added nothing", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 0, reviews_duplicate: 10 }));
    backendHoldsReviews(55);

    await openWorkspace("Ingested");

    await screen.findByText(/^55 reviews · no new · /);
  });

  it("the button reads Refresh reviews once the target has reviews", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }));
    backendHoldsReviews(3);

    await openWorkspace("Ingested");

    expect(screen.getByRole("button", { name: "Refresh reviews" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ingest reviews" })).toBeNull();
  });

  it("the ingest button stays on after a run that added reviews", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3, reviews_duplicate: 2 }));
    backendHoldsReviews(8);

    await openWorkspace("Ingested");

    for (const button of ingestButtons()) {
      expect(button.disabled).toBe(false);
    }
  });

  // S2-BR-001: the page says which target the status belongs to.
  it("names the active target next to the ingestion status", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }));
    backendHoldsReviews(3);

    await openWorkspace("Ingested");

    expect(screen.getByText("Active target")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Joe's Pizza" })).toBeTruthy();
  });

  // S2-BR-007: the "in total" figure is the size of the stored dataset (what Q&A will read),
  // not the count of the latest run.
  it("reports the stored review total, not just what the latest run added", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 14 }));
    backendHoldsReviews(30);

    await openWorkspace("Ingested");

    await screen.findByText("14 reviews added from Google Maps · 30 in total saved.");
    await screen.findByText("Showing 1–12 of 30");
  });

  it("the partial banner says how many reviews were added and how many were skipped", async () => {
    backendHas(
      ingestionRun({
        target_id: TARGET_ID,
        status: "PARTIAL",
        reviews_ingested: 14,
        reviews_rejected: 3,
      }),
    );
    backendHoldsReviews(14);

    await openWorkspace("Partially ingested");

    await screen.findByText(
      "14 reviews added from Google Maps, 3 skipped as unusable · 14 in total saved.",
    );
  });

  it("a complete run shows no partial banner", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3, reviews_duplicate: 2 }));
    backendHoldsReviews(8);

    await openWorkspace("Ingested");

    await screen.findByText("3 reviews added from Google Maps · 8 in total saved.");
    expect(screen.queryByText(/skipped as unusable/)).toBeNull();
  });

  it("the partial banner can be dismissed", async () => {
    backendHas(
      ingestionRun({
        target_id: TARGET_ID,
        status: "PARTIAL",
        reviews_ingested: 14,
        reviews_rejected: 3,
      }),
    );
    backendHoldsReviews(14);
    await openWorkspace("Partially ingested");
    await screen.findByText(/3 skipped as unusable/);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByText(/3 skipped as unusable/)).toBeNull();
  });

  // S2-007 / S2-BR-006: skipped records say why, and that they are not in the dataset.
  const partialRun = () =>
    ingestionRun({
      target_id: TARGET_ID,
      status: "PARTIAL",
      reviews_ingested: 14,
      reviews_rejected: 4,
    });

  it("the partial banner says why records were skipped and that they are not in the dataset", async () => {
    backendHas(partialRun(), [
      { reason: "MISSING_TEXT", count: 3 },
      { reason: "MISSING_RATING", count: 1 },
    ]);
    backendHoldsReviews(14);

    await openWorkspace("Partially ingested");

    await screen.findByText(
      "Skipped: no written review (star rating only) ×3, no star rating ×1. " +
        "These records were not added to your reviews.",
    );
  });

  it("shows an unknown skip reason as 'other reason', never as raw text", async () => {
    backendHas(partialRun(), [{ reason: "SOMETHING_NEW" as never, count: 4 }]);
    backendHoldsReviews(14);

    await openWorkspace("Partially ingested");

    await screen.findByText(/Skipped: other reason ×4\./);
    expect(screen.queryByText(/SOMETHING_NEW/)).toBeNull();
  });

  it("shows no 'Skipped:' line when the run skipped nothing", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }));
    backendHoldsReviews(3);

    await openWorkspace("Ingested");

    expect(screen.queryByText(/Skipped:/)).toBeNull();
  });

  it("the Ingestion tab lists why records were skipped", async () => {
    backendHas(partialRun(), [
      { reason: "MISSING_TEXT", count: 3 },
      { reason: "MISSING_RATING", count: 1 },
    ]);
    backendHoldsReviews(14);
    await openWorkspace("Partially ingested");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("Why records were skipped");
    expect(screen.getByText("No written review (star rating only)")).toBeTruthy();
    expect(screen.getByText("No star rating")).toBeTruthy();
    expect(screen.getByText("These records were not added to your reviews.")).toBeTruthy();
    // A table with named columns, and a total that adds the reasons up (3 + 1).
    expect(screen.getByRole("columnheader", { name: "Reason" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Records" })).toBeTruthy();
    const total = screen.getByText("Total skipped").closest("tr");
    expect(total?.textContent).toBe("Total skipped4");
  });

  it("the Ingestion tab shows no total row when there is only one reason", async () => {
    backendHas(partialRun(), [{ reason: "MISSING_TEXT", count: 4 }]);
    backendHoldsReviews(14);
    await openWorkspace("Partially ingested");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("Why records were skipped");
    expect(screen.getByText("No written review (star rating only)")).toBeTruthy();
    expect(screen.queryByText("Total skipped")).toBeNull();
  });

  it("the Ingestion tab has no skip list when nothing was skipped", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }));
    backendHoldsReviews(3);
    await openWorkspace("Ingested");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("Latest run");
    expect(screen.queryByText("Why records were skipped")).toBeNull();
  });

  // S3-009: how much of the place a refresh can still add.
  it("the Ingestion tab says how many reviews the place lists and that more are left", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }));
    server.use(
      http.get(TARGET_URL, () =>
        jsonResponse(
          target({
            id: TARGET_ID,
            ingestion_status: "COMPLETED",
            place_review_count: 338,
            all_reviews_collected: false,
          }),
        ),
      ),
    );
    backendHoldsReviews(3);
    await openWorkspace("Ingested");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("Reviews on Google Maps");
    expect(screen.getByText("338")).toBeTruthy();
    expect(screen.getByText("More to collect. Refresh adds the next batch.")).toBeTruthy();
  });

  it("the Ingestion tab says when every older review was collected", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, reviews_ingested: 3 }));
    server.use(
      http.get(TARGET_URL, () =>
        jsonResponse(
          target({ id: TARGET_ID, ingestion_status: "COMPLETED", all_reviews_collected: true }),
        ),
      ),
    );
    backendHoldsReviews(3);
    await openWorkspace("Ingested");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));

    await screen.findByText("All collected. Refresh looks for new ones.");
    expect(screen.queryByText("Reviews on Google Maps")).toBeNull();
  });

  it("shows Ingested for a completed run even when the target has no review rows", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, status: "COMPLETED", reviews_ingested: 5 }));
    backendHoldsReviews(0);

    await openWorkspace("Ingested");

    expect(screen.queryByText("Failed")).toBeNull();
  });

  it("says reviews were found but none could be used when every record was skipped", async () => {
    backendHas(
      ingestionRun({
        target_id: TARGET_ID,
        status: "FAILED",
        error_code: "NO_REVIEWS_FOUND",
        reviews_rejected: 2,
      }),
      [{ reason: "MISSING_TEXT", count: 2 }],
    );
    backendHoldsReviews(0);

    await openWorkspace("Failed");

    await screen.findByText("Reviews were found, but none could be used.");
    expect(
      screen.getByText(
        "All 2 records were skipped: no written review (star rating only) ×2. " +
          "None of them were added to your reviews.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("This page didn't return any reviews.")).toBeNull();
  });

  it("still says the page returned nothing when no record was skipped", async () => {
    backendHas(
      ingestionRun({
        target_id: TARGET_ID,
        status: "FAILED",
        error_code: "NO_REVIEWS_FOUND",
        reviews_rejected: 0,
      }),
    );
    backendHoldsReviews(0);

    await openWorkspace("Failed");

    await screen.findByText("This page didn't return any reviews.");
  });

  it("shows Failed for a failed run even when the target has review rows", async () => {
    backendHas(failedRun);
    backendHoldsReviews(5);

    await openWorkspace("Failed");

    expect(screen.queryByText("Ingested")).toBeNull();
  });

  it("a failed run with no saved reviews shows only the run detail, no stray count", async () => {
    backendHas(failedRun);
    backendHoldsReviews(0);

    await openWorkspace("Failed");

    // A count of 0 must not leak into the status line as the text "0".
    expect(screen.getByText(/^Latest run failed/).textContent).toBe(runDetail(failedRun));
  });

  it("a failed page change keeps the page on screen and says so", async () => {
    backendHas(completedRun);
    backendHoldsReviews(30);
    await openWorkspace("Ingested");
    await screen.findByText("Showing 1–12 of 30");
    server.use(http.get(REVIEWS_URL, () => HttpResponse.error()));

    fireEvent.click(button("Next"));

    await screen.findByText("We couldn't load that page of reviews. Try again in a few minutes.");
    expect(screen.getByText("Showing 1–12 of 30")).toBeTruthy();
    expect(screen.getByText("Review number 0")).toBeTruthy();
    await waitFor(() => expect(button("Next").disabled).toBe(false));
  });
});

// S3-017, S3-018: the header's export buttons save the files the backend builds.
describe("exporting", () => {
  const EXPORT_URL = `${TARGET_URL}/export`;
  const LATEST_STORY_URL = `${TARGET_URL}/stories/latest`;
  const completedRun = ingestionRun({ target_id: TARGET_ID, status: "COMPLETED" });
  let savedNames: string[] = [];
  let savedBlobs: Blob[] = [];

  // Opening the menu loads the latest story. Unless a test says otherwise, there is none.
  function backendHasStory(story: typeof STORY | null) {
    server.use(http.get(LATEST_STORY_URL, () => jsonResponse({ story, job: null })));
  }

  beforeEach(() => {
    savedNames = [];
    savedBlobs = [];
    backendHasStory(null);
    // jsdom cannot save a file: record the name the browser would have saved it under.
    URL.createObjectURL = vi.fn((blob: Blob) => {
      savedBlobs.push(blob);
      return "blob:saved-file";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      savedNames.push(this.download);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function backendHoldsReviews(total: number) {
    backendHas(completedRun);
    server.use(
      http.get(REVIEWS_URL, () =>
        jsonResponse(
          reviewPage(total > 0 ? [review({ id: "review-1" })] : [], {
            total,
            limit: REVIEWS_PAGE_SIZE,
            offset: 0,
          }),
        ),
      ),
    );
  }

  // The one Export button opens a menu of the files.
  async function chooseExport(name: "Reviews (CSV)" | "Analysis (Markdown)") {
    fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name }));
  }

  // The story deck can be chosen once the menu has loaded the latest story.
  async function chooseStoryDeck() {
    fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Review Story (PowerPoint)" });
    await waitFor(() => expect(item.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(item);
  }

  // jsdom's Blob has no arrayBuffer(), so read the saved file the way a browser page would.
  function bytesOf(blob: Blob): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
  }

  function fileResponse(filename: string, type: string) {
    return new HttpResponse("file body", {
      headers: {
        "Content-Type": type,
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  it("offers the backend's file name, and saves under it when the user just confirms", async () => {
    backendHoldsReviews(1);
    server.use(
      http.get(`${EXPORT_URL}/reviews`, () => fileResponse("joes-pizza-reviews.csv", "text/csv")),
    );
    await openWorkspace("Ingested");

    await chooseExport("Reviews (CSV)");

    const nameBox = await screen.findByLabelText<HTMLInputElement>("Save as");
    expect(nameBox.value).toBe("joes-pizza-reviews.csv");
    expect(savedNames).toEqual([]); // nothing is saved until the user confirms
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedNames).toEqual(["joes-pizza-reviews.csv"]));
  });

  it("lets the user change the name before the file is saved", async () => {
    backendHoldsReviews(1);
    server.use(
      http.get(`${EXPORT_URL}/analysis`, () =>
        fileResponse("joes-pizza-analysis.md", "text/markdown"),
      ),
    );
    await openWorkspace("Ingested");

    await chooseExport("Analysis (Markdown)");
    const nameBox = await screen.findByLabelText<HTMLInputElement>("Save as");
    fireEvent.change(nameBox, { target: { value: "Joe's notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(savedNames).toEqual(["Joe's notes.md"]));
  });

  it("saves nothing when the user cancels", async () => {
    backendHoldsReviews(1);
    server.use(
      http.get(`${EXPORT_URL}/reviews`, () => fileResponse("joes-pizza-reviews.csv", "text/csv")),
    );
    await openWorkspace("Ingested");

    await chooseExport("Reviews (CSV)");
    await screen.findByLabelText("Save as");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Save as")).toBeNull();
    expect(savedNames).toEqual([]);
  });

  it("has no CSV to save for a target without reviews, but still offers the analysis", async () => {
    backendHoldsReviews(0);
    await openWorkspace("Ingested");

    fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });

    const csv = await screen.findByRole("menuitem", { name: "Reviews (CSV)" });
    const markdown = screen.getByRole("menuitem", { name: "Analysis (Markdown)" });
    expect(csv.getAttribute("aria-disabled")).toBe("true");
    expect(markdown.getAttribute("aria-disabled")).toBeNull();
  });

  it("says so when the export fails, and saves nothing", async () => {
    backendHoldsReviews(1);
    server.use(
      http.get(`${EXPORT_URL}/reviews`, () =>
        apiErrorResponse(404, "NOT_FOUND", "Target not found."),
      ),
    );
    await openWorkspace("Ingested");

    await chooseExport("Reviews (CSV)");

    expect(await screen.findByText("Target not found.")).toBeTruthy();
    expect(savedNames).toEqual([]);
  });

  describe("the latest Review Story", () => {
    it("saves the story as a PowerPoint file, built from the latest story, under the suggested name", async () => {
      backendHoldsReviews(1);
      backendHasStory(STORY);
      await openWorkspace("Ingested");

      await chooseStoryDeck();
      const nameBox = await screen.findByLabelText<HTMLInputElement>("Save as");
      expect(nameBox.value).toBe("Joe's Pizza story slides.pptx");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(savedNames).toEqual(["Joe's Pizza story slides.pptx"]));
      const zip = await JSZip.loadAsync(await bytesOf(savedBlobs[0]));
      const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
      expect(slides).toHaveLength(storySlides(STORY.content).length);
      expect(await zip.file("ppt/slides/slide1.xml")!.async("string")).toContain(
        "Great pizza, let down at the counter",
      );
    });

    it("saves the deck under the name the user typed, with .pptx added", async () => {
      backendHoldsReviews(1);
      backendHasStory(STORY);
      await openWorkspace("Ingested");

      await chooseStoryDeck();
      fireEvent.change(await screen.findByLabelText("Save as"), {
        target: { value: "board meeting" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(savedNames).toEqual(["board meeting.pptx"]));
    });

    it("tells the user, and saves nothing, when the deck cannot be made", async () => {
      backendHoldsReviews(1);
      backendHasStory(STORY);
      storyPresentation.mockRejectedValueOnce(new Error("could not build"));
      await openWorkspace("Ingested");

      await chooseStoryDeck();

      expect(await screen.findByText(/The PowerPoint file could not be made/)).toBeTruthy();
      expect(screen.queryByLabelText("Save as")).toBeNull();
      expect(savedNames).toEqual([]);
    });

    it("offers no story deck when there is no story yet, and says why", async () => {
      backendHoldsReviews(1);
      await openWorkspace("Ingested");

      fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });

      expect(await screen.findByText("Review Story: none yet")).toBeTruthy();
      const item = screen.getByRole("menuitem", { name: "Review Story (PowerPoint)" });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(screen.queryByRole("menuitem", { name: /Markdown\)$/ })).not.toBeNull(); // analysis only
      expect(screen.queryByRole("menuitem", { name: /Slide outline|Technical report/ })).toBeNull();
    });

    it("says so when the story cannot be loaded, and still offers the other files", async () => {
      backendHoldsReviews(1);
      server.use(
        http.get(LATEST_STORY_URL, () => apiErrorResponse(500, "INTERNAL_ERROR", "Down.")),
      );
      await openWorkspace("Ingested");

      fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });

      expect(await screen.findByText("Review Story: could not be loaded")).toBeTruthy();
      const markdown = screen.getByRole("menuitem", { name: "Analysis (Markdown)" });
      expect(markdown.getAttribute("aria-disabled")).toBeNull();
    });

    it("does not load the story until the menu is opened", async () => {
      backendHoldsReviews(1);
      let storyRequests = 0;
      server.use(
        http.get(LATEST_STORY_URL, () => {
          storyRequests += 1;
          return jsonResponse({ story: null, job: null });
        }),
      );
      await openWorkspace("Ingested");

      expect(storyRequests).toBe(0);
      fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });
      await waitFor(() => expect(storyRequests).toBe(1));
    });
  });
});

// S2-002 / S2-018: moving to another target shows only that target's data.
describe("switching to another target", () => {
  const OTHER_ID = "22222222-2222-2222-2222-222222222222";
  const OTHER_URL = `${API}/api/v1/targets/${OTHER_ID}`;

  afterEach(() => {
    currentTargetId = TARGET_ID;
  });

  it("shows the new target's name and reviews and none of the previous target's", async () => {
    const completed = ingestionRun({ target_id: TARGET_ID, status: "COMPLETED" });
    backendHas(completed);
    server.use(
      http.get(REVIEWS_URL, () =>
        jsonResponse(reviewPage([review({ id: "a-1", review_text: "The battery life is short" })])),
      ),
      http.get(OTHER_URL, () =>
        jsonResponse(target({ id: OTHER_ID, name: "Service Cafe", ingestion_status: "COMPLETED" })),
      ),
      http.get(`${OTHER_URL}/ingestion-runs/latest`, () =>
        jsonResponse({
          run: ingestionRun({ target_id: OTHER_ID, status: "COMPLETED" }),
          skipped_reasons: [],
        }),
      ),
      http.get(`${OTHER_URL}/reviews`, () =>
        jsonResponse(
          reviewPage([review({ id: "b-1", review_text: "Customer service was great" })]),
        ),
      ),
    );
    const { rerender } = render(<TargetWorkspacePage />, { wrapper: queryWrapper() });
    await screen.findByText("The battery life is short");

    currentTargetId = OTHER_ID;
    rerender(<TargetWorkspacePage />);

    await screen.findByRole("heading", { name: "Service Cafe" });
    await screen.findByText("Customer service was great");
    expect(screen.queryByText("The battery life is short")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Joe's Pizza" })).toBeNull();
  });
});

// S3-004: a returning user reopens a saved target. Everything comes from the backend
// (each render gets a fresh query client), so nothing depends on an earlier visit.
describe("reopening a saved target", () => {
  it("restores its name, source, ingestion state, reviews and summary", async () => {
    backendHas(ingestionRun({ target_id: TARGET_ID, status: "COMPLETED" }));
    server.use(
      http.get(REVIEWS_URL, () => jsonResponse(reviewPage([review()], { total: 1 }))),
      http.get(`${TARGET_URL}/summary`, () =>
        jsonResponse({
          review_count: 1,
          average_rating: 5,
          rating_counts: [0, 0, 0, 0, 1].map((count, i) => ({ rating: i + 1, count })),
        }),
      ),
    );

    await openWorkspace("Ingested");

    // Name and source.
    expect(screen.getByRole("link", { name: /google\.com\/maps/ }).getAttribute("href")).toBe(
      target().source_url,
    );
    // Saved reviews (the Reviews tab opens first for an ingested target).
    await screen.findByText("Great slice, friendly staff.");
    // Ingestion summary.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ingestion" }));
    const card = await screen.findByRole("region", { name: /Review summary for Joe's Pizza/ });
    expect(await within(card).findByText("1 review")).toBeTruthy();
  });
});

// S3-005: deleting the target, after the user confirms.
describe("deleting the target", () => {
  const completedRun = ingestionRun({ target_id: TARGET_ID, status: "COMPLETED" });

  beforeEach(() => {
    router.replace.mockClear();
    refreshSidebar.mockClear();
    showToast.mockClear();
  });

  // Opens the workspace for a target with 42 saved reviews and opens the delete dialog.
  async function openDeleteDialog() {
    backendHas(completedRun);
    server.use(http.get(REVIEWS_URL, () => jsonResponse(reviewPage([review()], { total: 42 }))));
    await openWorkspace("Ingested");
    await screen.findByText("Great slice, friendly staff.");
    fireEvent.click(screen.getByRole("button", { name: "Delete Analysis" }));
    return screen.findByRole("alertdialog");
  }

  function deleteReturns(respond: () => Response | Promise<Response>) {
    const remove = vi.fn(respond);
    server.use(http.delete(TARGET_URL, remove));
    return remove;
  }

  it("the dialog names the target and lists what will be removed", async () => {
    const dialog = await openDeleteDialog();

    within(dialog).getByRole("heading", { name: "Delete Joe's Pizza?" });
    within(dialog).getByText(/Permanently delete this analysis and its saved data/);
    const removed = within(dialog)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(removed).toEqual([
      "Analysis: Joe's Pizza",
      "Saved source URL",
      "All 42 persisted reviews",
      "Q&A history",
      "Ingestion summary",
    ]);
  });

  it("the close button closes the dialog and deletes nothing", async () => {
    const remove = deleteReturns(() => new HttpResponse(null, { status: 204 }));
    const dialog = await openDeleteDialog();

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(remove).not.toHaveBeenCalled();
  });

  it("confirming deletes it, reloads the sidebar and goes to the target list", async () => {
    const remove = deleteReturns(() => new HttpResponse(null, { status: 204 }));
    const dialog = await openDeleteDialog();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Analysis" }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/targets"));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(refreshSidebar).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("Analysis deleted.");
  });

  it("still leaves the deleted page when reloading the sidebar fails", async () => {
    deleteReturns(() => new HttpResponse(null, { status: 204 }));
    refreshSidebar.mockRejectedValueOnce(new Error("offline"));
    const dialog = await openDeleteDialog();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Analysis" }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/targets"));
    expect(showToast).toHaveBeenCalledWith("Analysis deleted.");
  });

  it("cancel closes the dialog and deletes nothing", async () => {
    const remove = deleteReturns(() => new HttpResponse(null, { status: 204 }));
    const dialog = await openDeleteDialog();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(remove).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    screen.getByRole("heading", { name: "Joe's Pizza" });
  });

  it("a failed delete keeps the dialog open with the reason, and the target stays", async () => {
    deleteReturns(() => apiErrorResponse(500, "INTERNAL", "Something went wrong on our side."));
    const dialog = await openDeleteDialog();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Analysis" }));

    expect(await within(dialog).findByRole("alert")).toHaveProperty(
      "textContent",
      "Something went wrong on our side.",
    );
    expect(router.replace).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    screen.getByText("Great slice, friendly staff.");
  });

  it("a target that is already gone counts as deleted", async () => {
    deleteReturns(() => apiErrorResponse(404, "NOT_FOUND", "Target not found."));
    const dialog = await openDeleteDialog();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Analysis" }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/targets"));
    expect(refreshSidebar).toHaveBeenCalled();
  });
});
