"""Review Story jobs (table: review_stories). The API queues them, the worker makes them.

Job lifecycle (the same shape as ingestion runs):

    QUEUED ──► RUNNING ──► COMPLETED   (content saved)
       ▲ │          └──────► FAILED    (error code, content stays null)
       │ └─────────────────► FAILED    (TIMEOUT: waited too long)
       └──── retry() ◄────── FAILED    (the same job again; its stage_results are kept)

    API (app/api/stories.py)              worker (app/worker.py)
    create_job, latest_completed,         claim_next_queued, target_for,
    newest_job, list_for_target, get,     stage_results, save_stage_result,
    retry, delete                         complete, fail, finish_stale_jobs

Rules this module enforces, with the database having the final say:
- OWNERSHIP: every API method is scoped to a target the user owns. Another user's
  story is None (the API answers 404), the same as a missing one.
- ONE ACTIVE JOB per target: review_stories_one_active_per_target_idx. A clash is
  StoryInProgressError (409).
- ONE STORY PER MONTH per analysis (calendar month, UTC): review_stories_one_per_month_idx.
  A FAILED job does not count, so the user can try again. A clash is
  StoryLimitReachedError (409).
- STUCK JOBS DON'T BLOCK: an active job with no progress for STALE_JOB_AFTER (e.g. the
  worker was stopped by a deploy) is failed with TIMEOUT before a new job is queued,
  and by the worker on every pass. That frees both the active slot and the month.
- PARTIAL RESULTS ARE KEPT while a job is unfinished: each model step's output is
  saved in stage_results as soon as it finishes, and a retry keeps them, so the
  worker skips the steps that already worked. They are cleared when the job
  completes. Only the newest job can be retried, so a retry never reuses old
  results. stage_results is never returned by the API.
- NO WORK AFTER A TIMEOUT: saving a step or the story raises ConflictError once the
  job is no longer RUNNING, so a worker whose job timed out stops at its next step.
- The unique indexes are the only check: a clash is turned into the matching 409 by
  the index's name, so there is no second copy of either rule in Python.
"""

from datetime import timedelta
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from app.core.errors import (
    ConflictError,
    NotFoundError,
    StoryInProgressError,
    StoryLimitReachedError,
)
from app.repositories.targets import TargetRepository
from app.schemas.stories import StoryContent, StoryErrorCode

# An active job with no progress for this long is failed with TIMEOUT. A story makes
# its model calls one at a time, which takes a few minutes.
STALE_JOB_AFTER = timedelta(minutes=10)

_ACTIVE_INDEX = "review_stories_one_active_per_target_idx"
_MONTH_INDEX = "review_stories_one_per_month_idx"

# Everything ReviewStoryJob reports. Lists and progress checks don't need content.
_JOB_COLUMNS = """
    s.id, s.target_id, s.status, s.queued_at, s.started_at, s.finished_at, s.error_code
"""
_STORY_COLUMNS = _JOB_COLUMNS + ", s.content"

# Joins a job to its target, so a query only sees the given owner's stories.
_OWNED = """
    from public.review_stories s
    join public.analysis_targets t on t.id = s.target_id
   where s.target_id = %(target)s and t.owner_id = %(owner)s
"""


class ReviewStoryRepository:
    def __init__(self, conn: psycopg.Connection):
        self._conn = conn
        self._targets = TargetRepository(conn)

    # --- Used by the API -----------------------------------------------------------

    def create_job(self, target_id: UUID | str, owner_id: UUID | str) -> dict:
        """Queue a story job (QUEUED). NotFoundError if the user does not own the
        target, StoryInProgressError if a job is active, StoryLimitReachedError if
        the target already has a story this month."""
        self._targets.get_owned(target_id, owner_id)
        self._fail_stale(target_id, ("QUEUED", "RUNNING"))
        return self._insert_or_clash(
            f"""
            insert into public.review_stories as s (target_id)
            values (%s)
            returning {_JOB_COLUMNS}
            """,
            (target_id,),
        )

    def latest_completed(
        self, target_id: UUID | str, owner_id: UUID | str
    ) -> dict | None:
        """The newest COMPLETED story, with its content."""
        return self._conn.execute(
            f"""
            select {_STORY_COLUMNS} {_OWNED}
               and s.status = 'COMPLETED'
             order by s.finished_at desc
             limit 1
            """,
            {"target": target_id, "owner": owner_id},
        ).fetchone()

    def newest_job(self, target_id: UUID | str, owner_id: UUID | str) -> dict | None:
        """The newest job, whatever its status."""
        return self._conn.execute(
            f"select {_JOB_COLUMNS} {_OWNED} order by s.queued_at desc limit 1",
            {"target": target_id, "owner": owner_id},
        ).fetchone()

    def list_for_target(
        self, target_id: UUID | str, owner_id: UUID | str
    ) -> list[dict]:
        """Every job, newest first. A target has few, so there are no pages."""
        return self._conn.execute(
            f"select {_JOB_COLUMNS} {_OWNED} order by s.queued_at desc",
            {"target": target_id, "owner": owner_id},
        ).fetchall()

    def get(
        self, target_id: UUID | str, story_id: UUID | str, owner_id: UUID | str
    ) -> dict | None:
        """One job with its content (null unless COMPLETED), or None."""
        return self._conn.execute(
            f"select {_STORY_COLUMNS} {_OWNED} and s.id = %(story)s",
            {"target": target_id, "owner": owner_id, "story": story_id},
        ).fetchone()

    def retry(
        self, target_id: UUID | str, story_id: UUID | str, owner_id: UUID | str
    ) -> dict:
        """Queue the target's newest job again if it FAILED, keeping its
        stage_results so the worker skips the steps that finished. It counts for the
        month it is retried in. ConflictError unless it is the newest job and FAILED
        (an older failure would reuse old results), StoryInProgressError or
        StoryLimitReachedError as for create_job."""
        self._targets.get_owned(target_id, owner_id)
        self._fail_stale(target_id, ("QUEUED", "RUNNING"))
        row = self._insert_or_clash(
            f"""
            update public.review_stories s
               set status = 'QUEUED', queued_at = now(), started_at = null,
                   finished_at = null, error_code = null
             where s.id = %(story)s and s.target_id = %(target)s
               and s.status = 'FAILED'
               and s.id = (select id from public.review_stories
                            where target_id = %(target)s
                            order by queued_at desc
                            limit 1)
            returning {_JOB_COLUMNS}
            """,
            {"story": story_id, "target": target_id},
        )
        if row is None:
            raise ConflictError("Only the newest story can be retried, if it failed.")
        return row

    def delete(
        self, target_id: UUID | str, story_id: UUID | str, owner_id: UUID | str
    ) -> None:
        """Delete one job. The API refuses an active one before calling this.
        ConflictError for the story that uses this month's slot: deleting it would
        let the user make another, around the one-a-month limit. A failed job, or a
        story from an earlier month, can be deleted."""
        deleted = self._conn.execute(
            """
            delete from public.review_stories s
             using public.analysis_targets t
             where t.id = s.target_id and t.owner_id = %(owner)s
               and s.target_id = %(target)s and s.id = %(story)s
               and (s.status = 'FAILED'
                    or s.month <> date_trunc('month', now() at time zone 'UTC')::date)
            returning s.id
            """,
            {"target": target_id, "owner": owner_id, "story": story_id},
        ).fetchone()
        if deleted is None and self.get(target_id, story_id, owner_id) is not None:
            raise ConflictError(
                "This month's story can't be deleted. It can be deleted from the 1st "
                "of next month."
            )

    # --- Used by the worker --------------------------------------------------------

    def claim_next_queued(self) -> dict | None:
        """Take the oldest QUEUED job and mark it RUNNING, or None. SKIP LOCKED: two
        workers asking at once never get the same job."""
        return self._conn.execute(
            f"""
            update public.review_stories s
               set status = 'RUNNING', started_at = now()
             where s.id = (
                    select id from public.review_stories
                     where status = 'QUEUED'
                     order by queued_at
                     limit 1
                       for update skip locked
                   )
            returning {_JOB_COLUMNS}
            """
        ).fetchone()

    def target_for(self, story_id: UUID | str) -> dict:
        """The analysis a job belongs to, with its owner (id, owner_id, name,
        platform), for the worker. NotFoundError if the job does not exist."""
        row = self._conn.execute(
            """
            select t.id, t.owner_id, t.name, t.platform
              from public.review_stories s
              join public.analysis_targets t on t.id = s.target_id
             where s.id = %s
            """,
            (story_id,),
        ).fetchone()
        if row is None:
            raise NotFoundError("Story not found.")
        return row

    def stage_results(self, story_id: UUID | str) -> dict:
        """The model steps this job already finished, by step name, e.g.
        {"phases": ...}. Empty for a new job."""
        row = self._conn.execute(
            "select stage_results from public.review_stories where id = %s",
            (story_id,),
        ).fetchone()
        return {} if row is None else row["stage_results"]

    def save_stage_result(
        self, story_id: UUID | str, step: str, result: object
    ) -> None:
        """Save one finished model step's output (JSON-ready, review ids not labels),
        so a retry skips it. ConflictError if the job is no longer RUNNING (timed out
        or deleted), so the worker stops instead of spending more model calls."""
        row = self._conn.execute(
            """
            update public.review_stories
               set stage_results = stage_results || jsonb_build_object(%s::text, %s::jsonb)
             where id = %s and status = 'RUNNING'
            returning id
            """,
            (step, Jsonb(result), story_id),
        ).fetchone()
        if row is None:
            raise ConflictError("Only a running story can save its progress.")

    def complete(self, story_id: UUID | str, content: StoryContent) -> None:
        """Save a RUNNING job's finished story and clear its stage_results.
        ConflictError if it is not RUNNING (e.g. it was timed out meanwhile), so a
        late result is never saved."""
        row = self._conn.execute(
            """
            update public.review_stories
               set status = 'COMPLETED', finished_at = now(), content = %s,
                   stage_results = '{}'::jsonb
             where id = %s and status = 'RUNNING'
            returning id
            """,
            (Jsonb(content.model_dump(mode="json")), story_id),
        ).fetchone()
        if row is None:
            raise ConflictError("Only a running story can be completed.")

    def fail(self, story_id: UUID | str, error_code: StoryErrorCode) -> None:
        """End an active job as FAILED. The previous completed story is untouched."""
        self._conn.execute(
            """
            update public.review_stories
               set status = 'FAILED', finished_at = now(), error_code = %s
             where id = %s and status in ('QUEUED', 'RUNNING')
            """,
            (error_code, story_id),
        )

    def finish_stale_jobs(self) -> int:
        """Fail every RUNNING job, on any target, with no progress for
        STALE_JOB_AFTER. The worker calls this on every pass. A QUEUED job is still
        waiting for the worker, so it is left alone here."""
        return self._fail_stale(None, ("RUNNING",))

    # --- Helpers -------------------------------------------------------------------

    def _fail_stale(
        self, target_id: UUID | str | None, statuses: tuple[str, ...]
    ) -> int:
        return self._conn.execute(
            """
            update public.review_stories
               set status = 'FAILED', finished_at = now(), error_code = 'TIMEOUT'
             where status = any(%(statuses)s)
               and coalesce(started_at, queued_at) < now() - %(after)s
               and (%(target)s::uuid is null or target_id = %(target)s::uuid)
            """,
            {"statuses": list(statuses), "after": STALE_JOB_AFTER, "target": target_id},
        ).rowcount

    def _insert_or_clash(self, sql: str, params: tuple) -> dict | None:
        """Run an insert or requeue in a savepoint, so a unique-index clash doesn't
        abort the caller's transaction, and turn the clash into the matching 409."""
        try:
            with self._conn.transaction():
                return self._conn.execute(sql, params).fetchone()
        except psycopg.errors.UniqueViolation as error:
            if error.diag.constraint_name == _ACTIVE_INDEX:
                raise StoryInProgressError() from None
            if error.diag.constraint_name == _MONTH_INDEX:
                raise StoryLimitReachedError(
                    "This analysis already has a story this month. "
                    "A new one can be made from the 1st of next month."
                ) from None
            raise
