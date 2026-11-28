"""Review Story: the numbers, against real Postgres and a dataset worked out by hand.

Skipped without TEST_DATABASE_URL. The ranking rule alone is tested without a
database in tests/unit/test_story_counts.py.

The ten reviews below, and what each phase should count (by hand):

    Checkout [checkout, register]: a(1) b(2) c(5)       -> 3 mentions, 2 low, avg 2.67
    Food     [burger, fries]:      d(5) e(1) f(3) g(4)  -> 4 mentions, 1 low, avg 3.25
    Wait     [wait]:               h(2) i(5)            -> 2 mentions, 1 low, avg 3.5
"""

import pytest

from app.repositories.review_search import ReviewSearchRepository
from app.repositories.reviews import ReviewRepository
from app.repositories.targets import TargetRepository
from app.schemas.reviews import ReviewCreate
from app.services.stories.counts import Phase, count_mentions, rank_by_gap

URL = "https://www.google.com/maps/place/Joes+Pizza"

REVIEWS = [
    ("Checkout took forever", 1),  # a
    ("The register was broken", 2),  # b
    ("Easy checkout, friendly cashier", 5),  # c
    ("Great burger", 5),  # d
    ("Cold fries and a dry burger", 1),  # e
    ("Burger was fine", 3),  # f
    ("Fries were hot", 4),  # g
    ("Long wait at the door", 2),  # h
    ("No wait, quick service", 5),  # i
    ("Lovely patio", 4),  # j: no phase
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
def search(conn, make_user):
    owner = make_user()
    target_id = _target(conn, owner, REVIEWS)
    return ReviewSearchRepository.for_owner(conn, target_id, owner)


def test_checkout_counts_match_the_hand_calculation(search):
    result = count_mentions(search, ["checkout", "register"])

    assert (result.mentions, result.low_rated_mentions) == (3, 2)
    assert result.average_rating == pytest.approx(2.67, abs=0.01)


def test_food_counts_match_the_hand_calculation(search):
    result = count_mentions(search, ["burger", "fries"])

    assert (result.mentions, result.low_rated_mentions) == (4, 1)
    assert result.average_rating == pytest.approx(3.25)


def test_wait_counts_match_the_hand_calculation(search):
    result = count_mentions(search, ["wait"])

    assert (result.mentions, result.low_rated_mentions) == (2, 1)
    assert result.average_rating == pytest.approx(3.5)


def test_pain_points_are_counted_the_same_way(search):
    broken = count_mentions(search, ["register"])  # only b (2 stars)
    slow = count_mentions(search, ["checkout"])  # a (1) and c (5)

    assert (broken.mentions, broken.low_rated_mentions) == (1, 1)
    assert broken.average_rating == pytest.approx(2.0)
    assert (slow.mentions, slow.low_rated_mentions) == (2, 1)
    assert slow.average_rating == pytest.approx(3.0)


def test_nothing_mentioning_it_is_zero_with_no_average(search):
    result = count_mentions(search, ["parking"])

    assert (result.mentions, result.low_rated_mentions) == (0, 0)
    assert result.average_rating is None


def test_phases_rank_by_low_rated_mentions_then_journey_position(search):
    phases = [
        Phase(2, "Food", count_mentions(search, ["burger", "fries"])),
        Phase(1, "Wait", count_mentions(search, ["wait"])),
        Phase(3, "Checkout", count_mentions(search, ["checkout", "register"])),
    ]

    # Checkout has 2 low-rated mentions; Wait and Food tie on 1, so Wait (position 1) wins.
    assert [p.name for p in rank_by_gap(phases)] == ["Checkout", "Wait", "Food"]


def test_another_targets_reviews_are_never_counted(conn, make_user):
    me, other = make_user(), make_user()
    mine = _target(conn, me, [("Checkout was fine", 5)])
    _target(conn, other, [("Checkout was awful", 1)] * 3, name="Theirs")
    search = ReviewSearchRepository.for_owner(conn, mine, me)

    result = count_mentions(search, ["checkout"])

    assert (result.mentions, result.low_rated_mentions) == (1, 0)
