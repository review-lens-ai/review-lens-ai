"""Review Story endpoints (Review Story issue 2), mounted under /api/v1/targets.

    POST   /targets/{target_id}/stories                   -> 202 ReviewStoryJob
    GET    /targets/{target_id}/stories/latest            -> LatestReviewStory
    GET    /targets/{target_id}/stories                   -> ReviewStoryList
    GET    /targets/{target_id}/stories/{story_id}        -> ReviewStoryResponse
    POST   /targets/{target_id}/stories/{story_id}/retry  -> 202 ReviewStoryJob
    DELETE /targets/{target_id}/stories/{story_id}        -> 204

A story is a background job, like an ingestion run (docs/architecture/review-story.md):
POST only queues it and a worker makes it, so nothing here calls the model.

- Ownership comes from the token. Another user's target or story is a 404, checked
  before anything else, the same as a missing one (S1-BR-008).
- The gate: a target with fewer than STORY_MIN_REVIEWS saved reviews gets 409
  NOT_ENOUGH_REVIEWS, and no job is queued.
- One active (QUEUED or RUNNING) job per target: another is 409 STORY_IN_PROGRESS.
- Quotes are never saved, only review ids. Every read fills `quotes` from the
  target's own reviews, so a quote is always real review text, and a cited review
  that is gone (or belongs to another target) is simply missing.
"""

from typing import Annotated, Protocol
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends

from app.api.targets import get_review_repository, get_target_repository
from app.auth import OwnerId
from app.core.config import Settings, get_settings
from app.core.errors import (
    ConflictError,
    NotEnoughReviewsError,
    NotFoundError,
    StoryInProgressError,
    error_responses,
)
from app.db import get_connection
from app.repositories.review_stories import ReviewStoryRepository
from app.repositories.reviews import ReviewRepository
from app.repositories.targets import TargetRepository
from app.schemas.stories import (
    LatestReviewStory,
    ReviewStoryJob,
    ReviewStoryList,
    ReviewStoryResponse,
    StoryContent,
)

router = APIRouter(prefix="/targets", tags=["stories"])

ACTIVE = ("QUEUED", "RUNNING")


class StoryStore(Protocol):
    """What these endpoints need from story storage (Review Story issue 1).

    Rows are dicts with the review_stories columns (id, target_id, status,
    queued_at, started_at, finished_at, error_code, content). Every method is
    scoped to the target and its owner: another user's story is None."""

    def create_job(self, target_id: UUID, owner_id: str) -> dict:
        """Queue a job. It first fails active jobs that made no progress for too
        long (TIMEOUT), as create_run does for ingestion, so a worker killed by a
        deploy cannot block the target. StoryInProgressError if a job is still
        active."""
        ...

    def latest_completed(self, target_id: UUID, owner_id: str) -> dict | None:
        """The newest COMPLETED job, with its content."""
        ...

    def newest_job(self, target_id: UUID, owner_id: str) -> dict | None:
        """The newest job, whatever its status."""
        ...

    def list_for_target(self, target_id: UUID, owner_id: str) -> list[dict]:
        """Every job, newest first."""
        ...

    def get(self, target_id: UUID, story_id: UUID, owner_id: str) -> dict | None: ...

    def retry(self, target_id: UUID, story_id: UUID, owner_id: str) -> dict:
        """Requeue the newest job if it FAILED, keeping its stage_results.
        StoryInProgressError if another job is active, StoryLimitReachedError if
        the target already has a story this month."""
        ...

    def delete(self, target_id: UUID, story_id: UUID, owner_id: str) -> None: ...


def get_story_store(
    conn: Annotated[psycopg.Connection, Depends(get_connection)],
) -> StoryStore:
    """The story repository (review_stories). API tests replace it with an
    in-memory store."""
    return ReviewStoryRepository(conn)


Stories = Annotated[StoryStore, Depends(get_story_store)]
Targets = Annotated[TargetRepository, Depends(get_target_repository)]
Reviews = Annotated[ReviewRepository, Depends(get_review_repository)]
AppSettings = Annotated[Settings, Depends(get_settings)]


@router.post(
    "/{target_id}/stories",
    status_code=202,
    response_model=ReviewStoryJob,
    responses=error_responses(404, 409),
)
def create_story(
    target_id: UUID,
    owner_id: OwnerId,
    stories: Stories,
    reviews: Reviews,
    settings: AppSettings,
) -> dict:
    """Queue a Review Story for one of the user's targets. Returns at once with the
    QUEUED job; the Story tab polls .../stories/latest. Too few reviews is a 409
    NOT_ENOUGH_REVIEWS and queues nothing; a story already being made is a 409
    STORY_IN_PROGRESS."""
    have = reviews.count_for_target(target_id, owner_id)  # NotFoundError if not yours
    minimum = settings.story_min_reviews
    if have < minimum:
        raise NotEnoughReviewsError(
            f"This analysis has {_reviews(have)}; a story needs at least {minimum}."
        )
    return stories.create_job(target_id, owner_id)


@router.get(
    "/{target_id}/stories/latest",
    response_model=LatestReviewStory,
    responses=error_responses(404),
)
def get_latest_story(
    target_id: UUID,
    owner_id: OwnerId,
    stories: Stories,
    targets: Targets,
    reviews: Reviews,
) -> dict:
    """What the Story tab shows and polls: the latest completed story, and the
    newest job when it has not completed (queued, running or failed), so the
    previous story stays on screen meanwhile. Both are null when there are none."""
    targets.get_owned(target_id, owner_id)
    story = stories.latest_completed(target_id, owner_id)
    job = stories.newest_job(target_id, owner_id)
    if job is not None and job["status"] == "COMPLETED":
        job = None  # the newest job is the story itself
    return {
        "story": None if story is None else _with_quotes(story, owner_id, reviews),
        "job": job,
    }


@router.get(
    "/{target_id}/stories",
    response_model=ReviewStoryList,
    responses=error_responses(404),
)
def list_stories(
    target_id: UUID, owner_id: OwnerId, stories: Stories, targets: Targets
) -> dict:
    """Every story job of one of the user's targets, newest first."""
    targets.get_owned(target_id, owner_id)
    return {"items": stories.list_for_target(target_id, owner_id)}


@router.get(
    "/{target_id}/stories/{story_id}",
    response_model=ReviewStoryResponse,
    responses=error_responses(404),
)
def get_story(
    target_id: UUID,
    story_id: UUID,
    owner_id: OwnerId,
    stories: Stories,
    targets: Targets,
    reviews: Reviews,
) -> dict:
    """One completed story, with its quotes. A story that is not finished is a 404:
    it has no content yet (see .../stories/latest for its progress)."""
    targets.get_owned(target_id, owner_id)
    row = stories.get(target_id, story_id, owner_id)
    if row is None or row["status"] != "COMPLETED":
        raise NotFoundError("Story not found.")
    return _with_quotes(row, owner_id, reviews)


@router.post(
    "/{target_id}/stories/{story_id}/retry",
    status_code=202,
    response_model=ReviewStoryJob,
    responses=error_responses(404, 409),
)
def retry_story(
    target_id: UUID,
    story_id: UUID,
    owner_id: OwnerId,
    stories: Stories,
    targets: Targets,
) -> dict:
    """Queue a failed story again. The worker keeps the steps that already
    finished, so the model calls that worked are not paid for twice. Only the
    newest story can be retried, if it failed (409 otherwise)."""
    targets.get_owned(target_id, owner_id)
    row = _require(stories.get(target_id, story_id, owner_id))
    if row["status"] != "FAILED":
        raise ConflictError("Only a story that failed can be retried.")
    return stories.retry(target_id, story_id, owner_id)


@router.delete(
    "/{target_id}/stories/{story_id}",
    status_code=204,
    responses=error_responses(404, 409),
)
def delete_story(
    target_id: UUID,
    story_id: UUID,
    owner_id: OwnerId,
    stories: Stories,
    targets: Targets,
) -> None:
    """Delete one story. One that is still being made is a 409 STORY_IN_PROGRESS:
    the worker is writing it."""
    targets.get_owned(target_id, owner_id)
    row = _require(stories.get(target_id, story_id, owner_id))
    if row["status"] in ACTIVE:
        raise StoryInProgressError(
            "This story is still being made. Delete it once it has finished."
        )
    stories.delete(target_id, story_id, owner_id)


def _with_quotes(row: dict, owner_id: str, reviews: ReviewRepository) -> dict:
    """A completed story as the API returns it: its content, and the reviews it
    cites, read from the target's own reviews (list_for_target filters by target
    first, so another target's review id matches nothing)."""
    content = StoryContent.model_validate(row["content"])
    cited = content.cited_review_ids()
    quotes = (
        reviews.list_for_target(row["target_id"], owner_id, review_ids=cited)
        if cited
        else []
    )
    return {**row, "content": content, "quotes": quotes}


def _require(row: dict | None) -> dict:
    if row is None:
        raise NotFoundError("Story not found.")
    return row


def _reviews(count: int) -> str:
    return f"{count} review" if count == 1 else f"{count} reviews"
