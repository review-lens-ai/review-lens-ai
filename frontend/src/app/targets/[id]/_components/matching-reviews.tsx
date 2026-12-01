"use client";

// S3-014: the larger set of reviews behind one grounded answer. The answer's Evidence
// shows the few reviews ReviewLens cited; this opens every review it read to answer
// (the answer's matching_review_ids), in a side panel, so the user can check them.
// It is labelled as that set, apart from the complete dataset in the Reviews tab.
//
// The reviews are loaded through the owner-checked reviews endpoint with ?ids=, so
// only this target's saved reviews can come back, a page at a time.
import { useId, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { CircleAlertIcon, ListIcon } from "lucide-react";
import { ReviewCard } from "@/app/_components/review-card";
import { Alert, AlertDescription, AlertTitle } from "@/app/_components/ui/alert";
import { Button } from "@/app/_components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/app/_components/ui/sheet";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { useListTargetReviews } from "@/lib/generated/api";
import { reviewCount } from "@/lib/ingestion-runs";

const PAGE_SIZE = 10;

// reviewIds: the answer's matching_review_ids. isSubset: the answer read only part of
// the dataset. When it read everything there is no smaller set to show (the Reviews
// tab already lists it all), so nothing is rendered.
export function MatchingReviews({
  targetId,
  reviewIds,
  isSubset,
}: {
  targetId: string;
  reviewIds: string[];
  isSubset: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const titleId = useId();

  const params = { limit: PAGE_SIZE, offset: page * PAGE_SIZE, ids: reviewIds };
  const query = useListTargetReviews(targetId, params, {
    query: {
      // Only once the user opens it; the same ids always mean the same reviews.
      enabled: open,
      staleTime: Infinity,
      placeholderData: keepPreviousData,
    },
  });

  if (reviewIds.length === 0 || !isSubset) return null;

  const data = query.data;
  const first = page * PAGE_SIZE + 1;
  const last = page * PAGE_SIZE + (data?.items.length ?? 0);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        onClick={() => setOpen(true)}
      >
        <ListIcon aria-hidden="true" />
        View {reviewIds.length} matching {reviewIds.length === 1 ? "review" : "reviews"}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          className="w-full gap-0 overflow-y-auto sm:max-w-lg"
          aria-labelledby={titleId}
        >
          <SheetHeader>
            <SheetTitle id={titleId}>Reviews ReviewLens read for this answer</SheetTitle>
            <SheetDescription>
              ReviewLens read these {reviewCount(reviewIds.length)} to answer the question. The ones
              it relied on most are under Evidence. This is not the complete dataset; the Reviews
              tab lists every saved review.
            </SheetDescription>
          </SheetHeader>

          <div className="flex flex-col gap-4 px-4 pb-6">
            {query.isError && !data && (
              <Alert variant="destructive">
                <CircleAlertIcon aria-hidden="true" />
                <AlertTitle>We couldn&apos;t load these reviews.</AlertTitle>
                <AlertDescription>Try again in a few minutes.</AlertDescription>
              </Alert>
            )}
            {!data && !query.isError && (
              <div role="status" aria-label="Loading matching reviews" className="grid gap-3">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-28 rounded-xl" />
                ))}
              </div>
            )}
            {data && (
              <>
                <p className="text-sm text-muted-foreground">
                  {data.total === 0
                    ? "These reviews are no longer saved."
                    : `Showing ${first}–${last} of ${data.total}`}
                </p>
                <ul className="flex flex-col gap-3">
                  {data.items.map((review) => (
                    <li key={review.id}>
                      <ReviewCard review={review} anchor={false} />
                    </li>
                  ))}
                </ul>
                {data.total > PAGE_SIZE && (
                  <nav aria-label="Matching review pages" className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage(page - 1)}
                      disabled={page === 0 || query.isFetching}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage(page + 1)}
                      disabled={last >= data.total || query.isFetching}
                    >
                      Next
                    </Button>
                  </nav>
                )}
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
