"""The numbers behind a Review Story, calculated from the saved reviews (never by
the model).

    count_mentions(search, keywords) -> Mentions
    rank_by_gap(phases)              -> phases, biggest gap first

A "mention" is a review that contains the phase's (or pain point's) keywords, found
the way the Q&A finds them: by word stem with Postgres full-text search. So a count
is an approximation of "reviews that talk about this", and the story says so.

Low-rated means 1 to 2 stars. The biggest gap is the phase with the most low-rated
mentions; the phase's position in the journey breaks ties.
"""

from dataclasses import dataclass

from app.repositories.review_search import ReviewSearchRepository
from app.services.qa.tools.review_filter import ReviewFilter

LOW_RATING_MAX = 2


@dataclass(frozen=True)
class Mentions:
    mentions: int
    low_rated_mentions: int
    average_rating: float | None  # None when nothing mentions it


@dataclass(frozen=True)
class Phase:
    position: int  # order in the journey, 1 first
    name: str
    mentions: Mentions
    pain_points: tuple[tuple[str, Mentions], ...] = ()


def keyword_query(keywords: list[str]) -> str:
    """The keywords as one search that finds a review with ANY of them. A keyword of
    several words must appear as that phrase."""
    parts = [f'"{k.strip()}"' if " " in k.strip() else k.strip() for k in keywords]
    return " or ".join(part for part in parts if part)


def count_mentions(search: ReviewSearchRepository, keywords: list[str]) -> Mentions:
    query = keyword_query(keywords)
    if not query:
        raise ValueError("keywords must not be empty")
    everything = search.stats(ReviewFilter(keywords=query))
    low = search.stats(ReviewFilter(keywords=query, max_rating=LOW_RATING_MAX))
    return Mentions(
        mentions=everything["review_count"],
        low_rated_mentions=low["review_count"],
        average_rating=everything["average_rating"],
    )


def rank_by_gap(phases: list[Phase]) -> list[Phase]:
    """Most low-rated mentions first; equal counts keep the journey order."""
    return sorted(phases, key=lambda p: (-p.mentions.low_rated_mentions, p.position))
