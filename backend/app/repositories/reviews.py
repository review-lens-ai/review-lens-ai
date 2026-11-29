"""S1-022: persist normalized reviews and read them back (table: reviews).

How the ingestion pipeline (S1-019 to S1-023) uses this module:

    result = normalize_pages(pages)
    saved = reviews.bulk_insert(run_id, target_id, owner_id, result.reviews)
    reviews.save_rejections(run_id, target_id, owner_id, result.rejected)
    runs.mark_succeeded(run_id, saved, len(result.rejected))

Rules this module enforces:
- OWNERSHIP: FastAPI bypasses Row Level Security, so every method checks the owner
  through the parent target first. Another user's target is NotFoundError, exactly
  like a missing one, so IDs cannot be probed.
- RUNNING RUNS ONLY: reviews and rejections are saved only while their run is
  RUNNING (InvalidRunTransitionError otherwise), so nothing can be added to a run
  that is queued or already finished. Ownership is checked first, so another
  user's run is a 404 whatever its state.
- DUPLICATES (S3-011): a review is the same source review when it has the same
  source_review_id (SerpApi's review_id) within the target; the unique key
  reviews_target_id_source_review_id_key enforces it. A re-fetched review never
  gets a second row, however many refreshes return it. A review with no
  source_review_id is always saved: nothing proves it is a duplicate, and SerpApi
  sends a review_id with every review.
- EDITS (S3-010): a re-fetched review whose text, rating or edit date
  (source_metadata.edited_at) changed is updated in place, and its embedding
  cleared so the EMBED step redoes it. run_id keeps the run that first saw it.
  Anything else is left exactly as it was.
- COUNTS: bulk_insert returns the rows actually inserted, so a run never reports
  reviews it did not store.
- HISTORY: nothing here deletes reviews, and the only update is EDITS, inside the
  run's transaction, so a failed run cannot remove or change what earlier runs saved.
- ACTIVE DATASET (S2-008): a target's dataset is every review saved for it, from
  every run (`where target_id = %s`). The reviews list, the summary and the Q&A
  context all read that same set, so the numbers on the Summary tab describe exactly
  the reviews Q&A will use. Never derive them from a run's counters (one run only),
  the raw provider pages, the browser, or the model.
"""

from dataclasses import dataclass
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from app.core.errors import NotFoundError
from app.repositories.ingestion_runs import InvalidRunTransitionError
from app.repositories.targets import TargetRepository
from app.schemas.reviews import ReviewCreate
from app.services.normalize_reviews import RejectedRecord
from app.services.qa.tools.review_filter import ReviewFilter

# The order of a target's reviews: newest first. The list and page_offset_of both use
# it, so a link to a review opens on the page the list would show it on.
# id last: pages never overlap or skip a review.
NEWEST_FIRST = "reviewed_at desc nulls last, created_at desc, id"

# No filter: every review of the target.
_ALL = ReviewFilter()


def where_clause(
    target_id: UUID | str,
    review_filter: ReviewFilter,
    review_ids: list[UUID] | None = None,
) -> tuple[str, list]:
    """SQL after "where", and its parameters, for one target and one filter.

    The one definition of a filter, shared by the reviews list (S3-016) and the
    Q&A tools (review_search), so both mean the same thing by "1 to 2 stars" or
    "reviewed since". target_id is always the first condition and is never taken
    from the filter. Every condition is ANDed. A review with no date never matches
    a date condition (reviewed_at is NULL, and NULL >= x is not true).

    review_ids (S3-014) keeps only those reviews, e.g. the ones behind one Q&A
    answer. It is a separate argument, not a ReviewFilter field, because
    ReviewFilter is also the model's search tool schema. An id of another target
    simply matches nothing, since target_id is still the first condition.
    """
    conditions = ["target_id = %s"]
    params: list = [target_id]
    if review_ids is not None:
        conditions.append("id = any(%s::uuid[])")
        params.append([str(review_id) for review_id in review_ids])
    if review_filter.keywords is not None:
        # websearch_to_tsquery accepts any text: it never raises on odd input.
        conditions.append("search_vector @@ websearch_to_tsquery('english', %s)")
        params.append(review_filter.keywords)
    if review_filter.min_rating is not None:
        conditions.append("rating >= %s")
        params.append(review_filter.min_rating)
    if review_filter.max_rating is not None:
        conditions.append("rating <= %s")
        params.append(review_filter.max_rating)
    if review_filter.since is not None:
        conditions.append("reviewed_at >= %s")
        params.append(review_filter.since)
    if review_filter.until is not None:
        conditions.append("reviewed_at < %s")
        params.append(review_filter.until)
    return " and ".join(conditions), params


@dataclass(frozen=True)
class SavedCounts:
    """What save_reviews did with a batch. The rest were duplicates left as they were."""

    inserted: int  # new reviews
    updated: int  # reviews already saved that were edited on the source (S3-010)


def aggregate(conn: psycopg.Connection, where: str, params: list | tuple) -> dict:
    """Count, average, per-star counts and date range of the reviews `where` selects.

    The one place these numbers are calculated. The summary card and the briefing
    call it for a whole target (summary_for_target); the Q&A tools call it for a
    filtered subset (where_clause). So a tool's numbers for "every
    review" always match the screen.

    `where` is SQL written by our code, never by a user or the model; values go in
    `params`. It must start with "target_id = %s".

    Returns {"review_count": int, "average_rating": float | None,
    "rating_counts": [{"rating": 1, "count": n}, ... up to 5],
    "first_reviewed_at": datetime | None, "last_reviewed_at": datetime | None}.
    Every rating from 1 to 5 is listed, with 0 when no review has it.
    average_rating is None when no review matches, and is rounded to 2 decimal
    places. The dates are the oldest and newest review dates; reviews without a
    date are left out of them, and both are None when no review has a date.
    """
    row = conn.execute(
        f"""
        select count(*) as review_count,
               round(avg(rating), 2) as average_rating,
               count(*) filter (where rating = 1) as r1,
               count(*) filter (where rating = 2) as r2,
               count(*) filter (where rating = 3) as r3,
               count(*) filter (where rating = 4) as r4,
               count(*) filter (where rating = 5) as r5,
               min(reviewed_at) as first_reviewed_at,
               max(reviewed_at) as last_reviewed_at
          from public.reviews
         where {where}
        """,
        params,
    ).fetchone()
    average = row["average_rating"]
    return {
        "review_count": row["review_count"],
        "average_rating": None if average is None else float(average),
        "rating_counts": [
            {"rating": rating, "count": row[f"r{rating}"]} for rating in range(1, 6)
        ],
        "first_reviewed_at": row["first_reviewed_at"],
        "last_reviewed_at": row["last_reviewed_at"],
    }


class ReviewRepository:
    def __init__(self, conn: psycopg.Connection):
        self._conn = conn
        self._targets = TargetRepository(conn)

    def bulk_insert(
        self,
        run_id: UUID | str,
        target_id: UUID | str,
        owner_id: UUID | str,
        reviews: list[ReviewCreate],
    ) -> int:
        """Save a run's reviews, all or nothing. Returns how many were new."""
        return self.save_reviews(run_id, target_id, owner_id, reviews).inserted

    def save_reviews(
        self,
        run_id: UUID | str,
        target_id: UUID | str,
        owner_id: UUID | str,
        reviews: list[ReviewCreate],
    ) -> SavedCounts:
        """Save a run's reviews, all or nothing: insert new ones, update edited
        ones (S3-010), leave the rest. Returns how many were inserted and updated."""
        self._require_owned_run(run_id, target_id, owner_id)
        inserted = updated = 0
        with self._conn.transaction():
            for review in reviews:
                row = self._conn.execute(
                    """
                    insert into public.reviews (
                        target_id, run_id, rating, review_text, mapping_version,
                        reviewed_at, source_review_id, source_url, source_metadata
                    )
                    values (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    on conflict (target_id, source_review_id) do update
                       set rating = excluded.rating,
                           review_text = excluded.review_text,
                           mapping_version = excluded.mapping_version,
                           reviewed_at = excluded.reviewed_at,
                           source_url = excluded.source_url,
                           source_metadata = excluded.source_metadata,
                           embedding = null
                     where (reviews.rating, reviews.review_text,
                            reviews.source_metadata ->> 'edited_at')
                           is distinct from
                           (excluded.rating, excluded.review_text,
                            excluded.source_metadata ->> 'edited_at')
                    -- xmax is 0 for a row this statement inserted, not for one
                    -- it updated. A duplicate that did not change returns no row.
                    returning (xmax = 0) as inserted
                    """,
                    (
                        target_id,
                        run_id,
                        review.rating,
                        review.review_text,
                        review.mapping_version,
                        review.reviewed_at,
                        review.source_review_id,
                        review.source_url,
                        Jsonb(review.source_metadata),
                    ),
                ).fetchone()
                if row is None:
                    continue
                if row["inserted"]:
                    inserted += 1
                else:
                    updated += 1
        return SavedCounts(inserted=inserted, updated=updated)

    def save_rejections(
        self,
        run_id: UUID | str,
        target_id: UUID | str,
        owner_id: UUID | str,
        rejected: list[RejectedRecord],
    ) -> None:
        """Record the source rows this run skipped and why, all or nothing."""
        self._require_owned_run(run_id, target_id, owner_id)
        with self._conn.transaction():
            for record in rejected:
                self._conn.execute(
                    """
                    insert into public.ingestion_rejections (run_id, reason, raw_record)
                    values (%s, %s, %s)
                    """,
                    (run_id, str(record.reason), Jsonb(record.raw_record)),
                )

    def list_for_target(
        self,
        target_id: UUID | str,
        owner_id: UUID | str,
        *,
        limit: int | None = None,
        offset: int = 0,
        review_filter: ReviewFilter = _ALL,
        review_ids: list[UUID] | None = None,
    ) -> list[dict]:
        """Reviews of a target the user owns, newest first; otherwise NotFoundError.
        limit=None returns them all. review_filter (S3-016) and review_ids (S3-014)
        keep only the matching reviews; they only read, never change a review."""
        self._targets.get_owned(target_id, owner_id)
        where, params = where_clause(target_id, review_filter, review_ids)
        return self._conn.execute(
            f"""
            select id, target_id, run_id, rating, review_text, mapping_version,
                   reviewed_at, source_review_id, source_url, source_metadata,
                   created_at
              from public.reviews
             where {where}
             order by {NEWEST_FIRST}
             limit %s offset %s
            """,
            [*params, limit, offset],
        ).fetchall()

    def page_offset_of(
        self,
        target_id: UUID | str,
        owner_id: UUID | str,
        review_id: UUID | str,
        *,
        limit: int,
        review_filter: ReviewFilter = _ALL,
        review_ids: list[UUID] | None = None,
    ) -> int:
        """Offset of the page that holds one review, in the same order as
        list_for_target with the same filter. NotFoundError if the target is not the
        user's or the review is not in it, or does not match the filter (the cases
        look the same to the caller)."""
        self._targets.get_owned(target_id, owner_id)
        where, params = where_clause(target_id, review_filter, review_ids)
        row = self._conn.execute(
            f"""
            select position from (
              select id,
                     row_number() over (order by {NEWEST_FIRST}) - 1 as position
                from public.reviews
               where {where}
            ) ranked
             where id = %s
            """,
            [*params, review_id],
        ).fetchone()
        if row is None:
            raise NotFoundError("Review not found.")
        return row["position"] // limit * limit

    def seen_review_ids_for_target(
        self, target_id: UUID | str, owner_id: UUID | str
    ) -> set[str]:
        """S3-009: every source review_id this target has seen, saved or rejected,
        so a refresh knows where the reviews it already has begin. A rating-only
        review is rejected on every run; without the rejections here, a page that
        holds one would never count as already seen. NotFoundError if the user
        does not own the target."""
        self._targets.get_owned(target_id, owner_id)
        rows = self._conn.execute(
            """
            select source_review_id as review_id
              from public.reviews
             where target_id = %(target)s and source_review_id is not null
            union
            select j.raw_record ->> 'review_id'
              from public.ingestion_rejections j
              join public.ingestion_runs r on r.id = j.run_id
             where r.target_id = %(target)s
               and jsonb_typeof(j.raw_record) = 'object'
               and j.raw_record ->> 'review_id' is not null
            """,
            {"target": target_id},
        ).fetchall()
        return {row["review_id"] for row in rows}

    def count_for_target(
        self,
        target_id: UUID | str,
        owner_id: UUID | str,
        review_filter: ReviewFilter = _ALL,
        review_ids: list[UUID] | None = None,
    ) -> int:
        """How many reviews a target the user owns has, or how many match
        review_filter and review_ids; otherwise NotFoundError."""
        self._targets.get_owned(target_id, owner_id)
        where, params = where_clause(target_id, review_filter, review_ids)
        return self._conn.execute(
            f"select count(*) as total from public.reviews where {where}",
            params,
        ).fetchone()["total"]

    def summary_for_target(self, target_id: UUID | str, owner_id: UUID | str) -> dict:
        """S2-008: the summary of a target's active dataset (every saved review), in
        the shape `aggregate` returns; otherwise NotFoundError."""
        self._targets.get_owned(target_id, owner_id)
        return aggregate(self._conn, "target_id = %s", (target_id,))

    def without_embedding(
        self,
        *,
        limit: int,
        target_id: UUID | str | None = None,
        after: UUID | None = None,
    ) -> list[dict]:
        """Up to `limit` reviews with no embedding yet ({id, review_text}), of one
        target or of every target, in id order and after the id `after` if given
        (so a caller can move past a batch it skipped). Only the ingestion worker and the backfill call
        this; neither acts for a user, so there is no owner check (like
        TargetRepository.get_for_run)."""
        return self._conn.execute(
            """
            select id, review_text
              from public.reviews
             where embedding is null
               and (%(target_id)s::uuid is null or target_id = %(target_id)s::uuid)
               and (%(after)s::uuid is null or id > %(after)s::uuid)
             order by id
             limit %(limit)s
            """,
            {"target_id": target_id, "after": after, "limit": limit},
        ).fetchall()

    def save_embeddings(self, embeddings: list[tuple[UUID, list[float]]]) -> None:
        """Store each review's embedding. A review that already has one is left
        as it is, so saving twice changes nothing."""
        with self._conn.cursor() as cur:
            cur.executemany(
                """
                update public.reviews
                   set embedding = %s::vector
                 where id = %s and embedding is null
                """,
                [
                    (_vector_literal(vector), review_id)
                    for review_id, vector in embeddings
                ],
            )

    def _require_owned_run(
        self, run_id: UUID | str, target_id: UUID | str, owner_id: UUID | str
    ) -> None:
        """NotFoundError unless the run belongs to this target and the user owns it;
        InvalidRunTransitionError unless the run is RUNNING. The run row stays
        locked until the transaction ends, so it cannot finish mid-save."""
        row = self._conn.execute(
            """
            select r.status::text as status
              from public.ingestion_runs r
              join public.analysis_targets t on t.id = r.target_id
             where r.id = %s and r.target_id = %s and t.owner_id = %s
               for update of r
            """,
            (run_id, target_id, owner_id),
        ).fetchone()
        if row is None:
            raise NotFoundError("Target not found.")
        if row["status"] != "RUNNING":
            raise InvalidRunTransitionError(
                "Reviews can only be saved while the ingestion run is running."
            )


def _vector_literal(vector: list[float]) -> str:
    """pgvector's text form, "[0.1,0.2,...]", so no extra driver package is needed."""
    return "[" + ",".join(str(float(value)) for value in vector) + "]"
