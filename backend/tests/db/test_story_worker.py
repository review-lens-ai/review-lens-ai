"""The worker makes a Review Story end to end against real Postgres: the queued job,
the saved reviews, the SQL counts and the saved story are real; only the model is
faked (FakeChatModel replays scripted replies). Skipped without TEST_DATABASE_URL.

The worker commits after each step. Here "commit" and "rollback" move between
savepoints instead, so each test stays in the one transaction `conn` rolls back.
"""

import re
from functools import partial

import pytest

from app.llm import ModelUnavailableError
from app.repositories.review_stories import ReviewStoryRepository
from app.repositories.targets import TargetRepository
from app.schemas.stories import StoryContent
from app.services.stories.budget import TimeBudgetModel
from app.worker import process_next_story
from tests.unit.qa.conftest import FakeChatModel, call

URL = "https://www.google.com/maps/place/Joes+Pizza"

PHASES = call(
    "name_phases",
    phases=[
        {"name": "Arriving", "keywords": ["wait", "table"]},
        {"name": "Ordering", "keywords": ["counter"]},
        {"name": "The food", "keywords": ["pizza", "crust"]},
    ],
)
# One call per phase. Each phase's reviews are labelled R1, R2, ... in that call:
# its low-rated ones first, then its high-rated ones.
ARRIVING = call(
    "group_pain_points",
    pain_points=[
        {
            "kind": "complaint",
            "label": "Long wait for a table",
            "description": "Guests wait a long time to be seated.",
            "keywords": ["wait"],
            "cited": ["R1", "R2"],
        }
    ],
)
ORDERING = call(
    "group_pain_points",
    pain_points=[
        {
            "kind": "complaint",
            "label": "Confusing counter",
            "description": "Ordering at the counter confuses guests.",
            "keywords": ["counter"],
            "cited": ["R1"],
        }
    ],
)
FOOD = call(
    "group_pain_points",
    pain_points=[
        {
            "kind": "praise",
            "label": "Perfect crust",
            "description": "Guests love the crust.",
            "keywords": ["crust"],
            "cited": ["R1", "R2"],
        }
    ],
)
NARRATION = call(
    "write_narration",
    headline="Great pizza, slow to sit down",
    summary="Guests love the food but wait to be seated.",
    phases=[
        {"phase": "Arriving", "narration": "Guests wait to be seated."},
        {"phase": "Ordering", "narration": "The counter confuses some guests."},
        {"phase": "The food", "narration": "The crust is praised."},
    ],
)
EVERY_CALL = (PHASES, ARRIVING, ORDERING, FOOD, NARRATION)


class SavepointConn:
    """The test connection, with commit and rollback moved onto savepoints."""

    def __init__(self, conn):
        self._conn = conn
        self._count = 0
        self._open()

    def __getattr__(self, name):
        return getattr(self._conn, name)

    def _open(self):
        self._count += 1
        self._name = f"story_step_{self._count}"
        self._conn.execute(f"savepoint {self._name}")

    def commit(self):
        self._conn.execute(f"release savepoint {self._name}")
        self._open()

    def rollback(self):
        self._conn.execute(f"rollback to savepoint {self._name}")


@pytest.fixture
def worker_conn(conn):
    return SavepointConn(conn)


@pytest.fixture
def stories(conn):
    return ReviewStoryRepository(conn)


@pytest.fixture
def job(conn, make_user, save_run, stories):
    """A queued story for a pizza place with reviews about each phase."""
    owner = make_user()
    target = TargetRepository(conn).create(owner, "Joe's Pizza", "google_maps", URL)
    for ratings, text in [
        ([1, 2], "The wait for a table was long."),
        ([2, 4], "Ordering at the counter was confusing."),
        ([5], "The pizza crust is perfect."),
        ([5], "Best pizza crust in town."),
        ([4], "Good pizza, thin crust."),
    ]:
        save_run(target["id"], owner, ratings, text=text)
    return stories.create_job(target["id"], owner) | {"owner_id": owner}


def _row(conn, story_id):
    return conn.execute(
        "select status, error_code, content, stage_results "
        "from public.review_stories where id = %s",
        (story_id,),
    ).fetchone()


def test_with_nothing_queued_the_worker_does_nothing(worker_conn):
    assert process_next_story(worker_conn, lambda: FakeChatModel()) is False


def test_a_queued_story_is_made_and_saved_from_one_model_run(conn, worker_conn, job):
    model = FakeChatModel(*EVERY_CALL)

    assert process_next_story(worker_conn, lambda: model) is True

    row = _row(conn, job["id"])
    assert (row["status"], row["error_code"], row["stage_results"]) == (
        "COMPLETED",
        None,
        {},
    )
    assert len(model.calls) == 5  # one call per step and per phase, no corrections
    story = StoryContent.model_validate(row["content"])
    assert (story.review_count, story.headline) == (7, "Great pizza, slow to sit down")
    # Biggest gap first: 2 low-rated mentions, then 1, then 0.
    assert [p.name for p in story.phases] == ["Arriving", "Ordering", "The food"]
    [wait] = story.phases[0].pain_points
    assert (wait.label, wait.mentions, wait.low_rated_mentions) == (
        "Long wait for a table",
        2,
        2,
    )
    # Praise from any phase is "keep doing", and never one of a phase's complaints.
    assert [f.label for f in story.keep_doing] == ["Perfect crust"]
    assert story.phases[2].pain_points == []


def test_cited_labels_are_saved_as_the_reviews_they_stood_for(conn, worker_conn, job):
    """The model cited R1 and R2 in the food call. The saved ids must be the two
    reviews it was shown under those labels, not whatever R1 and R2 mean elsewhere."""
    model = FakeChatModel(*EVERY_CALL)
    process_next_story(worker_conn, lambda: model)

    shown = model.calls[3]["messages"][-1].content  # the food call's reviews
    texts = {
        label: text.strip('"')
        for label, _, text in (
            line.split(" | ", 2)
            for line in shown.splitlines()
            if re.match(r"R\d+ \| ", line)
        )
    }
    story = StoryContent.model_validate(_row(conn, job["id"])["content"])
    saved = {
        row["review_text"]
        for row in conn.execute(
            "select review_text from public.reviews where id = any(%s)",
            (story.keep_doing[0].review_ids,),
        ).fetchall()
    }
    assert len(texts) == 3
    assert saved == {texts["R1"], texts["R2"]}


def test_a_failed_model_call_saves_the_finished_steps_but_no_story(
    conn, worker_conn, job
):
    model = FakeChatModel(*EVERY_CALL[:4], ModelUnavailableError("down"))

    process_next_story(worker_conn, lambda: model)

    row = _row(conn, job["id"])
    assert (row["status"], row["error_code"], row["content"]) == (
        "FAILED",
        "MODEL_UNAVAILABLE",
        None,
    )
    assert set(row["stage_results"]) == {"phases", "pain_points"}
    assert set(row["stage_results"]["pain_points"]) == {
        "Arriving",
        "Ordering",
        "The food",
    }


def test_a_story_that_runs_out_of_time_fails_with_timeout_and_keeps_its_steps(
    conn, worker_conn, job, stories, monkeypatch
):
    """The budget is used up after two calls: the third is refused, the job fails
    with TIMEOUT, and Try again asks only for what did not finish."""
    ticks = iter([0, 0, 0] + [10_000] * 20)  # made, call 1, call 2, then too late
    monkeypatch.setattr(
        "app.worker.TimeBudgetModel",
        partial(TimeBudgetModel, clock=lambda: next(ticks)),
    )
    model = FakeChatModel(*EVERY_CALL)

    process_next_story(worker_conn, lambda: model)

    row = _row(conn, job["id"])
    assert (row["status"], row["error_code"], row["content"]) == (
        "FAILED",
        "TIMEOUT",
        None,
    )
    assert len(model.calls) == 2  # the third was never sent
    assert set(row["stage_results"]["pain_points"]) == {"Arriving"}

    monkeypatch.undo()
    stories.retry(job["target_id"], job["id"], job["owner_id"])
    rest = FakeChatModel(ORDERING, FOOD, NARRATION)
    process_next_story(worker_conn, lambda: rest)
    assert _row(conn, job["id"])["status"] == "COMPLETED"
    assert len(rest.calls) == 3


def test_a_retry_only_asks_the_model_for_the_steps_that_did_not_finish(
    conn, worker_conn, job, stories
):
    process_next_story(
        worker_conn, lambda: FakeChatModel(*EVERY_CALL[:2], TimeoutError())
    )
    stories.retry(job["target_id"], job["id"], job["owner_id"])
    rest = FakeChatModel(ORDERING, FOOD, NARRATION)

    process_next_story(worker_conn, lambda: rest)

    assert _row(conn, job["id"])["status"] == "COMPLETED"
    assert len(rest.calls) == 3  # naming the phases and Arriving were not asked again


def test_a_reply_that_fails_its_checks_twice_marks_the_story_invalid(
    conn, worker_conn, job
):
    two_phases = call(
        "name_phases",
        phases=[{"name": "Arriving", "keywords": ["wait"]}] * 2,
    )

    process_next_story(worker_conn, lambda: FakeChatModel(two_phases, two_phases))

    row = _row(conn, job["id"])
    assert (row["status"], row["error_code"]) == ("FAILED", "INVALID_MODEL_REPLY")


def test_a_model_that_is_not_set_up_fails_the_story(conn, worker_conn, job):
    def no_model():
        raise ModelUnavailableError("OPENROUTER_API_KEY and QA_MODEL must be set")

    process_next_story(worker_conn, no_model)

    assert _row(conn, job["id"])["error_code"] == "MODEL_UNAVAILABLE"


def test_a_story_that_timed_out_while_being_made_stops_at_its_next_step(
    conn, worker_conn, job
):
    """The worker finds out when it saves the first step, and asks the model for
    nothing more."""
    model = FakeChatModel(*EVERY_CALL)

    def timed_out_meanwhile():
        conn.execute(
            "update public.review_stories set status = 'FAILED', "
            "finished_at = now(), error_code = 'TIMEOUT' where id = %s",
            (job["id"],),
        )
        worker_conn.commit()  # done by another request, so already committed
        return model

    assert process_next_story(worker_conn, timed_out_meanwhile) is True

    row = _row(conn, job["id"])
    assert (row["status"], row["error_code"], row["stage_results"]) == (
        "FAILED",
        "TIMEOUT",
        {},
    )
    assert len(model.calls) == 1


def test_a_phase_no_review_mentions_gets_no_findings_and_no_model_call(
    conn, worker_conn, job
):
    phases = call(
        "name_phases",
        phases=[
            {"name": "Arriving", "keywords": ["wait", "table"]},
            {"name": "Parking", "keywords": ["parking"]},
            {"name": "The food", "keywords": ["pizza", "crust"]},
        ],
    )
    narration = call(
        "write_narration",
        headline="Great pizza, slow to sit down",
        summary="Guests love the food but wait to be seated.",
        phases=[
            {"phase": "Arriving", "narration": "Guests wait to be seated."},
            {"phase": "Parking", "narration": "No reviews mention parking."},
            {"phase": "The food", "narration": "The crust is praised."},
        ],
    )
    model = FakeChatModel(phases, ARRIVING, FOOD, narration)

    process_next_story(worker_conn, lambda: model)

    story = StoryContent.model_validate(_row(conn, job["id"])["content"])
    parking = next(p for p in story.phases if p.name == "Parking")
    assert (parking.mentions, parking.pain_points) == (0, [])
    assert len(model.calls) == 4  # no grouping call for Parking
