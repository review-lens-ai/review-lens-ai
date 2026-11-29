"""Review Story: which reviews the model reads, against real Postgres.

Skipped without TEST_DATABASE_URL.
"""

import pytest

from app.repositories.review_search import ReviewSearchRepository
from app.repositories.reviews import ReviewRepository
from app.repositories.targets import TargetRepository
from app.schemas.reviews import ReviewCreate
from app.services.qa.tools.labels import LabelBook
from app.services.stories.sampling import labelled_sample

URL = "https://www.google.com/maps/place/Joes+Pizza"

# (text, rating). Lengths differ so "longest first" has no ties.
REVIEWS = [
    ("Waited an hour for cold food", 1),
    ("Awful", 1),
    ("Rude cashier and dirty tables", 1),
    ("Lovely friendly staff, really kind", 2),  # a 2-star review that praises
    ("Okay", 2),
    ("Average meal", 3),
    ("Great food but the line was far too long", 4),  # a 4-star review that complains
    ("Nice", 4),
    ("Good place to eat with kids", 4),
    ("Perfect", 5),
    ("Best burger in town, truly", 5),
    ("Loved it", 5),
]


def _target(conn, owner_id, reviews, name="Joe's"):
    target = TargetRepository(conn).create(owner_id, name, "google_maps", URL)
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
            ReviewCreate(rating=r, review_text=t, mapping_version="serpapi@1")
            for t, r in reviews
        ],
    )
    return target["id"]


@pytest.fixture
def owner(make_user):
    return make_user()


def _sample(conn, owner, target_id, per_rating=2):
    search = ReviewSearchRepository.for_owner(conn, target_id, owner)
    return labelled_sample(search, LabelBook(), per_rating)


def test_it_takes_the_same_number_from_every_star_level(conn, owner):
    sample = _sample(conn, owner, _target(conn, owner, REVIEWS))

    counts = {r: sum(1 for _, rev in sample if rev["rating"] == r) for r in range(1, 6)}
    assert counts == {1: 2, 2: 2, 3: 1, 4: 2, 5: 2}  # 3 stars has only one review


def test_within_a_level_the_longest_reviews_come_first(conn, owner):
    sample = _sample(conn, owner, _target(conn, owner, REVIEWS))

    one_star = [rev["review_text"] for _, rev in sample if rev["rating"] == 1]
    assert one_star == ["Rude cashier and dirty tables", "Waited an hour for cold food"]


def test_a_two_star_praise_and_a_four_star_complaint_are_both_in_it(conn, owner):
    texts = {
        rev["review_text"]
        for _, rev in _sample(conn, owner, _target(conn, owner, REVIEWS))
    }

    assert "Lovely friendly staff, really kind" in texts
    assert "Great food but the line was far too long" in texts


def test_the_same_reviews_give_the_same_sample_whatever_order_they_were_saved_in(
    conn, owner
):
    forward = _sample(conn, owner, _target(conn, owner, REVIEWS))
    backward = _sample(conn, owner, _target(conn, owner, REVIEWS[::-1], name="Again"))

    assert [(label, r["review_text"]) for label, r in forward] == [
        (label, r["review_text"]) for label, r in backward
    ]


def test_reading_it_twice_gives_the_same_sample(conn, owner):
    target_id = _target(conn, owner, REVIEWS)

    assert [r["id"] for _, r in _sample(conn, owner, target_id)] == [
        r["id"] for _, r in _sample(conn, owner, target_id)
    ]


def test_reviews_are_labelled_r1_r2_in_sample_order(conn, owner):
    sample = _sample(conn, owner, _target(conn, owner, REVIEWS))

    assert [label for label, _ in sample] == [
        f"R{n}" for n in range(1, len(sample) + 1)
    ]
    assert [r["rating"] for _, r in sample] == sorted(r["rating"] for _, r in sample)


def test_it_never_includes_another_targets_reviews(conn, make_user):
    me, other = make_user(), make_user()
    mine = _target(conn, me, [("My own review", 5)])
    _target(conn, other, [("Zebra secret", 5)], name="Theirs")

    texts = [rev["review_text"] for _, rev in _sample(conn, me, mine)]

    assert texts == ["My own review"]
