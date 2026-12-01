"""Review Story: make one story from a target's saved reviews.

    content = generate_story(model, search, place=..., platform=..., summary=...,
                             saved=..., save_step=...)

The steps, one at a time (docs/architecture/review-story.md):

    1. sample the reviews                  SQL     sampling.labelled_sample
    2. name the phases                     model   prompts.name_phases       -> saved "phases"
    3. count each phase                    SQL     counts.count_mentions
    4. group each phase's findings         model   prompts.group_pain_points -> saved "pain_points"
    5. count each finding, read its quotes SQL     counts.count_mentions, search.get_many
    6. write the narration                 model   prompts.write_narration
    7. assemble the StoryContent           its own validation checks the limits

Rules:
- SAVED STEPS ARE SKIPPED: `saved` holds the model steps a failed attempt already
  finished; they are not asked again. Each finished step goes to save_step at once.
- IDS, NEVER LABELS, ARE SAVED: the model sees reviews as R1, R2, ... and cites them
  that way, but a label only means something for the reviews shown in that one call.
  Cited labels are turned into review ids right after each call.
- THE MODEL NEVER COUNTS: every number comes from SQL (counts.py).
- NOTHING FINAL IS SAVED HERE: the caller saves the returned content, or marks the
  job failed when this raises (ModelUnavailableError, StoryReplyError, or a
  ValidationError when the assembled story breaks the contract).
"""

from collections.abc import Callable
from uuid import UUID

from app.llm import ChatModel
from app.repositories.review_search import ReviewSearchRepository
from app.schemas.stories import (
    MAX_KEEP_DOING,
    MAX_PAIN_POINTS,
    MAX_QUOTES,
    Finding,
    StoryContent,
)
from app.schemas.stories import Phase as StoryPhase
from app.services.qa.tools.labels import LabelBook
from app.services.qa.tools.review_filter import ReviewFilter
from app.services.stories.counts import (
    LOW_RATING_MAX,
    Mentions,
    Phase,
    count_mentions,
    keyword_query,
    rank_by_gap,
)
from app.services.stories.prompts import (
    PainPointFacts,
    PhaseFacts,
    group_pain_points,
    name_phases,
    write_narration,
)
from app.services.stories.sampling import labelled_sample

# How many of a phase's reviews call 2 sees: the most relevant low-rated ones and
# the most relevant high-rated ones, so it can find both complaints and praise.
REVIEWS_PER_SIDE = 6
HIGH_RATING_MIN = 4

SaveStep = Callable[[str, object], None]


def generate_story(
    model: ChatModel,
    search: ReviewSearchRepository,
    *,
    place: str,
    platform: str,
    summary: dict,
    saved: dict,
    save_step: SaveStep,
) -> StoryContent:
    """The story for search's target. summary is summary_for_target's dict; saved is
    the job's stage_results; save_step(step, result) keeps one finished model step."""
    phases = saved.get("phases")
    if phases is None:
        phases = _name_phases(model, search, place, platform, summary)
        save_step("phases", phases)
    phase_counts = {p["name"]: count_mentions(search, p["keywords"]) for p in phases}

    points = dict(saved.get("pain_points", {}))
    for phase in phases:
        if phase["name"] not in points:
            points[phase["name"]] = _group(model, search, place, phase, phases)
            save_step("pain_points", points)

    point_counts, quotes = _count_points(search, points)
    facts = _facts(phases, phase_counts, points, point_counts, quotes)
    narration = write_narration(model, place=place, facts=facts)
    return _assemble(summary, phases, phase_counts, points, point_counts, narration)


# --- The model steps --------------------------------------------------------------


def _name_phases(model, search, place, platform, summary) -> list[dict]:
    """Call 1 on a sample of every star level. Phases carry no labels, so they are
    saved as the model gave them, numbered in visit order."""
    sample = labelled_sample(search, LabelBook())
    reply = name_phases(
        model, place=place, platform=platform, summary=summary, sample=sample
    )
    return [
        {"position": i, "name": p.name, "keywords": p.keywords}
        for i, p in enumerate(reply.phases, start=1)
    ]


def _group(model, search, place, phase: dict, phases: list[dict]) -> list[dict]:
    """Call 2 for one phase, with its own LabelBook. Each point's cited labels become
    review ids before anything is saved. A phase no review mentions has none."""
    reviews = _phase_reviews(search, phase["keywords"])
    if not reviews:
        return []
    book = LabelBook()
    labelled = [
        (book.source_for(r["id"], f"{r['rating']} stars").label, r) for r in reviews
    ]
    reply = group_pain_points(
        model,
        place=place,
        phase=phase["name"],
        reviews=labelled,
        other_phases=[p["name"] for p in phases if p["name"] != phase["name"]],
    )
    return [
        {
            "kind": point.kind,
            "label": point.label,
            "description": point.description,
            "keywords": point.keywords,
            "review_ids": _ids(book, point.cited),
        }
        for point in reply.pain_points
    ]


def _ids(book: LabelBook, labels: list[str]) -> list[str]:
    """The review ids behind the cited labels (call 2 already refuses a label it was
    not shown, so none is dropped in practice)."""
    ids = (book.review_id_for(label) for label in labels)
    return [str(review_id) for review_id in ids if review_id is not None]


def _phase_reviews(search: ReviewSearchRepository, keywords: list[str]) -> list[dict]:
    """The reviews that mention the phase most: up to REVIEWS_PER_SIDE low-rated
    (1 to 2 stars) and as many high-rated (4 to 5 stars)."""
    query = keyword_query(keywords)
    low = ReviewFilter(keywords=query, max_rating=LOW_RATING_MAX)
    high = ReviewFilter(keywords=query, min_rating=HIGH_RATING_MIN)
    return [
        *search.search(low, order="relevance", limit=REVIEWS_PER_SIDE),
        *search.search(high, order="relevance", limit=REVIEWS_PER_SIDE),
    ]


# --- The numbers and the story -----------------------------------------------------


def _count_points(
    search: ReviewSearchRepository, points: dict[str, list[dict]]
) -> tuple[dict[tuple[str, str], Mentions], dict[str, dict]]:
    """Each point's counts, keyed by (phase, label), and the cited reviews by id.
    get_many only returns this target's reviews, so a cited id from anywhere else
    is dropped here."""
    counts = {
        (phase, point["label"]): count_mentions(search, point["keywords"])
        for phase, phase_points in points.items()
        for point in phase_points
    }
    cited = {
        i
        for phase_points in points.values()
        for p in phase_points
        for i in p["review_ids"]
    }
    reviews = search.get_many([UUID(i) for i in cited]) if cited else []
    return counts, {str(r["id"]): r for r in reviews}


def _facts(phases, phase_counts, points, point_counts, quotes) -> list[PhaseFacts]:
    """The phases with their final numbers, in journey order, for call 3."""
    return [
        PhaseFacts(
            name=phase["name"],
            mentions=phase_counts[phase["name"]].mentions,
            low_rated_mentions=phase_counts[phase["name"]].low_rated_mentions,
            average_rating=phase_counts[phase["name"]].average_rating,
            pain_points=tuple(
                PainPointFacts(
                    kind=point["kind"],
                    label=point["label"],
                    mentions=point_counts[phase["name"], point["label"]].mentions,
                    average_rating=point_counts[
                        phase["name"], point["label"]
                    ].average_rating,
                    quotes=tuple(
                        quotes[i]["review_text"]
                        for i in point["review_ids"]
                        if i in quotes
                    ),
                )
                for point in points[phase["name"]]
            ),
        )
        for phase in phases
    ]


def _assemble(
    summary, phases, phase_counts, points, point_counts, narration
) -> StoryContent:
    """The saved shape. Praise from every phase is keep_doing, most mentioned first;
    each phase keeps its complaints, most low-rated first; the phases go biggest gap
    first (rank_by_gap). StoryContent's own validation checks every limit."""
    written = {entry.phase: entry.narration for entry in narration.phases}

    def finding(phase: str, point: dict) -> Finding:
        counted = point_counts[phase, point["label"]]
        return Finding(
            label=point["label"],
            description=point["description"],
            review_ids=point["review_ids"][:MAX_QUOTES],
            mentions=counted.mentions,
            low_rated_mentions=counted.low_rated_mentions,
            average_rating=counted.average_rating,
        )

    # Saved steps come back from jsonb, which does not keep key order, so the phases
    # list sets the order and ties are broken by label: the same input always gives
    # the same story.
    praise = [
        finding(phase["name"], point)
        for phase in phases
        for point in points[phase["name"]]
        if point["kind"] == "praise"
    ]
    ranked = rank_by_gap(
        [Phase(p["position"], p["name"], phase_counts[p["name"]]) for p in phases]
    )
    by_name = {p["name"]: p for p in phases}
    story_phases = []
    for ranked_phase in ranked:
        phase = by_name[ranked_phase.name]
        complaints = [
            finding(phase["name"], point)
            for point in points[phase["name"]]
            if point["kind"] == "complaint"
        ]
        complaints.sort(key=lambda f: (-f.low_rated_mentions, -f.mentions, f.label))
        counted = phase_counts[phase["name"]]
        story_phases.append(
            StoryPhase(
                position=phase["position"],
                name=phase["name"],
                keywords=phase["keywords"],
                narration=written[phase["name"]],
                pain_points=complaints[:MAX_PAIN_POINTS],
                mentions=counted.mentions,
                low_rated_mentions=counted.low_rated_mentions,
                average_rating=counted.average_rating,
            )
        )
    praise.sort(key=lambda f: (-f.mentions, f.label))
    return StoryContent(
        review_count=summary["review_count"],
        average_rating=summary["average_rating"],
        headline=narration.headline,
        summary=narration.summary,
        keep_doing=praise[:MAX_KEEP_DOING],
        phases=story_phases,
    )
