"""S3-003 Save As: copy one of the owner's targets into a new, separate target.

The copy starts with the original's current dataset: its finished ingestion
runs, their reviews (with embeddings, so search works) and their skipped-record
reasons. From then on the two are separate rows: renaming, deleting or refreshing
one never changes the other (S3-BR-005, S3-BR-006).

Not copied:
- Q&A history (public.questions): the copy starts with none.
- Queued or running runs, and any reviews they have saved so far. The copy can
  start its own run right away.
- ingestion_stages and ingestion_raw_pages: only the run that wrote them reads
  them, while it is running.

OWNERSHIP: like repositories/targets.py, this module filters by owner_id itself
(FastAPI bypasses RLS). The original is read only where id AND owner_id match,
so another user's target or a missing one is NotFoundError and nothing is
created.

Every column of the copied tables is either in a *_COPIED list or a *_SKIPPED
one; tests/db/test_save_as.py fails when a migration adds a column to neither.
"""

from uuid import UUID

import psycopg

from app.core.errors import NotFoundError
from app.repositories.targets import TargetRepository

# analysis_targets: the place and what the provider said about it, so a refresh
# of the copy goes straight to the same place. The older-review cursor too: the
# copy has the same reviews, so its refresh continues where the original stopped.
TARGET_COPIED = (
    "platform",
    "source_url",
    "source_place_id",
    "source_metadata",
    "older_page_token",
    "all_reviews_collected",
)
# Set for the copy: a new id, the owner, the new name, is_copy, and new timestamps.
TARGET_SKIPPED = ("id", "owner_id", "name", "is_copy", "created_at", "updated_at")

RUN_COPIED = (
    "status",
    "job_type",
    "queued_at",
    "started_at",
    "finished_at",
    "reviews_ingested",
    "reviews_rejected",
    "reviews_duplicate",
    "reviews_updated",
    "error_code",
    "source_metadata",
)
# A new id, the copy's target_id, and updated_at set by the database.
RUN_SKIPPED = ("id", "target_id", "updated_at")

REVIEW_COPIED = (
    "rating",
    "review_text",
    "reviewed_at",
    "source_review_id",
    "source_url",
    "source_metadata",
    "mapping_version",
    "embedding",
    "created_at",
)
# A new id, the copy's target and run ids, and search_vector, which the database
# computes from review_text.
REVIEW_SKIPPED = ("id", "target_id", "run_id", "search_vector")

REJECTION_COPIED = ("reason", "raw_record", "created_at")
REJECTION_SKIPPED = ("id", "run_id")


def _cols(columns: tuple[str, ...], prefix: str = "") -> str:
    return ", ".join(prefix + column for column in columns)


class TargetCopyRepository:
    def __init__(self, conn: psycopg.Connection):
        self._conn = conn

    def copy_owned(
        self, target_id: UUID | str, owner_id: UUID | str, name: str
    ) -> dict:
        """Copy the target `owner_id` owns into a new target called `name`, and
        return the copy. All or nothing: NotFoundError for another user's target
        or a missing one, with nothing created."""
        with self._conn.transaction():
            copy = self._conn.execute(
                f"""
                insert into public.analysis_targets
                       (owner_id, name, is_copy, {_cols(TARGET_COPIED)})
                select owner_id, %s, true, {_cols(TARGET_COPIED)}
                  from public.analysis_targets
                 where id = %s and owner_id = %s
                returning id
                """,
                (name, target_id, owner_id),
            ).fetchone()
            if copy is None:
                raise NotFoundError("Target not found.")

            # reviews point at (run_id, target_id), so the finished runs are
            # copied first with new ids, and `runs` maps each old id to its new
            # one. MATERIALIZED makes gen_random_uuid() run once per run, so the
            # runs, reviews and rejections below all see the same new id.
            self._conn.execute(
                f"""
                with runs as materialized (
                    select id as old_id, gen_random_uuid() as new_id, {_cols(RUN_COPIED)}
                      from public.ingestion_runs
                     where target_id = %(original)s
                       and status not in ('QUEUED', 'RUNNING')
                ),
                copied_runs as (
                    insert into public.ingestion_runs (id, target_id, {_cols(RUN_COPIED)})
                    select new_id, %(copy)s, {_cols(RUN_COPIED)} from runs
                ),
                copied_rejections as (
                    insert into public.ingestion_rejections (run_id, {_cols(REJECTION_COPIED)})
                    select runs.new_id, {_cols(REJECTION_COPIED, "x.")}
                      from public.ingestion_rejections x
                      join runs on runs.old_id = x.run_id
                )
                insert into public.reviews (target_id, run_id, {_cols(REVIEW_COPIED)})
                select %(copy)s, runs.new_id, {_cols(REVIEW_COPIED, "r.")}
                  from public.reviews r
                  join runs on runs.old_id = r.run_id
                 where r.target_id = %(original)s
                """,
                {"original": target_id, "copy": copy["id"]},
            )
        return TargetRepository(self._conn).get_owned(copy["id"], owner_id)
