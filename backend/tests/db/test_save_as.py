"""S3-003: POST /api/v1/targets/{id}/copy (Save As) makes a separate analysis with
the original's current reviews, and later changes to the copy never reach the
original (S3-BR-005, S3-BR-006), against real Postgres.

No token is a 401: tests/api/test_openapi_contract.py checks every route for that.
Skipped without TEST_DATABASE_URL.
"""

import uuid

import pytest

from app.db import get_connection
from app.main import app
from app.repositories import target_copies
from app.repositories.ingestion_runs import IngestionRunRepository
from app.repositories.questions import QuestionRepository
from app.repositories.review_search import ReviewSearchRepository
from app.repositories.reviews import ReviewRepository
from app.repositories.targets import TargetRepository
from app.schemas.qa import AnswerContext, AnswerResponse
from app.schemas.reviews import ReviewCreate
from app.services.qa.tools.review_filter import ReviewFilter
from app.worker import process_next_run
from tests.conftest import FakeEmbedder, auth
from tests.db.ingestion_worker.conftest import (
    DATA_ID,
    PLACE_URL,
    make_pipeline,
    serpapi,
)

OTHER_URL = "https://www.google.com/maps/place/Blue+Bottle/data=!4m2!3m1!1s0x3:0x4"
NAME = "Joe's Pizza"
# (text, rating, source review id)
REVIEWS = [("The crust is perfect", 5, "r1"), ("Slow service at lunch", 2, "r2")]


@pytest.fixture
def api(client, conn):
    app.dependency_overrides[get_connection] = lambda: conn
    return client


@pytest.fixture
def make_original(conn):
    """A target with the place id and address saved, one finished run with
    REVIEWS (with embeddings) and one skipped record, and one Q&A question."""

    def _make(owner_id) -> str:
        target_id = TargetRepository(conn).create(
            owner_id, NAME, "google_maps", PLACE_URL
        )["id"]
        conn.execute(
            "update public.analysis_targets set source_place_id = %s, "
            "older_page_token = 'older-page', "
            """source_metadata = '{"address": "1 Main St"}' where id = %s""",
            (DATA_ID, target_id),
        )
        runs, reviews = IngestionRunRepository(conn), ReviewRepository(conn)
        run_id = runs.mark_running(runs.create_run(target_id, owner_id)["id"])["id"]
        reviews.bulk_insert(
            run_id,
            target_id,
            owner_id,
            [
                ReviewCreate(
                    rating=rating,
                    review_text=text,
                    source_review_id=source_id,
                    mapping_version="serpapi@1",
                )
                for text, rating, source_id in REVIEWS
            ],
        )
        conn.execute(
            "insert into public.ingestion_rejections (run_id, reason) "
            "values (%s, 'missing review text')",
            (run_id,),
        )
        runs.mark_succeeded(run_id, reviews_ingested=len(REVIEWS))
        saved = conn.execute(
            "select id, review_text from public.reviews where target_id = %s",
            (target_id,),
        ).fetchall()
        reviews.save_embeddings(
            [(r["id"], FakeEmbedder().embed([r["review_text"]])[0]) for r in saved]
        )
        QuestionRepository(conn).add(
            target_id,
            owner_id,
            "Is the crust good?",
            AnswerResponse(
                status="INSUFFICIENT_EVIDENCE",
                answer="Not enough reviews mention it.",
                evidence=[],
                context=AnswerContext(
                    target_id=target_id,
                    target_name=NAME,
                    platform="google_maps",
                    reviews_considered=len(REVIEWS),
                    reviews_total=len(REVIEWS),
                    is_subset=False,
                ),
            ),
        )
        return str(target_id)

    return _make


def save_as(api, make_token, user, target_id, body):
    return api.post(
        f"/api/v1/targets/{target_id}/copy",
        json=body,
        headers=auth(make_token(str(user))),
    )


def counts(conn, target_id) -> dict:
    """How many runs, reviews, skipped records and questions the target has."""
    return dict(
        conn.execute(
            """
            select (select count(*) from public.ingestion_runs where target_id = %(t)s)
                       as runs,
                   (select count(*) from public.reviews where target_id = %(t)s)
                       as reviews,
                   (select count(*) from public.ingestion_rejections x
                      join public.ingestion_runs r on r.id = x.run_id
                     where r.target_id = %(t)s) as rejections,
                   (select count(*) from public.questions where target_id = %(t)s)
                       as questions
            """,
            {"t": target_id},
        ).fetchone()
    )


def dataset(conn, target_id) -> dict:
    """The target's place and data without ids, so an original and its copy
    compare equal when the copy has the same reviews."""
    place = conn.execute(
        "select platform, source_url, source_place_id, source_metadata, "
        "older_page_token, all_reviews_collected "
        "from public.analysis_targets where id = %s",
        (target_id,),
    ).fetchone()
    runs = conn.execute(
        "select status::text, job_type::text, queued_at, started_at, finished_at, "
        "reviews_ingested, reviews_rejected, reviews_duplicate, reviews_updated, "
        "error_code "
        "from public.ingestion_runs where target_id = %s order by queued_at",
        (target_id,),
    ).fetchall()
    reviews = conn.execute(
        "select rating, review_text, source_review_id, reviewed_at, mapping_version, "
        "embedding::text as embedding, search_vector::text as search_vector "
        "from public.reviews where target_id = %s order by source_review_id",
        (target_id,),
    ).fetchall()
    rejections = conn.execute(
        "select x.reason from public.ingestion_rejections x "
        "join public.ingestion_runs r on r.id = x.run_id where r.target_id = %s",
        (target_id,),
    ).fetchall()
    return {"place": place, "runs": runs, "reviews": reviews, "rejections": rejections}


def everything(conn) -> dict:
    """Row counts of every table Save As writes to, to show nothing was created."""
    return dict(
        conn.execute(
            """
            select (select count(*) from public.analysis_targets) as targets,
                   (select count(*) from public.ingestion_runs) as runs,
                   (select count(*) from public.reviews) as reviews,
                   (select count(*) from public.ingestion_rejections) as rejections,
                   (select count(*) from public.questions) as questions
            """
        ).fetchone()
    )


def ids(conn, table, target_id) -> set:
    rows = conn.execute(
        f"select id from public.{table} where target_id = %s", (target_id,)
    ).fetchall()
    return {row["id"] for row in rows}


def test_save_as_makes_a_new_analysis_with_the_same_reviews(
    api, conn, make_user, make_original, make_token
):
    owner = make_user()
    original = make_original(owner)
    headers = auth(make_token(str(owner)))

    response = save_as(api, make_token, owner, original, {"name": "  Mom's spot "})

    assert response.status_code == 201
    copy = response.json()["id"]
    assert copy != original
    assert response.json()["name"] == "Mom's spot"  # trimmed, same rules as create
    assert response.json()["ingestion_status"] == "COMPLETED"
    assert counts(conn, copy) == counts(conn, original) | {"questions": 0}
    assert counts(conn, copy) == {
        "runs": 1,
        "reviews": len(REVIEWS),
        "rejections": 1,
        "questions": 0,
    }
    assert dataset(conn, copy) == dataset(conn, original)
    # Separate rows, not shared ones.
    assert ids(conn, "ingestion_runs", copy).isdisjoint(
        ids(conn, "ingestion_runs", original)
    )
    assert ids(conn, "reviews", copy).isdisjoint(ids(conn, "reviews", original))
    flags = conn.execute(
        "select id::text, is_copy from public.analysis_targets where id in (%s, %s)",
        (original, copy),
    ).fetchall()
    assert {row["id"]: row["is_copy"] for row in flags} == {
        original: False,
        copy: True,
    }

    summaries = [
        api.get(f"/api/v1/targets/{t}/summary", headers=headers).json()
        for t in (original, copy)
    ]
    assert summaries[0] == summaries[1]
    listed = api.get("/api/v1/targets", headers=headers).json()["items"]
    assert sorted(item["name"] for item in listed) == ["Joe's Pizza", "Mom's spot"]


def test_search_works_on_the_copy(api, conn, make_user, make_original, make_token):
    owner = make_user()
    original = make_original(owner)
    copy = save_as(api, make_token, owner, original, {"name": "Copy"}).json()["id"]

    search = ReviewSearchRepository.for_owner(
        conn, copy, owner, embedder=FakeEmbedder()
    )

    by_keyword = search.search(ReviewFilter(keywords="crust"), order="relevance")
    assert [r["review_text"] for r in by_keyword] == ["The crust is perfect"]
    by_meaning = search.search_by_meaning("The crust is perfect", ReviewFilter())
    assert by_meaning[0]["review_text"] == "The crust is perfect"
    assert {str(r["id"]) for r in by_meaning} <= {
        str(i) for i in ids(conn, "reviews", copy)
    }


def test_the_copy_starts_with_no_qa_history_and_the_original_keeps_its(
    api, conn, make_user, make_original, make_token
):
    owner = make_user()
    original = make_original(owner)
    headers = auth(make_token(str(owner)))

    copy = save_as(api, make_token, owner, original, {"name": "Copy"}).json()["id"]

    copy_history = api.get(f"/api/v1/targets/{copy}/questions", headers=headers)
    assert copy_history.json()["items"] == []
    history = api.get(f"/api/v1/targets/{original}/questions", headers=headers)
    assert [q["question"] for q in history.json()["items"]] == ["Is the crust good?"]


def test_renaming_the_copy_does_not_rename_the_original(
    api, conn, make_user, make_original, make_token
):
    owner = make_user()
    original = make_original(owner)
    headers = auth(make_token(str(owner)))
    copy = save_as(api, make_token, owner, original, {"name": "Copy"}).json()["id"]

    api.patch(f"/api/v1/targets/{copy}", json={"name": "Renamed"}, headers=headers)

    names = {
        t: api.get(f"/api/v1/targets/{t}", headers=headers).json()["name"]
        for t in (original, copy)
    }
    assert names == {original: NAME, copy: "Renamed"}


def test_deleting_the_copy_keeps_the_original_and_its_reviews(
    api, conn, make_user, make_original, make_token
):
    owner = make_user()
    original = make_original(owner)
    headers = auth(make_token(str(owner)))
    before = (counts(conn, original), dataset(conn, original))
    copy = save_as(api, make_token, owner, original, {"name": "Copy"}).json()["id"]

    assert api.delete(f"/api/v1/targets/{copy}", headers=headers).status_code == 204

    assert counts(conn, copy) == {
        "runs": 0,
        "reviews": 0,
        "rejections": 0,
        "questions": 0,
    }
    assert (counts(conn, original), dataset(conn, original)) == before
    assert api.get(f"/api/v1/targets/{original}", headers=headers).status_code == 200


def test_new_runs_and_reviews_on_the_copy_do_not_change_the_original(
    api, conn, make_user, make_original, make_token, save_run
):
    owner = make_user()
    original = make_original(owner)
    copy = save_as(api, make_token, owner, original, {"name": "Copy"}).json()["id"]
    before = (counts(conn, original), dataset(conn, original))

    save_run(copy, owner, [1, 1, 3], text="Only on the copy")

    assert counts(conn, copy)["runs"] == 2
    assert counts(conn, copy)["reviews"] == len(REVIEWS) + 3
    assert (counts(conn, original), dataset(conn, original)) == before


def test_refreshing_the_copy_only_changes_the_copy(
    api, conn, make_user, make_original, make_token
):
    # The copy shares the original's place id; the worker refreshes it without
    # tripping "one target per place per owner".
    owner = make_user()
    original = make_original(owner)
    copy = save_as(api, make_token, owner, original, {"name": "Copy"}).json()["id"]
    before = (counts(conn, original), dataset(conn, original))
    run = IngestionRunRepository(conn).create_run(copy, owner)
    conn.execute(
        "update public.ingestion_runs set queued_at = now() - interval '100 years' "
        "where id = %s",
        (run["id"],),
    )
    open_source, _ = serpapi()

    assert process_next_run(
        make_pipeline(conn, open_source, reviews=ReviewRepository(conn))
    )

    status = conn.execute(
        "select status::text from public.ingestion_runs where id = %s", (run["id"],)
    ).fetchone()["status"]
    # Saved, with the recorded page's 12 rating-only reviews skipped (as in test_runs).
    assert status == "PARTIAL"
    assert counts(conn, copy)["reviews"] > len(REVIEWS)
    assert (counts(conn, original), dataset(conn, original)) == before


def test_an_active_run_is_not_copied(api, conn, make_user, make_original, make_token):
    owner = make_user()
    original = make_original(owner)
    runs = IngestionRunRepository(conn)
    active = runs.mark_running(runs.create_run(original, owner)["id"])
    ReviewRepository(conn).bulk_insert(
        active["id"],
        original,
        owner,
        [
            ReviewCreate(
                rating=3, review_text="Still saving", mapping_version="serpapi@1"
            )
        ],
    )

    response = save_as(api, make_token, owner, original, {"name": "Copy"})

    copy = response.json()["id"]
    assert counts(conn, original)["runs"] == 2
    assert counts(conn, copy) == {
        "runs": 1,
        "reviews": len(REVIEWS),
        "rejections": 1,
        "questions": 0,
    }
    texts = {r["review_text"] for r in dataset(conn, copy)["reviews"]}
    assert "Still saving" not in texts
    assert response.json()["ingestion_status"] == "COMPLETED"
    # Nothing is running on the copy, so it can start its own run.
    assert runs.create_run(copy, owner)["status"] == "QUEUED"


def test_save_as_ignores_a_source_url_or_owner_id_in_the_body(
    api, conn, make_user, make_original, make_token
):
    owner, other = make_user(), make_user()
    original = make_original(owner)

    response = save_as(
        api,
        make_token,
        owner,
        original,
        {"name": "Copy", "source_url": OTHER_URL, "owner_id": str(other)},
    )

    assert response.status_code == 201
    row = conn.execute(
        "select owner_id, source_url from public.analysis_targets where id = %s",
        (response.json()["id"],),
    ).fetchone()
    assert row == {"owner_id": owner, "source_url": PLACE_URL}


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "!!!"},
        {"name": "x" * 201},
        {"name": "Joe\nPizza"},
        {},
    ],
    ids=["empty", "spaces", "no-letter", "too-long", "line-break", "missing"],
)
def test_a_bad_name_is_422_and_nothing_is_created(
    api, conn, make_user, make_original, make_token, body
):
    owner = make_user()
    original = make_original(owner)
    before = everything(conn)

    response = save_as(api, make_token, owner, original, body)

    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["field"] == "name"
    assert everything(conn) == before


def test_user_b_cannot_save_as_from_user_a_target(
    api, conn, make_user, make_original, make_token
):
    user_a, user_b = make_user(), make_user()
    original = make_original(user_a)
    before = (everything(conn), counts(conn, original), dataset(conn, original))

    response = save_as(api, make_token, user_b, original, {"name": "B's copy"})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"
    for text in [NAME, *(text for text, _, _ in REVIEWS)]:
        assert text not in response.text
    assert (everything(conn), counts(conn, original), dataset(conn, original)) == before
    b_list = api.get("/api/v1/targets", headers=auth(make_token(str(user_b))))
    assert b_list.json()["items"] == []


def test_save_as_from_a_missing_target_is_404(api, conn, make_user, make_token):
    before = everything(conn)

    response = save_as(api, make_token, make_user(), uuid.uuid4(), {"name": "Copy"})

    assert response.status_code == 404
    assert everything(conn) == before


@pytest.mark.parametrize(
    ("table", "copied", "skipped"),
    [
        ("analysis_targets", target_copies.TARGET_COPIED, target_copies.TARGET_SKIPPED),
        ("ingestion_runs", target_copies.RUN_COPIED, target_copies.RUN_SKIPPED),
        ("reviews", target_copies.REVIEW_COPIED, target_copies.REVIEW_SKIPPED),
        (
            "ingestion_rejections",
            target_copies.REJECTION_COPIED,
            target_copies.REJECTION_SKIPPED,
        ),
    ],
)
def test_save_as_decides_about_every_column(conn, table, copied, skipped):
    # A migration that adds a column to one of these tables fails here until
    # repositories/target_copies.py lists it as copied or as skipped on purpose.
    columns = conn.execute(
        "select column_name from information_schema.columns "
        "where table_schema = 'public' and table_name = %s",
        (table,),
    ).fetchall()

    assert not set(copied) & set(skipped)
    assert {c["column_name"] for c in columns} == set(copied) | set(skipped)
