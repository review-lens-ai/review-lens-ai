"""Analysis target endpoints, mounted under /api/v1/targets.

The router is mounted on api_router, so every endpoint here already requires a
verified user. Ownership always comes from get_current_user_id (the token),
never from the request.
"""

from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Annotated
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import psycopg
from fastapi import APIRouter, Depends, Query, Response
from fastapi.exceptions import RequestValidationError

from app.api.ingestion_runs import Runs
from app.auth import OwnerId
from app.core.errors import error_responses
from app.db import get_connection
from app.platforms import SUPPORTED_PLATFORM
from app.repositories.questions import QuestionRepository
from app.repositories.reviews import ReviewRepository
from app.repositories.target_copies import TargetCopyRepository
from app.repositories.targets import TargetRepository
from app.schemas.reviews import ReviewPage, ReviewSummary
from app.schemas.targets import (
    TargetCopy,
    TargetCreate,
    TargetList,
    TargetRename,
    TargetResponse,
)
from app.services.export import (
    ExportKind,
    analysis_markdown,
    export_filename,
    reviews_csv,
)
from app.services.qa.tools.review_filter import ReviewFilter

router = APIRouter(prefix="/targets", tags=["targets"])

# A target can hold thousands of reviews; the browser gets them a page at a time.
REVIEW_PAGE_SIZE = 50
MAX_REVIEW_PAGE_SIZE = 100
# Postgres rejects an OFFSET past bigint (a 500); no UI pages this deep anyway.
MAX_REVIEW_OFFSET = 100_000
# S3-014: the most review ids one request may name. An answer's matching reviews are
# at most a few dozen (6 tool calls of up to 10 reviews), so this is generous.
MAX_REVIEW_IDS = 100


def get_target_repository(
    conn: Annotated[psycopg.Connection, Depends(get_connection)],
) -> TargetRepository:
    return TargetRepository(conn)


def get_review_repository(
    conn: Annotated[psycopg.Connection, Depends(get_connection)],
) -> ReviewRepository:
    return ReviewRepository(conn)


def get_question_repository(
    conn: Annotated[psycopg.Connection, Depends(get_connection)],
) -> QuestionRepository:
    return QuestionRepository(conn)


def get_target_copy_repository(
    conn: Annotated[psycopg.Connection, Depends(get_connection)],
) -> TargetCopyRepository:
    return TargetCopyRepository(conn)


Repo = Annotated[TargetRepository, Depends(get_target_repository)]
CopyRepo = Annotated[TargetCopyRepository, Depends(get_target_copy_repository)]
ReviewRepo = Annotated[ReviewRepository, Depends(get_review_repository)]
QuestionRepo = Annotated[QuestionRepository, Depends(get_question_repository)]


Rating = Annotated[int | None, Query(ge=1, le=5)]


def _invalid(field: str, message: str) -> RequestValidationError:
    """A 422 in the same shape as FastAPI's own validation errors."""
    return RequestValidationError(
        [{"loc": ("query", field), "msg": message, "type": "value_error"}]
    )


def review_filter(
    min_rating: Rating = None,
    max_rating: Rating = None,
    start_date: date | None = None,
    end_date: date | None = None,
    timezone: Annotated[str | None, Query(max_length=64)] = None,
) -> ReviewFilter:
    """S3-016: the reviews-list filter from the query string. Every part is optional
    and they combine with AND.

    Ratings are an inclusive range: min 4 is 4 and 5 stars, max 2 is 1 and 2.
    Dates are an inclusive range of whole days in the user's timezone (an IANA
    name such as "America/New_York", sent by the browser; UTC when absent), the
    same days the review cards show. end_date 2026-11-08 keeps reviews from any
    time that day there, so it becomes "before midnight starting 2026-11-09".
    A review with no date never matches a date filter. A range that is the wrong
    way round, or an unknown timezone, is a 422, never an empty list that looks
    like "no reviews"."""
    if min_rating is not None and max_rating is not None and min_rating > max_rating:
        raise _invalid("max_rating", "Maximum rating can't be lower than minimum.")
    if start_date is not None and end_date is not None and start_date > end_date:
        raise _invalid("end_date", "End date can't be before start date.")
    zone = _zone(timezone)
    return ReviewFilter(
        min_rating=min_rating,
        max_rating=max_rating,
        since=_start_of(start_date, zone) if start_date else None,
        until=_start_of(end_date + timedelta(days=1), zone) if end_date else None,
    )


def _zone(name: str | None) -> tzinfo:
    if not name:
        return UTC
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise _invalid("timezone", "Unknown timezone.") from None


def _start_of(day: date, zone: tzinfo) -> datetime:
    """Midnight at the start of `day` in `zone` (daylight saving included)."""
    return datetime.combine(day, time.min, tzinfo=zone)


Filter = Annotated[ReviewFilter, Depends(review_filter)]


@router.get("", response_model=TargetList)
def list_targets(owner_id: OwnerId, repo: Repo) -> dict:
    """S1-017: only the signed-in user's targets. The owner filter runs in SQL
    (TargetRepository.list_for_owner), not in the browser."""
    return {"items": repo.list_for_owner(owner_id)}


@router.get(
    "/{target_id}", response_model=TargetResponse, responses=error_responses(404)
)
def get_target(target_id: UUID, owner_id: OwnerId, repo: Repo) -> dict:
    """S1-018: one target for its workspace. Another user's target is a 404,
    indistinguishable from one that does not exist."""
    return repo.get_owned(target_id, owner_id)


@router.get(
    "/{target_id}/reviews", response_model=ReviewPage, responses=error_responses(404)
)
def list_target_reviews(
    target_id: UUID,
    owner_id: OwnerId,
    reviews: ReviewRepo,
    matching: Filter,
    limit: Annotated[int, Query(ge=1, le=MAX_REVIEW_PAGE_SIZE)] = REVIEW_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0, le=MAX_REVIEW_OFFSET)] = 0,
    around: UUID | None = None,
    ids: Annotated[list[UUID] | None, Query(max_length=MAX_REVIEW_IDS)] = None,
) -> dict:
    """S1-022: one page of a target's saved reviews, through its owner only.
    Another user's target is a 404, indistinguishable from one that does not exist.

    S3-016: min_rating, max_rating, start_date and end_date (see review_filter)
    keep only the matching reviews. total then counts the matches, so pages and
    "12 of 739" follow the filter. No filter returns every review, as before.

    S3-014: ids (repeated, ?ids=a&ids=b, at most MAX_REVIEW_IDS) keeps only those
    reviews, e.g. an answer's matching_review_ids. An id that is not one of this
    target's reviews matches nothing, so another target's or user's review never
    comes back; total counts only the ones found.

    around: the id of one review. The page that holds it is returned (offset is
    ignored), so a link to a review can open on the right page. A review that is
    not in this target, or does not match the filter, is a 404 too.

    Known limits, accepted for now:
    - items and total are two queries. A run that commits between them makes
      total count reviews the page did not see.
    - A run that finishes while someone pages shifts the rows, so the next page
      can repeat a few reviews. The UI goes back to page 1 when a run finishes.
    - Future: one repository method that checks the owner once and returns
      (rows, total) would save a round trip and could read both in one snapshot.
    """
    if around is not None:
        offset = reviews.page_offset_of(
            target_id,
            owner_id,
            around,
            limit=limit,
            review_filter=matching,
            review_ids=ids,
        )
    return {
        "items": reviews.list_for_target(
            target_id,
            owner_id,
            limit=limit,
            offset=offset,
            review_filter=matching,
            review_ids=ids,
        ),
        "total": reviews.count_for_target(
            target_id, owner_id, matching, review_ids=ids
        ),
        "limit": limit,
        "offset": offset,
    }


@router.get(
    "/{target_id}/summary", response_model=ReviewSummary, responses=error_responses(404)
)
def get_target_summary(target_id: UUID, owner_id: OwnerId, reviews: ReviewRepo) -> dict:
    """S2-008: review count, average rating and rating counts for one of the
    user's targets, calculated from its saved reviews (the same dataset Q&A uses).
    Another user's target is a 404, indistinguishable from one that does not exist.
    """
    return reviews.summary_for_target(target_id, owner_id)


def _download(
    content: str, media_type: str, target_name: str, kind: ExportKind
) -> Response:
    """A file the browser saves. Private data, so it is never cached."""
    filename = export_filename(target_name, kind)
    return Response(
        content=content.encode("utf-8"),
        media_type=f"{media_type}; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


# The two export endpoints return files, not JSON, so they stay out of the OpenAPI spec
# and its generated client; the frontend downloads them with downloadExport
# (frontend/src/lib/exports.ts). kind in the path is the same word as in the file name.
@router.get("/{target_id}/export/reviews", include_in_schema=False)
def export_reviews_csv(
    target_id: UUID, owner_id: OwnerId, repo: Repo, reviews: ReviewRepo
) -> Response:
    """S3-017: the target's saved reviews as CSV. Another user's target is a 404."""
    target = repo.get_owned(target_id, owner_id)
    rows = reviews.list_for_target(target_id, owner_id)
    return _download(reviews_csv(rows), "text/csv", target["name"], "reviews")


@router.get("/{target_id}/export/analysis", include_in_schema=False)
def export_analysis_markdown(
    target_id: UUID,
    owner_id: OwnerId,
    repo: Repo,
    reviews: ReviewRepo,
    runs: Runs,
    questions: QuestionRepo,
) -> Response:
    """S3-018: the saved analysis as Markdown, with its Q&A history when it has one.
    Another user's target is a 404."""
    target = repo.get_owned(target_id, owner_id)
    summary = reviews.summary_for_target(target_id, owner_id)
    run = runs.latest_for_target(target_id, owner_id)
    skipped = []
    if run is not None and run["reviews_rejected"] > 0:
        skipped = runs.skipped_reasons(target_id, owner_id, run["id"])
    history = questions.list_for_target(target_id, owner_id)
    text = analysis_markdown(
        target, summary, run, skipped, datetime.now(UTC), questions=history
    )
    return _download(text, "text/markdown", target["name"], "analysis")


@router.delete("/{target_id}", status_code=204, responses=error_responses(404))
def delete_target(target_id: UUID, owner_id: OwnerId, repo: Repo) -> None:
    """S1-012: delete one of your own targets. Another user's target is a 404."""
    repo.delete_owned(target_id, owner_id)


@router.patch(
    "/{target_id}", response_model=TargetResponse, responses=error_responses(404)
)
def rename_target(
    target_id: UUID, payload: TargetRename, owner_id: OwnerId, repo: Repo
) -> dict:
    """S3-002: rename one of your own targets. Only the name changes; the source
    URL, reviews and Q&A stay (S3-BR-002). A bad name is a 422; another user's
    target is a 404, the same as a missing one (S3-BR-004)."""
    return repo.rename_owned(target_id, owner_id, payload.name)


@router.post(
    "/{target_id}/copy",
    status_code=201,
    response_model=TargetResponse,
    responses=error_responses(404),
)
def copy_target(
    target_id: UUID, payload: TargetCopy, owner_id: OwnerId, copies: CopyRepo
) -> dict:
    """S3-003 Save As: copy one of your own targets into a new, separate one with
    its current reviews and no Q&A history (S3-BR-005, S3-BR-006). A bad name is
    a 422; another user's target is a 404, the same as a missing one. Either way
    nothing is created."""
    return copies.copy_owned(target_id, owner_id, payload.name)


@router.post("", status_code=201, response_model=TargetResponse)
def create_target(payload: TargetCreate, owner_id: OwnerId, repo: Repo) -> dict:
    """S1-015: create a target owned by the signed-in user."""
    return repo.create(owner_id, payload.name, SUPPORTED_PLATFORM, payload.source_url)
