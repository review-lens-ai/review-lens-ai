"""Review Story: the ranking rule and the search text, without a database."""

import pytest

from app.services.stories.counts import Mentions, Phase, keyword_query, rank_by_gap


def _phase(position, name, low):
    return Phase(
        position,
        name,
        Mentions(mentions=low + 5, low_rated_mentions=low, average_rating=3.0),
    )


def test_the_biggest_gap_comes_first():
    phases = [_phase(1, "A", 3), _phase(2, "B", 9), _phase(3, "C", 5)]

    assert [p.name for p in rank_by_gap(phases)] == ["B", "C", "A"]


def test_equal_gaps_keep_the_journey_order():
    phases = [_phase(3, "C", 4), _phase(1, "A", 4), _phase(2, "B", 4)]

    assert [p.name for p in rank_by_gap(phases)] == ["A", "B", "C"]


def test_ranking_does_not_change_the_input_list():
    phases = [_phase(1, "A", 1), _phase(2, "B", 2)]

    rank_by_gap(phases)

    assert [p.name for p in phases] == ["A", "B"]


def test_any_of_the_keywords_finds_a_review_and_a_phrase_stays_together():
    assert (
        keyword_query(["checkout", " self checkout "]) == 'checkout or "self checkout"'
    )


def test_no_keywords_is_an_error():
    from app.services.stories.counts import count_mentions

    with pytest.raises(ValueError):
        count_mentions(None, [" ", ""])
