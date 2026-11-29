"""The Review Story contract (app/schemas/stories.py) and its shared fixture.

The fixture is what every story issue builds against: storage saves its content,
the API returns it, and the Story tab and exports render it.
"""

import json
from pathlib import Path
from uuid import UUID

import pytest
from pydantic import ValidationError

from app.schemas.stories import (
    MAX_PHASES,
    MIN_PHASES,
    NAME_MAX_LENGTH,
    Finding,
    ReviewStoryResponse,
    StoryContent,
)

FIXTURE = Path(__file__).parents[2] / "app/fixtures/review_story_restaurant.json"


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
