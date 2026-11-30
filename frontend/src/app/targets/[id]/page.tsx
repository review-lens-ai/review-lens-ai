"use client";

import { Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  InboxIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  SearchXIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { EmptyState } from "@/app/_components/empty-state";
import { PlatformBadge } from "@/app/_components/platform-badge";
import { ReviewCard } from "@/app/_components/review-card";
import { ReviewSummaryCard } from "@/app/_components/review-summary-card";
import { StatusBadge } from "@/app/_components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/app/_components/ui/alert";
import { Button } from "@/app/_components/ui/button";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/app/_components/ui/tabs";
import { errorMessage, isNotFound, isUnauthorized } from "@/lib/api";
import { APP_TITLE } from "@/lib/app-title";
import { type SkippedReason, useGetTarget } from "@/lib/generated/api";
import { useDeleteTarget } from "@/lib/hooks/use-delete-target";
import { useLatestRun } from "@/lib/hooks/use-latest-run";
import { useReviews } from "@/lib/hooks/use-reviews";
import {
  formatRunTime,
  isActive,
  reviewCount,
  runDetail,
  runFailureMessage,
  skippedSummary,
  skipReasonLabel,
  type IngestionRun,
} from "@/lib/ingestion-runs";
import { hasFilters, type ReviewFilters as ReviewFilterChoice } from "@/lib/review-filters";
import { persistedReviewsLabel, REVIEWS_PAGE_SIZE, type Review } from "@/lib/reviews";
import { platformLabel, shortSource, type Target } from "@/lib/targets";
import { ExportMenu } from "./_components/export-menu";
import { ReviewFilters } from "./_components/review-filters";
import { ReviewQaPanel } from "./_components/review-qa-panel";
import { StoryPanel } from "./_components/story-panel";
import { TargetNameEditor } from "./_components/target-name-editor";

// S2-009: the header button that opens and closes the docked Q&A panel.
type QaToggle = { open: boolean; panelId: string; buttonId: string; onToggle: () => void };

// S1-019: what the ingest buttons need to start a run. S3-009: `refresh` once the target
// has reviews, so the same button reads "Refresh reviews" and adds to what is there.
type IngestAction = {
  onStart: () => void;
  starting: boolean;
  disabled: boolean;
  refresh: boolean;
};

function IngestButton({ ingest }: { ingest: IngestAction }) {
  return (
    <Button onClick={ingest.onStart} disabled={ingest.disabled}>
      {ingest.starting ? (
        <Loader2Icon className="animate-spin" aria-hidden="true" />
      ) : (
        <RefreshCwIcon aria-hidden="true" />
      )}
      {ingest.starting ? "Starting…" : ingest.refresh ? "Refresh reviews" : "Ingest reviews"}
    </Button>
  );
}

function WorkspaceSkeleton() {
  return (
    <div role="status" aria-label="Loading target" className="flex flex-col gap-6">
      <Skeleton className="h-52 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}

// next.config.ts turns on cacheComponents, so anything that reads the URL at
// runtime (useParams) must sit inside <Suspense>. The page shell renders at build
// time; the workspace fills in once the id is known.
export default function TargetWorkspacePage() {
  return (
    <Suspense fallback={<WorkspaceSkeleton />}>
      <WorkspaceForUrl />
    </Suspense>
  );
}

// The sidebar moves between targets without remounting the page. The key starts each
// target with empty state, so one target's reviews or status can never show on another.
function WorkspaceForUrl() {
  const { id } = useParams<{ id: string }>();
  // ?review=<id> opens the Reviews tab on that review (e.g. a Q&A source link).
  const focusReviewId = useSearchParams().get("review");
  // S2-009: whether the Q&A panel is open. Kept outside the key, so the panel stays open
  // on a switch while its conversation (inside the key) starts over for the new target.
  const [qaOpen, setQaOpen] = useState(false);
  return (
    <TargetWorkspace
      key={id}
      id={id}
      focusReviewId={focusReviewId}
      qaOpen={qaOpen}
      setQaOpen={setQaOpen}
    />
  );
}

function TargetWorkspace({
  id,
  focusReviewId,
  qaOpen,
  setQaOpen,
}: {
  id: string;
  focusReviewId: string | null;
  qaOpen: boolean;
  setQaOpen: (open: boolean) => void;
}) {
  // The data, each from its own hook. A 401 from any of them is handled once, by the
  // QueryProvider (redirect to /login).
  const targetQuery = useGetTarget(id);
  const latest = useLatestRun(id);
  const run = latest.run;
  const skippedReasons = latest.skippedReasons;
  // A never-ingested target has no reviews to load.
  const everIngested = Boolean(run ?? targetQuery.data?.ingestion_status);
  const reviews = useReviews(id, {
    enabled: everIngested,
    // Reviews belong to the latest run: a new or finished run reloads them from page 1.
    latestRun: latest.loaded ? run : undefined,
    focusReviewId,
  });
  // Every review saved for the target (whatever the filters), or null while they load.
  // A never-ingested target has none to wait for.
  const savedReviews = everIngested && reviews.reviews === null ? null : reviews.datasetTotal;
  const [dismissedRunId, setDismissedRunId] = useState<string | null>(null);
  // S2-009: a question came back NOT_FOUND, so the target is gone or not this user's.
  const [qaNotFound, setQaNotFound] = useState(false);
  // S2-009: the Q&A panel, docked beside the tabs. Closed until the user opens it; the
  // conversation is kept while it is closed (it stays mounted, hidden).
  const qaPanelId = useId();
  const qaButtonId = useId();
  // Opening the panel puts the cursor in the question box.
  useEffect(() => {
    if (qaOpen) document.getElementById(qaPanelId)?.querySelector("textarea")?.focus();
  }, [qaOpen, qaPanelId]);
  // S2-017: the browser tab names the active target too, so a switch shows there as well.
  useActiveTargetTitle(targetQuery.data?.name);

  // Another user's target looks exactly like a missing one.
  if (isNotFound(targetQuery.error) || isNotFound(latest.startError) || qaNotFound) {
    return (
      <EmptyState
        icon={<SearchXIcon />}
        title="Target not found"
        message="We couldn't find that target. It may have been deleted, or you may not have access."
        action={
          <Button asChild variant="outline">
            <Link href="/targets">Back to my targets</Link>
          </Button>
        }
      />
    );
  }

  if (targetQuery.error && !isUnauthorized(targetQuery.error)) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertTitle>We couldn&apos;t load this target.</AlertTitle>
        <AlertDescription>{errorMessage(targetQuery.error)}</AlertDescription>
      </Alert>
    );
  }

  const target = targetQuery.data;
  if (!target) return <WorkspaceSkeleton />;

  // Why the last start was refused. A 401 redirects and a 404 shows "not found" above.
  const startError =
    latest.startError && !isUnauthorized(latest.startError)
      ? errorMessage(latest.startError)
      : null;

  // One active run per target, so the buttons are off while one is queued or running.
  // S3-009: they stay on after a run that found nothing new. A refresh of an up-to-date
  // target costs one search, and new reviews can appear on the source at any time.
  const latestStatus = run?.status ?? target.ingestion_status;
  const ingest: IngestAction = {
    onStart: latest.start,
    starting: latest.starting,
    disabled: latest.starting || isActive(latestStatus),
    refresh: (savedReviews ?? 0) > 0 || latestStatus === "COMPLETED" || latestStatus === "PARTIAL",
  };

  // A never-ingested target opens on Ingestion, the first step of the flow (§1);
  // a target with data opens on its Reviews.
  const firstTab = target.ingestion_status || focusReviewId ? "reviews" : "ingestion";

  const qa: QaToggle = {
    open: qaOpen,
    panelId: qaPanelId,
    buttonId: qaButtonId,
    onToggle: () => setQaOpen(!qaOpen),
  };
  // Closing returns focus to the button that opened the panel.
  function closeQa() {
    setQaOpen(false);
    document.getElementById(qaButtonId)?.focus();
  }

  return (
    <Tabs defaultValue={firstTab} className="gap-6">
      <TargetContextHeader
        target={target}
        run={run}
        reviewTotal={savedReviews}
        ingest={ingest}
        qa={qa}
      />

      {run?.status === "FAILED" && (
        <RunFailedBanner
          run={run}
          reasons={skippedReasons}
          reviewsKept={savedReviews ?? 0}
          ingest={ingest}
        />
      )}
      {run?.status === "COMPLETED" && dismissedRunId !== run.id && (
        <Alert className="border-success/30 bg-success/10">
          <CircleCheckIcon aria-hidden="true" className="text-success" />
          <AlertTitle className="flex items-center justify-between gap-2 font-normal">
            {completedMessage(run, platformLabel(target.platform), savedReviews)}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setDismissedRunId(run.id)}
              className="ml-auto"
            >
              <XIcon className="size-4" aria-hidden="true" />
            </button>
          </AlertTitle>
        </Alert>
      )}

      {run?.status === "PARTIAL" && dismissedRunId !== run.id && (
        <Alert className="border-warning/30 bg-warning/10">
          <TriangleAlertIcon aria-hidden="true" className="text-warning" />
          <AlertTitle className="flex items-center justify-between gap-2 font-normal">
            {partialMessage(run, platformLabel(target.platform), savedReviews)}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setDismissedRunId(run.id)}
              className="ml-auto"
            >
              <XIcon className="size-4" aria-hidden="true" />
            </button>
          </AlertTitle>
          {/* S2-007: why records were skipped, and that they are not in the dataset. */}
          {skippedReasons.length > 0 && (
            <AlertDescription>
              Skipped: {skippedSummary(skippedReasons)}. These records were not added to your
              reviews.
            </AlertDescription>
          )}
        </Alert>
      )}

      {startError && (
        <Alert variant="destructive" className="border-destructive/30 bg-destructive/10">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle className="line-clamp-none">{startError}</AlertTitle>
        </Alert>
      )}

      {/* S2-009: with the Q&A panel open, it takes 65% and the tabs move to the other 35%,
          each scrolling on its own. Below lg the panel takes the whole width instead. */}
      <div
        className={
          qaOpen
            ? "grid items-start gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]"
            : "flex flex-col"
        }
      >
        <div
          id={qaPanelId}
          hidden={!qaOpen}
          className="h-[75dvh] min-h-112 lg:sticky lg:top-4 lg:h-[calc(100dvh-8rem)]"
        >
          <ReviewQaPanel
            target={target}
            open={qaOpen}
            reviewTotal={savedReviews}
            onNotFound={() => setQaNotFound(true)}
            onClose={closeQa}
          />
        </div>
        <div
          className={
            qaOpen
              ? "hidden min-h-112 flex-col overflow-hidden rounded-xl border bg-card lg:sticky lg:top-4 lg:flex lg:h-[calc(100dvh-8rem)]"
              : "flex flex-col"
          }
        >
          {qaOpen && <WorkspaceTabs className="shrink-0 border-b" />}
          {/* Tab content lays itself out by the room it has (container queries). */}
          <div className={qaOpen ? "@container min-h-0 flex-1 overflow-y-auto p-4" : "@container"}>
            <TabsContent value="ingestion" className="flex flex-col gap-8">
              {/* S2-006: the numbers behind the result below, from the saved reviews. Not shown
                  for a never-ingested target, where the panel below already says so. */}
              {everIngested && (
                <ReviewSummaryCard
                  targetId={id}
                  targetName={target.name}
                  platform={platformLabel(target.platform)}
                  latestRun={latest.loaded ? run : undefined}
                />
              )}
              <IngestionPanel target={target} run={run} reasons={skippedReasons} />
            </TabsContent>
            <TabsContent value="reviews">
              <ReviewsPanel
                everIngested={everIngested}
                reviews={reviews.reviews}
                matchingTotal={reviews.matchingTotal}
                datasetTotal={reviews.datasetTotal}
                filters={reviews.filters}
                onApplyFilters={reviews.applyFilters}
                page={reviews.page}
                failed={reviews.failed}
                pageLoading={reviews.pageLoading}
                pageFailed={reviews.pageFailed}
                onPage={reviews.showPage}
                highlightId={focusReviewId}
              />
            </TabsContent>
            <TabsContent value="story">
              <StoryPanel targetId={id} targetName={target.name} />
            </TabsContent>
          </div>
        </div>
      </div>
    </Tabs>
  );
}

// The browser tab reads "<target> · ReviewLens" while a target is open, and goes back
// to the app's title when the workspace closes. Next.js writes the layout's title
// (app/layout.tsx) into the head after a client-side navigation, which can land after
// this effect, e.g. when going back to a target that is already loaded. So the title is
// set again whenever the head changes, not only once.
function useActiveTargetTitle(targetName: string | undefined) {
  useEffect(() => {
    if (!targetName) return;
    const wanted = `${targetName} · ${APP_TITLE}`;
    const apply = () => {
      if (document.title !== wanted) document.title = wanted;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = APP_TITLE;
    };
  }, [targetName]);
}

// TargetContextHeader (ui-ux-standards.md §3.1): always above workspace content, so the
// user knows which target is active.
function TargetContextHeader({
  target,
  run,
  reviewTotal,
  ingest,
  qa,
}: {
  target: Target;
  run: IngestionRun | null;
  // Saved reviews, or null while they load (the delete dialog then leaves the count out).
  reviewTotal: number | null;
  ingest: IngestAction;
  qa: QaToggle;
}) {
  const status = run?.status ?? target.ingestion_status;

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-4 p-6">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-3 text-sm">
            <p className="text-muted-foreground">Active target</p>
            {/* S2-017: below lg the sidebar's target list is behind a menu button, so the
                header links to the full list. At lg and up the sidebar is always shown. */}
            <Link href="/targets" className="text-primary underline lg:hidden">
              Switch target
            </Link>
          </div>
          <TargetNameEditor target={target} />
          <div className="flex flex-wrap items-center gap-3">
            <PlatformBadge platform={target.platform} />
            <a
              href={target.source_url}
              target="_blank"
              rel="noopener noreferrer"
              title={target.source_url}
              className="inline-flex min-w-0 items-center gap-1 font-mono text-xs text-primary underline"
            >
              <span className="truncate">{shortSource(target.source_url)}</span>
              <ExternalLinkIcon className="size-3 shrink-0" aria-hidden="true" />
            </a>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            id={qa.buttonId}
            variant="outline"
            aria-expanded={qa.open}
            aria-controls={qa.panelId}
            onClick={qa.onToggle}
            className="aria-expanded:border-primary aria-expanded:bg-primary/10 aria-expanded:text-primary"
          >
            {/* While the panel is open the same button closes it, so it says where it goes. */}
            {qa.open ? (
              <ArrowLeftIcon aria-hidden="true" />
            ) : (
              <MessageSquareTextIcon aria-hidden="true" />
            )}
            {qa.open ? "Back to all reviews" : "Ask about reviews"}
          </Button>
          <IngestButton ingest={ingest} />
          <ExportMenu
            targetId={target.id}
            targetName={target.name}
            hasReviews={(reviewTotal ?? 0) > 0}
          />
          <DeleteTargetButton target={target} reviewTotal={reviewTotal} />
        </div>
      </div>

      {/* S1-023: status badge + detail line. aria-live announces status changes. */}
      <div
        aria-live="polite"
        className="flex flex-wrap items-center gap-3 border-y bg-background px-6 py-3 text-sm"
      >
        <StatusBadge status={status} />
        <span>
          {runDetail(run, reviewTotal)}
          {run?.status === "FAILED" &&
            !!reviewTotal &&
            ` · Showing ${reviewCount(reviewTotal)} from earlier runs`}
        </span>
      </div>

      {/* With the Q&A panel open, the tabs sit above their own column instead. */}
      {!qa.open && <WorkspaceTabs />}
    </div>
  );
}

// S3-005: delete this target after the user confirms. On success the page moves to the
// target list (replace, so Back does not return to a target that no longer exists).
function DeleteTargetButton({
  target,
  reviewTotal,
}: {
  target: Target;
  reviewTotal: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const onDeleted = useCallback(() => {
    toast.success("Analysis deleted.");
    router.replace("/targets");
  }, [router]);
  const { deleteTarget, deleting, error, reset } = useDeleteTarget(target.id, { onDeleted });

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          reset();
          setOpen(true);
        }}
        className="text-destructive hover:text-destructive"
      >
        <Trash2Icon aria-hidden="true" />
        Delete Analysis
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={
          <>
            Delete <em>{target.name}</em>?
          </>
        }
        description="Permanently delete this analysis and its saved data. This cannot be undone."
        confirmLabel="Delete Analysis"
        pendingLabel="Deleting…"
        pending={deleting}
        error={error}
        onConfirm={deleteTarget}
      >
        <DeletedDataList target={target} reviewTotal={reviewTotal} />
      </ConfirmDialog>
    </>
  );
}

// S3-005: what deleting removes (docs/architecture/target-deletion.md), including the
// saved Q&A history (S3-006), which is deleted with the analysis.
function DeletedDataList({ target, reviewTotal }: { target: Target; reviewTotal: number | null }) {
  const reviews = persistedReviewsLabel(reviewTotal);

  return (
    <div className="rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive">
      <p className="font-medium">This will permanently remove</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Analysis: {target.name}</li>
        <li>Saved source URL</li>
        {reviews && <li>{reviews}</li>}
        <li>Q&amp;A history</li>
        <li>Ingestion summary</li>
      </ul>
    </div>
  );
}

function WorkspaceTabs({ className = "" }: { className?: string }) {
  return (
    <TabsList variant="line" className={`h-11 px-4 ${className}`}>
      <TabsTrigger value="ingestion">Ingestion</TabsTrigger>
      <TabsTrigger value="reviews">Reviews</TabsTrigger>
      <TabsTrigger value="story">Story</TabsTrigger>
    </TabsList>
  );
}

// S1-023: the success banner. "Added", not "new": a run can bring back reviews an earlier
// run saved (skipped as duplicates), and the provider may return older reviews. total is
// everything the target has now, or null until the reviews have loaded.
function completedMessage(run: IngestionRun, platform: string, total: number | null): string {
  if (run.reviews_ingested === 0) {
    return run.reviews_duplicate > 0
      ? `Up to date: no new reviews on ${platform}.`
      : "No reviews added.";
  }
  const added = `${reviewCount(run.reviews_ingested)} added from ${platform}`;
  return total === null ? `${added}.` : `${added} · ${total} in total saved.`;
}

// S2-005: a partial run saved reviews but skipped some records. Say how many of each,
// so the skipped ones are never mistaken for ingested reviews (S2-BR-006).
function partialMessage(run: IngestionRun, platform: string, total: number | null): string {
  const added = `${reviewCount(run.reviews_ingested)} added from ${platform}`;
  const skipped = `${run.reviews_rejected} skipped as unusable`;
  return total === null
    ? `${added}, ${skipped}.`
    : `${added}, ${skipped} · ${total} in total saved.`;
}

// S1-023: a failed run is always visible and never looks like a success (§7.3).
function RunFailedBanner({
  run,
  reasons,
  reviewsKept,
  ingest,
}: {
  run: IngestionRun;
  reasons: SkippedReason[];
  reviewsKept: number;
  ingest: IngestAction;
}) {
  // S2-007: when every record was skipped, say so (and why) instead of "no reviews".
  const message = runFailureMessage(run, reasons);
  return (
    <Alert variant="destructive" className="border-destructive/30 bg-destructive/10">
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>{message.title}</AlertTitle>
      <AlertDescription>
        {message.next}
        {reviewsKept > 0 && ` Your existing ${reviewCount(reviewsKept)} are unchanged.`}
        <Button
          variant="outline"
          size="sm"
          onClick={ingest.onStart}
          disabled={ingest.disabled}
          className="mt-2"
        >
          {ingest.starting ? "Starting…" : "Try again"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

// S1-023: what each run state means, in words. The badge above already shows the
// short label, so this row explains it instead of repeating it.
const RUN_RESULT: Record<string, string> = {
  QUEUED: "Waiting for the worker to start",
  RUNNING: "Collecting reviews now",
  COMPLETED: "Every review was saved",
  PARTIAL: "Saved, with some reviews skipped as unusable",
  FAILED: "Did not finish (see the message above)",
};

function startedText(run: IngestionRun): string {
  if (run.started_at) return formatRunTime(run.started_at);
  return run.status === "FAILED" ? "Never started" : "Not started yet";
}

function IngestionPanel({
  target,
  run,
  reasons,
}: {
  target: Target;
  run: IngestionRun | null;
  reasons: SkippedReason[];
}) {
  if (!run) {
    return (
      <EmptyState
        icon={<InboxIcon />}
        title="No ingestion runs yet"
        message={`Use Ingest reviews above to collect reviews from ${platformLabel(target.platform)}. Each run's progress, counts and any error will show here.`}
      />
    );
  }

  const rows: [string, React.ReactNode][] = [
    ["Result", RUN_RESULT[run.status] ?? "Unknown"],
    ["Source", platformLabel(target.platform)],
    ["Added to queue", formatRunTime(run.queued_at)],
    // A run that failed before the worker picked it up never started, and never will.
    ["Started", startedText(run)],
    ["Finished", run.finished_at ? formatRunTime(run.finished_at) : "Not finished yet"],
    ["Reviews saved", run.reviews_ingested],
    // S3-010: saved earlier, edited on the source since, and updated by this run.
    ["Updated (edited since)", run.reviews_updated ?? 0],
    ["Skipped as unusable", run.reviews_rejected],
    // S3-009: saved or skipped by an earlier run, so not counted again.
    ["Seen in an earlier run", run.reviews_duplicate],
  ];
  // S3-009: how much of the place a refresh can still add. The provider's count includes
  // rating-only reviews, which are skipped, so it is shown on its own, not as "x of y".
  if (target.place_review_count != null) {
    rows.push([`Reviews on ${platformLabel(target.platform)}`, target.place_review_count]);
  }
  rows.push([
    "Older reviews",
    target.all_reviews_collected
      ? "All collected. Refresh looks for new ones."
      : "More to collect. Refresh adds the next batch.",
  ]);

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">Latest run</h2>
      <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-8 gap-y-3 rounded-xl border bg-card p-6 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {/* S2-007: why this run skipped records. Skipped records are not reviews. */}
      {reasons.length > 0 && (
        <div className="max-w-xl rounded-xl border bg-card p-6 text-sm">
          <h3 className="font-semibold">Why records were skipped</h3>
          <p className="mt-1 text-muted-foreground">
            These records were not added to your reviews.
          </p>
          <table className="mt-4 w-full">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="pb-2 text-left font-medium">
                  Reason
                </th>
                <th scope="col" className="pb-2 text-right font-medium">
                  Records
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {reasons.map(({ reason, count }) => {
                const label = skipReasonLabel(reason);
                return (
                  <tr key={reason}>
                    <td className="py-2 pr-4">{label.charAt(0).toUpperCase() + label.slice(1)}</td>
                    <td className="py-2 text-right font-medium tabular-nums">{count}</td>
                  </tr>
                );
              })}
            </tbody>
            {/* With more than one reason, show the total so the numbers add up. */}
            {reasons.length > 1 && (
              <tfoot>
                <tr className="border-t font-medium">
                  <td className="pt-2 pr-4">Total skipped</td>
                  <td className="pt-2 text-right tabular-nums">
                    {reasons.reduce((sum, r) => sum + r.count, 0)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </section>
  );
}

function ReviewsPanel({
  everIngested,
  reviews,
  matchingTotal,
  datasetTotal,
  filters,
  onApplyFilters,
  page,
  failed,
  pageLoading,
  pageFailed,
  onPage,
  highlightId,
}: {
  everIngested: boolean;
  reviews: Review[] | null;
  // The reviews matching the filters (all when none), and every saved review.
  matchingTotal: number;
  datasetTotal: number;
  filters: ReviewFilterChoice;
  onApplyFilters: (filters: ReviewFilterChoice) => Promise<boolean>;
  page: number;
  failed: boolean;
  pageLoading: boolean;
  pageFailed: boolean;
  onPage: (page: number) => Promise<boolean>;
  highlightId: string | null;
}) {
  const firstReviewRef = useRef<HTMLDivElement>(null);
  const filtered = hasFilters(filters);
  // No saved reviews at all. A filter that matches nothing is not this (S3-016).
  if (!everIngested || (reviews !== null && datasetTotal === 0)) {
    return (
      // The one Ingest button lives in the header above, so this only points to it.
      <EmptyState
        icon={<InboxIcon />}
        message="No reviews yet. Use Ingest reviews above to collect them from the source URL."
      />
    );
  }

  if (failed && !reviews) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertTitle>We couldn&apos;t load the reviews.</AlertTitle>
        <AlertDescription>Reload the page or try again in a few minutes.</AlertDescription>
      </Alert>
    );
  }

  if (!reviews) {
    return (
      <div role="status" aria-label="Loading reviews" className="grid gap-4 @xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-40 rounded-xl" />
        ))}
      </div>
    );
  }

  // e.g. "Showing 13–24 of 60": the range is this page, the total is every review.
  // Filtered: "Showing 1–12 of 37 matching reviews (739 in all)".
  const first = page * REVIEWS_PAGE_SIZE + 1;
  const last = page * REVIEWS_PAGE_SIZE + reviews.length;
  const hasPrevious = page > 0;
  const hasNext = last < matchingTotal;
  const filterBar = <ReviewFilters applied={filters} onApply={onApplyFilters} busy={pageLoading} />;

  if (filtered && matchingTotal === 0) {
    return (
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">Reviews</h2>
        {filterBar}
        <EmptyState
          icon={<SearchXIcon />}
          message={`No reviews match these filters. All ${reviewCount(datasetTotal)} are still saved; change or clear the filters to see them.`}
        />
      </section>
    );
  }

  // Next/Previous: once the new page is on screen, jump to its first review so it is
  // clear the page changed (the buttons sit far below the list).
  async function goToPage(target: number) {
    await onPage(target);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        firstReviewRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }),
      ),
    );
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-semibold">Reviews</h2>
          {/* S3-015: say plainly what the list holds and in what order: the complete
              saved dataset, or (S3-016) only the reviews matching the filters. Each card
              shows its own rating, text and date. */}
          <p className="text-sm text-muted-foreground">
            {filtered
              ? "Only reviews that match your filters · newest first"
              : `All ${reviewCount(datasetTotal)} saved for this target · newest first`}
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          {filtered
            ? `Showing ${first}–${last} of ${matchingTotal} matching (${datasetTotal} in all)`
            : `Showing ${first}–${last} of ${matchingTotal}`}
        </p>
      </div>
      {filterBar}
      <div
        ref={firstReviewRef}
        className="grid scroll-mt-4 items-start gap-4 @xl:grid-cols-2 @4xl:grid-cols-3"
      >
        {reviews.map((review) => (
          <ReviewCard key={review.id} review={review} highlighted={review.id === highlightId} />
        ))}
      </div>
      {pageFailed && (
        <p role="alert" className="text-sm text-destructive">
          We couldn&apos;t load that page of reviews. Try again in a few minutes.
        </p>
      )}
      {(hasPrevious || hasNext) && (
        <nav aria-label="Review pages" className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => goToPage(page - 1)}
            disabled={!hasPrevious || pageLoading}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            onClick={() => goToPage(page + 1)}
            disabled={!hasNext || pageLoading}
          >
            Next
          </Button>
        </nav>
      )}
    </section>
  );
}
