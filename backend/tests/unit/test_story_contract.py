"""The Review Story contract (app/schemas/stories.py) and its shared fixtures.

The fixtures (contracts/ at the repo root) are what every story issue builds against:
storage saves the story's content, the API returns the story and its jobs, and the
Story tab and exports render them.
"""

import json
from pathlib import Path
from uuid import UUID

import pytest
from pydantic import ValidationError

from app.schemas.stories import (
    HEADLINE_MAX_LENGTH,
    KEYWORD_MAX_LENGTH,
    MAX_PHASES,
    MAX_QUOTES,
    MIN_PHASES,
    NAME_MAX_LENGTH,
    NARRATION_MAX_LENGTH,
    Finding,
    LatestReviewStory,
    ReviewStoryJob,
    ReviewStoryResponse,
    StoryContent,
)

CONTRACTS = Path(__file__).parents[3] / "contracts"
FIXTURE = CONTRACTS / "review_story_restaurant.json"
JOBS = CONTRACTS / "review_story_jobs.json"


@pytest.fixture
def raw() -> dict:
    return json.loads(FIXTURE.read_text())


@pytest.fixture
def story(raw: dict) -> ReviewStoryResponse:
    return ReviewStoryResponse.model_validate(raw)


def _content(raw: dict, **changes) -> dict:
    return {**raw["content"], **changes}


def _finding(**changes) -> dict:
    base = {
        "label": "Wrong orders",
        "description": "Orders arrive wrong.",
        "mentions": 4,
        "low_rated_mentions": 3,
        "average_rating": 1.75,
        "review_ids": [],
    }
    return {**base, **changes}


def test_fixture_matches_the_contract(story: ReviewStoryResponse):
    assert story.content.schema_version == 1
    assert MIN_PHASES <= len(story.content.phases) <= MAX_PHASES


def test_content_round_trips_unchanged(raw: dict, story: ReviewStoryResponse):
    # What issue 1 saves to jsonb and reads back must be exactly what was given.
    assert story.content.model_dump(mode="json") == raw["content"]


def test_fixture_quotes_are_exactly_the_cited_reviews(story: ReviewStoryResponse):
    quoted = [q.id for q in story.quotes]
    assert quoted == story.content.cited_review_ids()


def test_fixture_phases_are_ranked_by_biggest_gap(story: ReviewStoryResponse):
    order = [(-p.low_rated_mentions, p.position) for p in story.content.phases]
    assert order == sorted(order)


def test_fixture_ranking_shows_the_position_tie_break(story: ReviewStoryResponse):
    # Ordering and The food both have 5 low-rated mentions; Ordering comes first in
    # the journey, so it is ranked first.
    first, second = story.content.phases[:2]
    assert first.low_rated_mentions == second.low_rated_mentions
    assert first.position < second.position


def test_cited_review_ids_are_unique_in_story_order(raw: dict):
    a, b, c = (UUID(int=n) for n in (1, 2, 3))
    keep = _finding(review_ids=[str(a), str(b)], low_rated_mentions=0)
    phase = {
        **raw["content"]["phases"][0],
        "pain_points": [_finding(review_ids=[str(b), str(c)])],
    }
    content = StoryContent.model_validate(
        _content(raw, keep_doing=[keep], phases=[phase, *raw["content"]["phases"][1:]])
    )
    assert content.cited_review_ids()[:3] == [a, b, c]


def test_low_rated_mentions_cannot_exceed_mentions():
    with pytest.raises(ValidationError, match="cannot exceed"):
        Finding.model_validate(_finding(mentions=2, low_rated_mentions=3))


@pytest.mark.parametrize(
    ("mentions", "average_rating"),
    [(0, 3.0), (4, None)],
    ids=["average-without-mentions", "mentions-without-average"],
)
def test_average_is_null_exactly_when_nothing_mentions_it(mentions, average_rating):
    with pytest.raises(ValidationError, match="average_rating is null"):
        Finding.model_validate(
            _finding(
                mentions=mentions, low_rated_mentions=0, average_rating=average_rating
            )
        )


def test_nothing_mentioned_is_valid():
    finding = Finding.model_validate(
        _finding(mentions=0, low_rated_mentions=0, average_rating=None)
    )
    assert finding.average_rating is None


@pytest.mark.parametrize("count", [MIN_PHASES - 1, MAX_PHASES + 1])
def test_phase_count_outside_the_range_is_rejected(raw: dict, count: int):
    template = raw["content"]["phases"][0]
    phases = [{**template, "position": n} for n in range(1, count + 1)]
    with pytest.raises(ValidationError, match="phases"):
        StoryContent.model_validate(_content(raw, phases=phases))


def test_duplicate_phase_positions_are_rejected(raw: dict):
    phases = [{**p, "position": 1} for p in raw["content"]["phases"]]
    with pytest.raises(ValidationError, match="own position"):
        StoryContent.model_validate(_content(raw, phases=phases))


def test_long_phase_name_is_rejected(raw: dict):
    long_name = {**raw["content"]["phases"][0], "name": "x" * (NAME_MAX_LENGTH + 1)}
    phases = [long_name, *raw["content"]["phases"][1:]]
    with pytest.raises(ValidationError, match="name"):
        StoryContent.model_validate(_content(raw, phases=phases))


def test_unknown_field_in_saved_content_is_rejected(raw: dict):
    with pytest.raises(ValidationError, match="extra"):
        StoryContent.model_validate(_content(raw, quote_text="saved model text"))


def test_unknown_schema_version_is_rejected(raw: dict):
    with pytest.raises(ValidationError, match="schema_version"):
        StoryContent.model_validate(_content(raw, schema_version=2))


@pytest.mark.parametrize(
    ("field", "limit"),
    [("headline", HEADLINE_MAX_LENGTH)],
)
def test_oversized_story_text_is_rejected(raw: dict, field: str, limit: int):
    with pytest.raises(ValidationError, match=field):
        StoryContent.model_validate(_content(raw, **{field: "x" * (limit + 1)}))


def test_oversized_narration_is_rejected(raw: dict):
    phases = [
        {**raw["content"]["phases"][0], "narration": "x" * (NARRATION_MAX_LENGTH + 1)},
        *raw["content"]["phases"][1:],
    ]
    with pytest.raises(ValidationError, match="narration"):
        StoryContent.model_validate(_content(raw, phases=phases))


def test_oversized_keyword_is_rejected(raw: dict):
    phases = [
        {**raw["content"]["phases"][0], "keywords": ["x" * (KEYWORD_MAX_LENGTH + 1)]},
        *raw["content"]["phases"][1:],
    ]
    with pytest.raises(ValidationError, match="keywords"):
        StoryContent.model_validate(_content(raw, phases=phases))


def test_too_many_quotes_are_rejected():
    ids = [str(UUID(int=n)) for n in range(MAX_QUOTES + 1)]
    with pytest.raises(ValidationError, match="review_ids"):
        Finding.model_validate(_finding(review_ids=ids))


# --- the generation job ---


@pytest.fixture
def jobs() -> dict:
    return json.loads(JOBS.read_text())


@pytest.mark.parametrize("state", ["queued", "running", "failed"])
def test_job_fixtures_match_the_contract(jobs: dict, state: str):
    assert ReviewStoryJob.model_validate(jobs[state]).status == state.upper()


@pytest.mark.parametrize(
    ("state", "changes", "message"),
    [
        (
            "running",
            {"finished_at": "2026-11-28T10:01:00Z"},
            "finished_at is set exactly",
        ),
        (
            "failed",
            {"status": "COMPLETED", "error_code": None, "finished_at": None},
            "finished_at is set exactly",
        ),
        (
            "queued",
            {"started_at": "2026-11-28T10:00:03Z"},
            "a queued job has not started",
        ),
        ("failed", {"error_code": None}, "error_code is set exactly"),
        ("running", {"error_code": "TIMEOUT"}, "error_code is set exactly"),
        ("failed", {"error_code": "the model said no"}, "literal_error"),
    ],
    ids=[
        "running-with-finish-time",
        "completed-without-finish-time",
        "queued-with-start-time",
        "failed-without-code",
        "running-with-code",
        "raw-error-text",
    ],
)
def test_job_times_and_error_must_match_its_status(
    jobs: dict, state: str, changes: dict, message: str
):
    with pytest.raises(ValidationError, match=message):
        ReviewStoryJob.model_validate({**jobs[state], **changes})


def test_only_a_completed_job_is_a_story(raw: dict):
    running = {**raw, "status": "RUNNING", "finished_at": None}
    with pytest.raises(ValidationError, match="status"):
        ReviewStoryResponse.model_validate(running)


def test_latest_shows_the_previous_story_while_a_new_one_fails(raw: dict, jobs: dict):
    latest = LatestReviewStory.model_validate({"story": raw, "job": jobs["failed"]})

    assert latest.story is not None and latest.story.status == "COMPLETED"
    assert latest.job is not None and latest.job.error_code == "INVALID_MODEL_REPLY"


def test_latest_with_nothing_yet_is_empty():
    latest = LatestReviewStory.model_validate({"story": None, "job": None})

    assert latest.story is None and latest.job is None


def test_latest_never_reports_a_completed_job_as_the_job(raw: dict):
    job = {k: v for k, v in raw.items() if k not in ("content", "quotes")}
    with pytest.raises(ValidationError, match="reported as the story"):
        LatestReviewStory.model_validate({"story": raw, "job": job})
