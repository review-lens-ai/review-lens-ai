"""The Review Story contract: the generation job, the finished story, and what is saved.

A story is made by a background job, the same way ingestion runs are: the API queues it
and returns at once, a worker runs the steps, and the page polls until it finishes.

    ReviewStoryJob       one generation: status, times, error code. No content.
    ReviewStoryResponse  a COMPLETED job with its content and quotes.
    LatestReviewStory    what the Story tab polls: the latest completed story, and the
                         newest job when that one has not completed (so the previous
                         story stays on screen while a new one is made, or after it fails).

Saved (review_stories.content, jsonb, set only when the job completes): StoryContent

    {
      "schema_version": 1,
      "review_count":   42,        reviews the story was made from
      "average_rating": 3.67,
      "headline":       "short title for the first slide",
      "summary":        "two or three sentences",
      "keep_doing":     [Finding, ...],   praise, most mentioned first
      "phases":         [Phase, ...]      display order: biggest gap first
    }

    Phase:   {"position", "name", "keywords", "mentions", "low_rated_mentions",
              "average_rating", "narration", "pain_points": [Finding, ...]}
    Finding: {"label", "description", "mentions", "low_rated_mentions",
              "average_rating", "review_ids"}

- Every number comes from SQL (services/stories/counts.py), never from the model.
  The model only names the phases, groups the findings and writes the text.
- Content cites reviews by id only. Quote text is never saved, so a quote is always
  real review text. A cited review that no longer exists in the target's dataset is
  missing from `quotes`, and the UI and exports skip it.
- Every text field and list has a maximum, so an oversized model reply cannot be
  saved even if a check upstream misses it.
- Low-rated means 1 to 2 stars. "Biggest gap" is the most low-rated mentions, with
  the phase's position in the journey breaking ties (rank_by_gap).

Design notes: docs/architecture/review-story.md.
"""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.schemas.qa import EvidenceReview

# Same values as the review_stories.status column. QUEUED and RUNNING are "active":
# a target has at most one active job.
StoryStatus = Literal["QUEUED", "RUNNING", "COMPLETED", "FAILED"]

# Why a job failed. Codes, never raw error text; the UI turns each into a message.
StoryErrorCode = Literal[
    "MODEL_UNAVAILABLE",  # a model call failed or was refused
    "INVALID_MODEL_REPLY",  # a reply failed its checks (shape, sizes, unknown labels)
    "TIMEOUT",  # no progress for too long; the worker stopped it
    "UNEXPECTED",
]

MIN_PHASES = 3
MAX_PHASES = 6
MAX_PAIN_POINTS = 5  # per phase
MAX_KEEP_DOING = 5
MAX_KEYWORDS = 10  # per phase
MAX_QUOTES = 3  # per finding

# Long enough for "Ordering at the counter", short enough for a slide title.
NAME_MAX_LENGTH = 40
KEYWORD_MAX_LENGTH = 40
HEADLINE_MAX_LENGTH = 100
DESCRIPTION_MAX_LENGTH = 200
NARRATION_MAX_LENGTH = 400
SUMMARY_MAX_LENGTH = 600

Keyword = Annotated[str, StringConstraints(min_length=1, max_length=KEYWORD_MAX_LENGTH)]


class _Counts(BaseModel):
    """How many reviews mention something, and how they rated it."""

    # extra="forbid": a misspelled field in saved content fails loudly instead of
    # being dropped. serialization_defaults_required: a field with a default is
    # always in a response, so the generated frontend types make it required.
    model_config = ConfigDict(
        extra="forbid", frozen=True, json_schema_serialization_defaults_required=True
    )

    mentions: int = Field(ge=0)
    low_rated_mentions: int = Field(ge=0)  # 1 to 2 stars
    average_rating: float | None = Field(ge=1, le=5)  # None when nothing mentions it

    @model_validator(mode="after")
    def _counts_agree(self) -> Self:
        if self.low_rated_mentions > self.mentions:
            raise ValueError("low_rated_mentions cannot exceed mentions")
        if (self.average_rating is None) != (self.mentions == 0):
            raise ValueError("average_rating is null exactly when mentions is 0")
        return self


class Finding(_Counts):
    """A labelled complaint or praise (model call 2), with its counts (SQL)."""

    label: str = Field(min_length=1, max_length=NAME_MAX_LENGTH)
    description: str = Field(min_length=1, max_length=DESCRIPTION_MAX_LENGTH)
    # Quotes, best first.
    review_ids: list[UUID] = Field(default_factory=list, max_length=MAX_QUOTES)


class Phase(_Counts):
    """One step of a customer's visit (model call 1), with its counts (SQL)."""

    position: int = Field(ge=1)  # order in the journey, 1 first
    name: str = Field(min_length=1, max_length=NAME_MAX_LENGTH)
    # What the counts searched for.
    keywords: list[Keyword] = Field(min_length=1, max_length=MAX_KEYWORDS)
    narration: str = Field(
        min_length=1, max_length=NARRATION_MAX_LENGTH
    )  # model call 3
    # Most low-rated first.
    pain_points: list[Finding] = Field(default_factory=list, max_length=MAX_PAIN_POINTS)


class StoryContent(BaseModel):
    model_config = ConfigDict(
        extra="forbid", frozen=True, json_schema_serialization_defaults_required=True
    )

    # Bumped when the shape changes, so old saved stories can still be read.
    schema_version: Literal[1] = 1
    review_count: int = Field(ge=0)
    average_rating: float | None = Field(ge=1, le=5)
    headline: str = Field(min_length=1, max_length=HEADLINE_MAX_LENGTH)
    summary: str = Field(min_length=1, max_length=SUMMARY_MAX_LENGTH)
    keep_doing: list[Finding] = Field(default_factory=list, max_length=MAX_KEEP_DOING)
    phases: list[Phase] = Field(min_length=MIN_PHASES, max_length=MAX_PHASES)

    @model_validator(mode="after")
    def _positions_unique(self) -> Self:
        positions = [phase.position for phase in self.phases]
        if len(set(positions)) != len(positions):
            raise ValueError("each phase needs its own position")
        return self

    def cited_review_ids(self) -> list[UUID]:
        """Every review the story quotes, once each, in story order. These are the
        reviews the API reads back as `quotes`."""
        findings = [
            *self.keep_doing,
            *(p for ph in self.phases for p in ph.pain_points),
        ]
        return list(dict.fromkeys(i for f in findings for i in f.review_ids))


class ReviewStoryJob(BaseModel):
    """One story generation, as the API reports it (like IngestionRunResponse)."""

    id: UUID
    target_id: UUID
    status: StoryStatus
    queued_at: datetime  # when the job (last) entered the queue
    started_at: datetime | None  # None while it waits in the queue
    finished_at: datetime | None  # None while it is still going
    error_code: StoryErrorCode | None  # set exactly when FAILED

    @model_validator(mode="after")
    def _times_and_error_match_status(self) -> Self:
        finished = self.status in ("COMPLETED", "FAILED")
        if (self.finished_at is not None) != finished:
            raise ValueError("finished_at is set exactly when the job has finished")
        if self.status == "QUEUED" and self.started_at is not None:
            raise ValueError("a queued job has not started")
        if (self.error_code is not None) != (self.status == "FAILED"):
            raise ValueError("error_code is set exactly when the job failed")
        return self


class ReviewStoryResponse(ReviewStoryJob):
    """A finished story. Only a COMPLETED job has content."""

    status: Literal["COMPLETED"]
    finished_at: datetime  # a finished story always has one
    error_code: None  # and never an error
    content: StoryContent
    # The cited reviews that still exist in the target's dataset, read from the
    # reviews table. Look a Finding's review_ids up here; skip ids that are missing.
    quotes: list[EvidenceReview]


class LatestReviewStory(BaseModel):
    """What the Story tab shows and polls (GET .../stories/latest).

    story: the latest COMPLETED story, or None when there has never been one.
    job:   the newest job when it has not completed (QUEUED, RUNNING or FAILED), so
           the tab can show "generating" or "failed, try again" above the previous
           story. None when the newest job is `story` itself, or there are no jobs."""

    story: ReviewStoryResponse | None
    job: ReviewStoryJob | None

    @model_validator(mode="after")
    def _job_is_unfinished_or_failed(self) -> Self:
        if self.job is not None and self.job.status == "COMPLETED":
            raise ValueError("a completed job is reported as the story, not the job")
        return self


class ReviewStoryList(BaseModel):
    """Every job of a target, newest first. A target has few, so not paginated."""

    items: list[ReviewStoryJob]
