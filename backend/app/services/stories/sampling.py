"""Which reviews the model reads when it names the phases of a place (Review Story).

    labelled_sample(search, book, per_rating) -> [(label, review), ...]

The sample takes the same number of reviews from every star level, so it is not
tilted towards what most people wrote. It is chosen by rating only, never by
sentiment, so a 2-star review that praises something and a 4-star review that
complains are both in it when they are among their level's longest reviews.

Deterministic: the same saved reviews always give the same sample and the same
labels (R1, R2, ... in the order below). Within a star level the longest reviews
come first (they say the most), and the review id breaks ties.
"""

from app.repositories.review_search import ReviewSearchRepository
from app.services.qa.tools.labels import LabelBook

SAMPLE_PER_RATING = 12


def labelled_sample(
    search: ReviewSearchRepository,
    book: LabelBook,
    per_rating: int = SAMPLE_PER_RATING,
) -> list[tuple[str, dict]]:
    """Up to `per_rating` reviews from each star level, 1 star first, each with the
    label the model will cite. A level with fewer reviews gives all it has."""
    sample = []
    for review in search.sample_per_rating(per_rating):
        stars = "star" if review["rating"] == 1 else "stars"
        source = book.source_for(review["id"], f"{review['rating']} {stars}")
        sample.append((source.label, review))
    return sample
