"""The Review Story contract: what is saved and what the API returns.

Saved (review_stories.content, jsonb): StoryContent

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

Returned (ReviewStoryResponse): the saved row's id, target_id and generated_at, the
content unchanged, and `quotes`: the cited reviews read back from the reviews table.

- Every number comes from SQL (services/stories/counts.py), never from the model.
  The model only names the phases, groups the findings and writes the text.
- Content cites reviews by id only. Quote text is never saved, so a quote is always
  real review text. A cited review that no longer exists in the target's dataset is
  missing from `quotes`, and the UI and exports skip it.
- Low-rated means 1 to 2 stars. "Biggest gap" is the most low-rated mentions, with
  the phase's position in the journey breaking ties (rank_by_gap).

Design notes: docs/architecture/review-story.md.
"""

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.qa import EvidenceReview

MIN_PHASES = 3
MAX_PHASES = 6
# Long enough for "Ordering at the counter", short enough for a slide title.
NAME_MAX_LENGTH = 40


class _Counts(BaseModel):
    """How many reviews mention something, and how they rated it."""

    # extra="forbid": a misspelled field in saved content fails loudly instead of
    # being dropped.
    model_config = ConfigDict(extra="forbid", frozen=True)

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
    description: str = Field(min_length=1)
    review_ids: list[UUID] = Field(default_factory=list)  # quotes, best first


class Phase(_Counts):
    """One step of a customer's visit (model call 1), with its counts (SQL)."""

    position: int = Field(ge=1)  # order in the journey, 1 first
    name: str = Field(min_length=1, max_length=NAME_MAX_LENGTH)
    keywords: list[str] = Field(min_length=1)  # what the counts searched for
    narration: str = Field(min_length=1)  # model call 3
    pain_points: list[Finding] = Field(default_factory=list)  # most low-rated first


class StoryContent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    # Bumped when the shape changes, so old saved stories can still be read.
    schema_version: Literal[1] = 1
    review_count: int = Field(ge=0)
    average_rating: float | None = Field(ge=1, le=5)
    headline: str = Field(min_length=1)
    summary: str = Field(min_length=1)
    keep_doing: list[Finding] = Field(default_factory=list)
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


class ReviewStoryResponse(BaseModel):
    id: UUID
    target_id: UUID
    generated_at: datetime
    content: StoryContent
    # The cited reviews that still exist in the target's dataset, read from the
    # reviews table. Look a Finding's review_ids up here; skip ids that are missing.
    quotes: list[EvidenceReview]


class ReviewStorySummary(BaseModel):
    """One saved story in the list of a target's stories, newest first."""

    id: UUID
    generated_at: datetime
    review_count: int


class ReviewStoryList(BaseModel):
    items: list[ReviewStorySummary]
