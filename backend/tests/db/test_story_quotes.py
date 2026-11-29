"""Review Story issue 2: a story's quotes are read from the target's own reviews,
against real Postgres.

The real routes, auth, target and review repositories and SQL run; only the story
store is in memory (the review_stories table is Review Story issue 1). Skipped
without TEST_DATABASE_URL.
"""

import copy

import pytest

from app.api.stories import get_story_store
from app.db import get_connection
from app.main import app
from app.repositories.reviews import ReviewRepository
from app.repositories.targets import TargetRepository
from app.schemas.reviews import ReviewCreate
from tests.api.test_stories import STORY, FakeStoryStore
from tests.conftest import auth

URL = "https://www.google.com/maps/place/Joes+Pizza"


@pytest.fixture
def stories(client, conn):
    store = FakeStoryStore()
    app.dependency_overrides[get_connection] = lambda: conn
    app.dependency_overrides[get_story_store] = lambda: store
    return store


@pytest.fixture
def make_target(conn):
    """A target of owner_id with the given review texts; returns (target id, review
    ids in the order given)."""

    def _make(owner_id, texts):
        target = TargetRepository(conn).create(owner_id, "Joe's", "google_maps", URL)
        run_id = conn.execute(
            "insert into public.ingestion_runs (target_id, status, started_at) "
            "values (%s, 'RUNNING', now()) returning id",
            (target["id"],),
        ).fetchone()["id"]
        ReviewRepository(conn).bulk_insert(
            run_id,
            target["id"],
            owner_id,
            [
                ReviewCreate(rating=5, review_text=t, mapping_version="serpapi@1")
                for t in texts
            ],
        )
        ids = {
            row["review_text"]: row["id"]
            for row in conn.execute(
                "select id, review_text from public.reviews where target_id = %s",
                (target["id"],),
            ).fetchall()
        }
        return target["id"], [ids[t] for t in texts]

    return _make


def citing(*review_ids):
    """The fixture story, its first "keep doing" finding citing review_ids and no
    other finding citing anything."""
    content = copy.deepcopy(STORY["content"])
    for finding in content["keep_doing"]:
        finding["review_ids"] = []
    for phase in content["phases"]:
        for finding in phase["pain_points"]:
            finding["review_ids"] = []
    content["keep_doing"][0]["review_ids"] = [str(i) for i in review_ids]
    return content


def latest_quotes(client, target_id, token):
    r = client.get(f"/api/v1/targets/{target_id}/stories/latest", headers=auth(token))
    assert r.status_code == 200
    return r.json()["story"]["quotes"]


def test_quotes_are_the_targets_own_review_text(
    client, stories, make_target, make_user, make_token
):
    owner = str(make_user())
    target_id, (crust, service) = make_target(owner, ["The crust is perfect", "Slow"])
    stories.add(target_id, owner, "COMPLETED", citing(crust, service))

    quotes = latest_quotes(client, target_id, make_token(owner))

    assert {(q["id"], q["review_text"]) for q in quotes} == {
        (str(crust), "The crust is perfect"),
        (str(service), "Slow"),
    }


def test_a_cited_review_of_another_target_is_left_out(
    client, stories, make_target, make_user, make_token
):
    owner = str(make_user())
    target_id, (own,) = make_target(owner, ["Great slice"])
    _, (foreign,) = make_target(make_user(), ["Another user's review"])
    stories.add(target_id, owner, "COMPLETED", citing(own, foreign))

    quotes = latest_quotes(client, target_id, make_token(owner))

    assert [q["id"] for q in quotes] == [str(own)]


def test_a_cited_review_that_was_deleted_is_left_out(
    client, conn, stories, make_target, make_user, make_token
):
    owner = str(make_user())
    target_id, (kept, gone) = make_target(owner, ["Kept", "Gone"])
    stories.add(target_id, owner, "COMPLETED", citing(kept, gone))
    conn.execute("delete from public.reviews where id = %s", (gone,))

    quotes = latest_quotes(client, target_id, make_token(owner))

    assert [q["id"] for q in quotes] == [str(kept)]
