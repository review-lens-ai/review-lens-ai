"""ReviewStoryRepository against real Postgres: the job lifecycle, one active job and
one story a month per analysis, partial results, and ownership.

The rules live in unique indexes and check constraints, so these tests go through
the database rather than a fake. Skipped without TEST_DATABASE_URL.
"""

import json
import threading
import time
import uuid
from pathlib import Path

import psycopg
import pytest

from app.core.errors import (
    ConflictError,
    NotFoundError,
    StoryInProgressError,
    StoryLimitReachedError,
)
from app.db import connect
from app.repositories.review_stories import STALE_JOB_AFTER, ReviewStoryRepository
from app.repositories.targets import TargetRepository
from app.schemas.stories import ReviewStoryResponse, StoryContent

URL = "https://www.google.com/maps/place/Joes+Pizza"
CONTRACTS = Path(__file__).parents[3] / "contracts"
CONTENT = ReviewStoryResponse.model_validate(
    json.loads((CONTRACTS / "review_story_restaurant.json").read_text())
).content
LAST_MONTH = "40 days"


@pytest.fixture
def stories(conn):
    return ReviewStoryRepository(conn)


@pytest.fixture
def owned_target(conn, make_user):
    owner = make_user()
    target = TargetRepository(conn).create(owner, "Joe's Pizza", "google_maps", URL)
    return target["id"], owner


def _running(stories, target_id, owner) -> dict:
    """A new job, claimed by the worker."""
    job = stories.create_job(target_id, owner)
    claimed = stories.claim_next_queued()
    assert claimed["id"] == job["id"]
    return claimed


def _completed(stories, target_id, owner) -> dict:
    job = _running(stories, target_id, owner)
    stories.complete(job["id"], CONTENT)
    return job


def _failed(stories, target_id, owner) -> dict:
    job = _running(stories, target_id, owner)
    stories.fail(job["id"], "MODEL_UNAVAILABLE")
    return job


def _age(conn, story_id, by) -> None:
    """Pretend a job was queued (and started and finished, if it did) `by` ago. The
    month column follows queued_at."""
    conn.execute(
        """
        update public.review_stories
           set queued_at = queued_at - %(by)s::interval,
               started_at = started_at - %(by)s::interval,
               finished_at = finished_at - %(by)s::interval
         where id = %(id)s
        """,
        {"by": by, "id": story_id},
    )


def _row(conn, story_id) -> dict | None:
    return conn.execute(
        "select status, error_code, started_at, finished_at, stage_results, month "
        "from public.review_stories where id = %s",
        (story_id,),
    ).fetchone()


def _this_month(conn):
    return conn.execute(
        "select date_trunc('month', now() at time zone 'UTC')::date as m"
    ).fetchone()["m"]


# --- creating a job -------------------------------------------------------------


def test_create_job_queues_a_job_with_nothing_started(stories, owned_target):
    target_id, owner = owned_target

    job = stories.create_job(target_id, owner)

    assert job["status"] == "QUEUED"
    assert job["target_id"] == target_id
    assert (job["started_at"], job["finished_at"], job["error_code"]) == (
        None,
        None,
        None,
    )
    assert "content" not in job and "stage_results" not in job


def test_create_job_for_another_users_target_is_not_found(
    conn, stories, owned_target, make_user
):
    target_id, _ = owned_target

    with pytest.raises(NotFoundError):
        stories.create_job(target_id, make_user())

    count = conn.execute("select count(*) as n from public.review_stories").fetchone()
    assert count["n"] == 0


@pytest.mark.parametrize("claimed", [False, True])
def test_a_second_job_while_one_is_active_is_story_in_progress(
    stories, owned_target, claimed
):
    target_id, owner = owned_target
    stories.create_job(target_id, owner)
    if claimed:
        stories.claim_next_queued()

    with pytest.raises(StoryInProgressError):
        stories.create_job(target_id, owner)


def test_a_second_story_in_the_same_month_is_limit_reached(stories, owned_target):
    target_id, owner = owned_target
    _completed(stories, target_id, owner)

    with pytest.raises(StoryLimitReachedError):
        stories.create_job(target_id, owner)


def test_a_failed_story_does_not_use_up_the_month(stories, owned_target):
    target_id, owner = owned_target
    _failed(stories, target_id, owner)

    assert stories.create_job(target_id, owner)["status"] == "QUEUED"


def test_a_story_from_last_month_does_not_block_a_new_one(conn, stories, owned_target):
    target_id, owner = owned_target
    old = _completed(stories, target_id, owner)
    _age(conn, old["id"], LAST_MONTH)

    assert stories.create_job(target_id, owner)["status"] == "QUEUED"


def test_the_month_limit_is_per_analysis(stories, owned_target, conn):
    target_id, owner = owned_target
    other = TargetRepository(conn).create(owner, "Other", "google_maps", URL + "2")
    _completed(stories, target_id, owner)

    assert stories.create_job(other["id"], owner)["status"] == "QUEUED"


def test_two_simultaneous_creates_give_one_job_and_one_story_in_progress(
    migrated_database,
):
    """Neither request can see the other's uncommitted job, so only the unique index
    can stop the second. It must become a 409, not a crash or a second job."""
    setup = connect(migrated_database)
    first, second = connect(migrated_database), connect(migrated_database)
    try:
        owner = setup.execute(
            "insert into auth.users (email) values (%s) returning id",
            (f"story-race-{uuid.uuid4().hex[:8]}@example.com",),
        ).fetchone()["id"]
        target_id = TargetRepository(setup).create(owner, "Race", "google_maps", URL)[
            "id"
        ]
        setup.commit()

        ReviewStoryRepository(first).create_job(target_id, owner)  # not committed
        outcome = {}

        def second_request():
            try:
                ReviewStoryRepository(second).create_job(target_id, owner)
                outcome["result"] = "created"
            except StoryInProgressError:
                outcome["result"] = "in progress"

        racer = threading.Thread(target=second_request)
        racer.start()
        time.sleep(0.5)  # the second insert is now waiting on the first one
        first.commit()
        racer.join(timeout=10)

        assert outcome.get("result") == "in progress"
        count = setup.execute(
            "select count(*) as n from public.review_stories where target_id = %s",
            (target_id,),
        ).fetchone()["n"]
        assert count == 1
    finally:
        for c in (first, second):
            c.rollback()
            c.close()
        setup.execute("delete from auth.users where id = %s", (owner,))
        setup.commit()
        setup.close()


# --- stuck jobs -----------------------------------------------------------------


@pytest.mark.parametrize("claimed", [False, True])
def test_a_stuck_job_is_timed_out_so_a_new_one_can_start(
    conn, stories, owned_target, claimed
):
    target_id, owner = owned_target
    if claimed:
        stuck = _running(stories, target_id, owner)
    else:
        stuck = stories.create_job(target_id, owner)
    _age(conn, stuck["id"], STALE_JOB_AFTER * 2)

    new = stories.create_job(target_id, owner)

    assert new["status"] == "QUEUED"
    old = _row(conn, stuck["id"])
    assert (old["status"], old["error_code"]) == ("FAILED", "TIMEOUT")
    assert old["finished_at"] is not None


def test_the_worker_times_out_stuck_running_jobs_only(conn, stories, make_user):
    def target():
        owner = make_user()
        return TargetRepository(conn).create(owner, "T", "google_maps", URL)[
            "id"
        ], owner

    stuck = _running(stories, *target())
    fresh = _running(stories, *target())
    waiting = stories.create_job(*target())
    for job in (stuck, waiting):
        _age(conn, job["id"], STALE_JOB_AFTER * 2)

    assert stories.finish_stale_jobs() == 1

    assert _row(conn, stuck["id"])["status"] == "FAILED"
    assert _row(conn, fresh["id"])["status"] == "RUNNING"
    assert _row(conn, waiting["id"])["status"] == "QUEUED"  # still waiting its turn


# --- reading --------------------------------------------------------------------


def test_a_saved_story_round_trips_unchanged(stories, owned_target):
    target_id, owner = owned_target
    job = _completed(stories, target_id, owner)

    story = stories.latest_completed(target_id, owner)

    assert story["id"] == job["id"]
    assert StoryContent.model_validate(story["content"]) == CONTENT


def test_latest_and_newest_tell_the_finished_story_from_the_newest_job(
    conn, stories, owned_target
):
    target_id, owner = owned_target
    done = _completed(stories, target_id, owner)
    _age(conn, done["id"], LAST_MONTH)
    failed = _failed(stories, target_id, owner)

    assert stories.latest_completed(target_id, owner)["id"] == done["id"]
    assert stories.newest_job(target_id, owner)["id"] == failed["id"]
    listed = stories.list_for_target(target_id, owner)
    assert [job["id"] for job in listed] == [failed["id"], done["id"]]


def test_with_no_jobs_the_reads_are_empty(stories, owned_target):
    target_id, owner = owned_target

    assert stories.latest_completed(target_id, owner) is None
    assert stories.newest_job(target_id, owner) is None
    assert stories.list_for_target(target_id, owner) == []


def test_partial_results_are_never_read_by_the_api_methods(stories, owned_target):
    target_id, owner = owned_target
    job = _running(stories, target_id, owner)
    stories.save_stage_result(job["id"], "phases", [{"name": "Ordering"}])

    for row in (
        stories.newest_job(target_id, owner),
        stories.get(target_id, job["id"], owner),
        *stories.list_for_target(target_id, owner),
    ):
        assert "stage_results" not in row


def test_another_users_stories_are_invisible(stories, owned_target, make_user):
    target_id, owner = owned_target
    job = _completed(stories, target_id, owner)
    stranger = make_user()

    assert stories.latest_completed(target_id, stranger) is None
    assert stories.newest_job(target_id, stranger) is None
    assert stories.list_for_target(target_id, stranger) == []
    assert stories.get(target_id, job["id"], stranger) is None


def test_get_needs_the_story_to_belong_to_the_target(conn, stories, owned_target):
    target_id, owner = owned_target
    job = _completed(stories, target_id, owner)
    other = TargetRepository(conn).create(owner, "Other", "google_maps", URL + "2")

    assert stories.get(other["id"], job["id"], owner) is None


# --- the worker -----------------------------------------------------------------


def test_claim_takes_the_oldest_queued_job(conn, stories, make_user):
    jobs = []
    for name in ("first", "second"):
        owner = make_user()
        target = TargetRepository(conn).create(owner, name, "google_maps", URL)
        jobs.append(stories.create_job(target["id"], owner))
    _age(conn, jobs[0]["id"], "1 minute")

    claimed = stories.claim_next_queued()

    assert claimed["id"] == jobs[0]["id"]
    assert claimed["status"] == "RUNNING" and claimed["started_at"] is not None


def test_claim_with_nothing_queued_is_none(stories):
    assert stories.claim_next_queued() is None


def test_saved_steps_are_merged_by_name(stories, owned_target):
    target_id, owner = owned_target
    job = _running(stories, target_id, owner)
    assert stories.stage_results(job["id"]) == {}

    stories.save_stage_result(job["id"], "phases", [{"name": "Ordering"}])
    stories.save_stage_result(job["id"], "pain_points", {"Ordering": []})

    assert stories.stage_results(job["id"]) == {
        "phases": [{"name": "Ordering"}],
        "pain_points": {"Ordering": []},
    }


def test_completing_saves_the_content_and_clears_the_partial_results(
    conn, stories, owned_target
):
    target_id, owner = owned_target
    job = _running(stories, target_id, owner)
    stories.save_stage_result(job["id"], "phases", [{"name": "Ordering"}])

    stories.complete(job["id"], CONTENT)

    row = _row(conn, job["id"])
    assert (row["status"], row["stage_results"]) == ("COMPLETED", {})
    assert row["finished_at"] is not None


def test_failing_keeps_the_previous_story(conn, stories, owned_target):
    target_id, owner = owned_target
    done = _completed(stories, target_id, owner)
    _age(conn, done["id"], LAST_MONTH)

    failed = _failed(stories, target_id, owner)

    assert _row(conn, failed["id"])["error_code"] == "MODEL_UNAVAILABLE"
    assert stories.latest_completed(target_id, owner)["id"] == done["id"]


@pytest.mark.parametrize("ended_by", ["timeout", "delete of its analysis"])
def test_a_job_that_is_no_longer_running_cannot_save_anything(
    conn, stories, owned_target, ended_by
):
    """The worker finds out at its next step and stops, instead of spending more
    model calls on a job nobody will see."""
    target_id, owner = owned_target
    job = _running(stories, target_id, owner)
    if ended_by == "timeout":
        _age(conn, job["id"], STALE_JOB_AFTER * 2)
        stories.finish_stale_jobs()
    else:
        conn.execute("delete from public.analysis_targets where id = %s", (target_id,))

    with pytest.raises(ConflictError):
        stories.save_stage_result(job["id"], "phases", [])
    with pytest.raises(ConflictError):
        stories.complete(job["id"], CONTENT)


# --- retrying -------------------------------------------------------------------


def test_retry_requeues_the_newest_failed_job_and_keeps_its_partial_results(
    conn, stories, owned_target
):
    target_id, owner = owned_target
    job = _running(stories, target_id, owner)
    stories.save_stage_result(job["id"], "phases", [{"name": "Ordering"}])
    stories.fail(job["id"], "INVALID_MODEL_REPLY")

    retried = stories.retry(target_id, job["id"], owner)

    assert retried["id"] == job["id"]
    assert retried["status"] == "QUEUED"
    assert (retried["started_at"], retried["finished_at"], retried["error_code"]) == (
        None,
        None,
        None,
    )
    assert stories.stage_results(job["id"]) == {"phases": [{"name": "Ordering"}]}


def test_a_retry_counts_for_the_month_it_is_retried_in(conn, stories, owned_target):
    target_id, owner = owned_target
    job = _failed(stories, target_id, owner)
    _age(conn, job["id"], LAST_MONTH)

    stories.retry(target_id, job["id"], owner)

    assert _row(conn, job["id"])["month"] == _this_month(conn)


def test_an_older_failed_job_cannot_be_retried(conn, stories, owned_target):
    """Its partial results may come from reviews that have changed since."""
    target_id, owner = owned_target
    old = _failed(stories, target_id, owner)
    _age(conn, old["id"], "1 minute")
    _failed(stories, target_id, owner)

    with pytest.raises(ConflictError):
        stories.retry(target_id, old["id"], owner)


@pytest.mark.parametrize("make", [_completed, _running])
def test_only_a_failed_job_can_be_retried(stories, owned_target, make):
    target_id, owner = owned_target
    job = make(stories, target_id, owner)

    with pytest.raises(ConflictError):
        stories.retry(target_id, job["id"], owner)


def test_retry_of_another_users_story_is_not_found(stories, owned_target, make_user):
    target_id, owner = owned_target
    job = _failed(stories, target_id, owner)

    with pytest.raises(NotFoundError):
        stories.retry(target_id, job["id"], make_user())


# --- deleting -------------------------------------------------------------------


def test_this_months_story_cannot_be_deleted(conn, stories, owned_target):
    """Deleting it would free the month for another story."""
    target_id, owner = owned_target
    job = _completed(stories, target_id, owner)

    with pytest.raises(ConflictError):
        stories.delete(target_id, job["id"], owner)

    assert _row(conn, job["id"]) is not None


def test_a_failed_job_or_an_older_story_can_be_deleted(conn, stories, owned_target):
    target_id, owner = owned_target
    old = _completed(stories, target_id, owner)
    _age(conn, old["id"], LAST_MONTH)
    failed = _failed(stories, target_id, owner)

    stories.delete(target_id, failed["id"], owner)
    stories.delete(target_id, old["id"], owner)

    assert stories.list_for_target(target_id, owner) == []


def test_another_user_cannot_delete_a_story(conn, stories, owned_target, make_user):
    target_id, owner = owned_target
    job = _failed(stories, target_id, owner)

    stories.delete(target_id, job["id"], make_user())  # sees nothing, does nothing

    assert _row(conn, job["id"]) is not None


def test_deleting_an_analysis_deletes_its_stories(conn, stories, owned_target):
    target_id, owner = owned_target
    job = _completed(stories, target_id, owner)

    TargetRepository(conn).delete_owned(target_id, owner)

    assert _row(conn, job["id"]) is None


# --- the database's own checks --------------------------------------------------


@pytest.mark.parametrize(
    "columns",
    [
        # finished, but no story
        "status = 'COMPLETED', started_at = now(), finished_at = now()",
        # finished story with leftover partial results
        "status = 'COMPLETED', started_at = now(), finished_at = now(), "
        "content = '{}', stage_results = '{\"phases\": []}'",
        # failed with no reason
        "status = 'FAILED', finished_at = now()",
        # running but never started
        "status = 'RUNNING'",
    ],
)
def test_the_database_refuses_a_row_the_api_could_not_return(
    conn, stories, owned_target, columns
):
    target_id, owner = owned_target
    job = stories.create_job(target_id, owner)

    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute(
            f"update public.review_stories set {columns} where id = %s", (job["id"],)
        )
