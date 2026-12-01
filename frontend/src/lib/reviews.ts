// A target's saved reviews. Reviewer names are never stored or sent.
// The types are generated from the backend (npm run api:generate), so they can't drift.
import type {
  ListTargetReviewsParams,
  ReviewPage as GeneratedReviewPage,
  ReviewResponse,
} from "@/lib/generated/api";
import { filterParams, NO_FILTERS, type ReviewFilters } from "@/lib/review-filters";

export type Review = ReviewResponse;
// One page of a target's reviews. The endpoint is paginated (coding-standards.md §5):
// items is one page, not everything, and total counts all of the target's reviews.
export type ReviewPage = GeneratedReviewPage;

// Reviews per page in the workspace; the server sends one page at a time
// (the endpoint allows up to 100).
export const REVIEWS_PAGE_SIZE = 12;

const LONG_REVIEW_LENGTH = 280;

// page is 0 for the first page; the server skips page * REVIEWS_PAGE_SIZE reviews.
// around: a review id. The server then returns the page that holds that review, so a
// link to one review (e.g. from a Q&A source) opens on the right page.
// filters (S3-016): only the matching reviews; pages and total then follow the filter.
export function reviewPageParams(
  page: number,
  around?: string,
  filters: ReviewFilters = NO_FILTERS,
): ListTargetReviewsParams {
  return {
    limit: REVIEWS_PAGE_SIZE,
    offset: page * REVIEWS_PAGE_SIZE,
    ...(around ? { around } : {}),
    ...filterParams(filters),
  };
}

export function isLongReview(text: string): boolean {
  return text.length > LONG_REVIEW_LENGTH;
}

// e.g. "Oct 12, 2026"
export function formatReviewDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// The saved-reviews line in the Delete Analysis and Clear Q&A History dialogs (S3-005,
// S3-008): "All 42 persisted reviews". null while the count loads or when there are none,
// so the dialog never states a number it doesn't have.
export function persistedReviewsLabel(total: number | null): string | null {
  if (!total) return null;
  return total === 1 ? "The 1 persisted review" : `All ${total} persisted reviews`;
}
