"""Review Story issue 2: the story endpoints and the minimum-reviews gate.

No database: the target and review repositories and the story store are in-memory
fakes. That the quotes really come from the target's own reviews is checked against
Postgres in tests/db/test_story_quotes.py.
"""

import copy
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.api.stories import get_story_store
from app.api.targets import get_review_repository
from app.core.config import get_settings
from app.core.errors import StoryInProgressError
from app.main import app
from tests.conftest import auth

CONTRACTS = Path(__file__).parents[3] / "contracts"
STORY = json.loads((CONTRACTS / "review_story_restaurant.json").read_text())
URL = "https://www.google.com/maps/place/Joes+Pizza"
MINIMUM = get_settings().story_min_reviews


class FakeStoryStore:
    """The StoryStore protocol in memory: one active job per target, rows scoped
    to their owner."""

    def __init__(self):
        self.rows: list[dict] = []  # oldest first
        self.owners: dict[str, str] = {}

    def add(self, target_id, owner_id, status, content=None, error_code=None):
        now = datetime.now(UTC)
        row = {
            "id": uuid.uuid4(),
            "target_id": target_id,
            "status": status,
            "queued_at": now,
            "started_at": None if status == "QUEUED" else now,
            "finished_at": now if status in ("COMPLETED", "FAILED") else None,
            "error_code": error_code or ("UNEXPECTED" if status == "FAILED" else None),
            "content": content,
        }
        self.rows.append(row)
        self.owners[str(row["id"])] = owner_id
        return row

    def _mine(self, target_id, owner_id):
        return [
            row
            for row in self.rows
            if str(row["target_id"]) == str(target_id)
            and self.owners[str(row["id"])] == owner_id
        ]

    def create_job(self, target_id, owner_id):
        if any(
            row["status"] in ("QUEUED", "RUNNING")
            for row in self._mine(target_id, owner_id)
        ):
            raise StoryInProgressError()
        return self.add(target_id, owner_id, "QUEUED")

    def latest_completed(self, target_id, owner_id):
        done = [
            r for r in self._mine(target_id, owner_id) if r["status"] == "COMPLETED"
        ]
        return done[-1] if done else None

    def newest_job(self, target_id, owner_id):
        mine = self._mine(target_id, owner_id)
        return mine[-1] if mine else None

    def list_for_target(self, target_id, owner_id):
        return list(reversed(self._mine(target_id, owner_id)))

    def get(self, target_id, story_id, owner_id):
        found = [r for r in self._mine(target_id, owner_id) if r["id"] == story_id]
        return found[0] if found else None

    def retry(self, target_id, story_id, owner_id):
        row = self.get(target_id, story_id, owner_id)
        row.update(status="QUEUED", started_at=None, finished_at=None, error_code=None)
        return row

    def delete(self, target_id, story_id, owner_id):
        self.rows.remove(self.get(target_id, story_id, owner_id))


class FakeReviews:
    """count_for_target and list_for_target(review_ids=...) as the endpoints use them."""

    def __init__(self, targets):
        self.targets = targets
        self.counts: dict[str, int] = {}
        self.reviews: list[dict] = []

    def count_for_target(self, target_id, owner_id):
        self.targets.get_owned(target_id, owner_id)
        return self.counts.get(str(target_id), 0)

    def list_for_target(self, target_id, owner_id, *, review_ids):
        self.targets.get_owned(target_id, owner_id)
        wanted = {str(i) for i in review_ids}
        return [
            r
            for r in self.reviews
            if str(r["target_id"]) == str(target_id) and str(r["id"]) in wanted
        ]


@pytest.fixture
def stories(client, repo):
    store = FakeStoryStore()
    app.dependency_overrides[get_story_store] = lambda: store
    return store


@pytest.fixture
def reviews(client, repo):
    fake = FakeReviews(repo)
    app.dependency_overrides[get_review_repository] = lambda: fake
    return fake


@pytest.fixture
def target(repo, reviews, stories):
    """User A's target with enough reviews for a story."""
    row = repo.create("user-a", "Joe's", "google_maps", URL)
    reviews.counts[str(row["id"])] = MINIMUM
    return row


@pytest.fixture
def as_a(make_token):
    return auth(make_token("user-a"))


def story_content():
    return copy.deepcopy(STORY["content"])


def stories_url(target, rest=""):
    return f"/api/v1/targets/{target['id']}/stories{rest}"


# --- POST: the gate -----------------------------------------------------------------


def test_enough_reviews_queues_a_story_job(client, target, stories, as_a):
    r = client.post(stories_url(target), headers=as_a)

    assert r.status_code == 202
    assert r.json()["status"] == "QUEUED"
    assert r.json()["target_id"] == str(target["id"])
    assert len(stories.rows) == 1


def test_too_few_reviews_is_409_and_queues_nothing(
    client, target, reviews, stories, as_a
):
    reviews.counts[str(target["id"])] = MINIMUM - 1

    r = client.post(stories_url(target), headers=as_a)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "NOT_ENOUGH_REVIEWS"
    assert r.json()["error"]["message"] == (
        f"This analysis has {MINIMUM - 1} reviews; a story needs at least {MINIMUM}."
    )
    assert stories.rows == []


def test_one_review_is_counted_in_the_singular(client, target, reviews, as_a):
    reviews.counts[str(target["id"])] = 1

    r = client.post(stories_url(target), headers=as_a)

    assert r.json()["error"]["message"].startswith("This analysis has 1 review;")


def test_a_second_story_while_one_is_being_made_is_409(client, target, stories, as_a):
    client.post(stories_url(target), headers=as_a)

    r = client.post(stories_url(target), headers=as_a)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "STORY_IN_PROGRESS"
    assert len(stories.rows) == 1


def test_another_users_target_is_404_and_queues_nothing(
    client, target, stories, make_token
):
    r = client.post(stories_url(target), headers=auth(make_token("user-b")))

    assert r.status_code == 404
    assert stories.rows == []


# --- GET latest ---------------------------------------------------------------------


def test_latest_is_empty_before_any_story(client, target, as_a):
    r = client.get(stories_url(target, "/latest"), headers=as_a)

    assert r.status_code == 200
    assert r.json() == {"story": None, "job": None}


def test_latest_shows_a_finished_story_with_its_quotes(
    client, target, stories, reviews, as_a
):
    content = story_content()
    stories.add(target["id"], "user-a", "COMPLETED", content)
    cited = content["keep_doing"][0]["review_ids"][0]
    reviews.reviews.append(_review(cited, target["id"]))

    body = client.get(stories_url(target, "/latest"), headers=as_a).json()

    assert body["job"] is None
    assert body["story"]["content"] == content
    assert [q["id"] for q in body["story"]["quotes"]] == [cited]


def test_latest_keeps_the_previous_story_while_a_new_one_is_made(
    client, target, stories, as_a
):
    old = stories.add(target["id"], "user-a", "COMPLETED", story_content())
    running = stories.add(target["id"], "user-a", "RUNNING")

    body = client.get(stories_url(target, "/latest"), headers=as_a).json()

    assert body["story"]["id"] == str(old["id"])
    assert body["job"]["id"] == str(running["id"])
    assert body["job"]["status"] == "RUNNING"


def test_latest_reports_a_failed_job(client, target, stories, as_a):
    stories.add(target["id"], "user-a", "FAILED", error_code="MODEL_UNAVAILABLE")

    body = client.get(stories_url(target, "/latest"), headers=as_a).json()

    assert body["story"] is None
    assert body["job"]["status"] == "FAILED"
    assert body["job"]["error_code"] == "MODEL_UNAVAILABLE"


def test_a_quote_that_is_not_one_of_the_targets_reviews_is_left_out(
    client, target, stories, reviews, repo, as_a
):
    content = story_content()
    stories.add(target["id"], "user-a", "COMPLETED", content)
    other = repo.create("user-a", "Other", "google_maps", URL)
    cited = content["keep_doing"][0]["review_ids"][0]
    reviews.reviews.append(_review(cited, other["id"]))  # same id, another target

    body = client.get(stories_url(target, "/latest"), headers=as_a).json()

    assert body["story"]["quotes"] == []


def test_another_users_latest_is_404(client, target, stories, make_token):
    stories.add(target["id"], "user-a", "COMPLETED", story_content())

    r = client.get(stories_url(target, "/latest"), headers=auth(make_token("user-b")))

    assert r.status_code == 404


# --- GET list and one story ---------------------------------------------------------


def test_list_returns_every_job_newest_first(client, target, stories, as_a):
    first = stories.add(target["id"], "user-a", "COMPLETED", story_content())
    second = stories.add(target["id"], "user-a", "FAILED")

    body = client.get(stories_url(target), headers=as_a).json()

    assert [j["id"] for j in body["items"]] == [str(second["id"]), str(first["id"])]
    assert "content" not in body["items"][0]


def test_a_completed_story_is_returned_with_its_content(client, target, stories, as_a):
    story = stories.add(target["id"], "user-a", "COMPLETED", story_content())

    r = client.get(stories_url(target, f"/{story['id']}"), headers=as_a)

    assert r.status_code == 200
    assert r.json()["content"]["headline"] == STORY["content"]["headline"]


def test_a_story_that_is_not_finished_is_404(client, target, stories, as_a):
    job = stories.add(target["id"], "user-a", "RUNNING")

    r = client.get(stories_url(target, f"/{job['id']}"), headers=as_a)

    assert r.status_code == 404


def test_a_story_of_another_target_is_404(client, target, stories, repo, as_a):
    other = repo.create("user-a", "Other", "google_maps", URL)
    story = stories.add(other["id"], "user-a", "COMPLETED", story_content())

    r = client.get(stories_url(target, f"/{story['id']}"), headers=as_a)

    assert r.status_code == 404


# --- Retry and delete ---------------------------------------------------------------


def test_a_failed_story_can_be_retried(client, target, stories, as_a):
    failed = stories.add(target["id"], "user-a", "FAILED")

    r = client.post(stories_url(target, f"/{failed['id']}/retry"), headers=as_a)

    assert r.status_code == 202
    assert r.json()["status"] == "QUEUED"
    assert r.json()["error_code"] is None


@pytest.mark.parametrize("status", ["QUEUED", "RUNNING", "COMPLETED"])
def test_only_a_failed_story_can_be_retried(client, target, stories, as_a, status):
    job = stories.add(target["id"], "user-a", status, story_content())

    r = client.post(stories_url(target, f"/{job['id']}/retry"), headers=as_a)

    assert r.status_code == 409
    assert job["status"] == status


def test_a_finished_story_can_be_deleted(client, target, stories, as_a):
    story = stories.add(target["id"], "user-a", "COMPLETED", story_content())

    r = client.delete(stories_url(target, f"/{story['id']}"), headers=as_a)

    assert r.status_code == 204
    assert stories.rows == []


@pytest.mark.parametrize("status", ["QUEUED", "RUNNING"])
def test_a_story_being_made_cannot_be_deleted(client, target, stories, as_a, status):
    job = stories.add(target["id"], "user-a", status)

    r = client.delete(stories_url(target, f"/{job['id']}"), headers=as_a)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "STORY_IN_PROGRESS"
    assert stories.rows == [job]


def test_another_user_cannot_retry_or_delete(client, target, stories, make_token):
    failed = stories.add(target["id"], "user-a", "FAILED")
    as_b = auth(make_token("user-b"))

    retry = client.post(stories_url(target, f"/{failed['id']}/retry"), headers=as_b)
    delete = client.delete(stories_url(target, f"/{failed['id']}"), headers=as_b)

    assert (retry.status_code, delete.status_code) == (404, 404)
    assert stories.rows == [failed] and failed["status"] == "FAILED"


@pytest.mark.parametrize("method", ["post", "delete"])
def test_an_unknown_story_is_404(client, target, as_a, method):
    path = f"/{uuid.uuid4()}" + ("/retry" if method == "post" else "")

    r = getattr(client, method)(stories_url(target, path), headers=as_a)

    assert r.status_code == 404


def _review(review_id, target_id):
    return {
        "id": review_id,
        "target_id": target_id,
        "rating": 5,
        "review_text": "Best slice in the city.",
        "reviewed_at": None,
    }
