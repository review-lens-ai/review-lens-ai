from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.schemas.errors import ErrorResponse


class AppError(Exception):
    status_code = 500
    code = "INTERNAL_ERROR"
    message = "Something went wrong. Please try again."

    def __init__(self, message: str | None = None):
        super().__init__(message or self.message)
        self.message = message or self.message


class AuthenticationError(AppError):
    status_code = 401
    code = "AUTHENTICATION_REQUIRED"
    message = "Please sign in to continue."


class NotFoundError(AppError):
    """Also used when a resource exists but belongs to another user, so a
    caller cannot tell the two cases apart (S1-BR-008)."""

    status_code = 404
    code = "NOT_FOUND"
    message = "We couldn't find what you were looking for."


class ConflictError(AppError):
    """The request clashes with the current state, e.g. starting an ingestion
    while one is already running for the same target."""

    status_code = 409
    code = "CONFLICT"
    message = "That can't be done right now. Please try again in a moment."


class NotEnoughReviewsError(ConflictError):
    """Review Story: the target has fewer saved reviews than STORY_MIN_REVIEWS, so
    no story job is queued."""

    code = "NOT_ENOUGH_REVIEWS"
    message = "This analysis needs more reviews before it can make a story."


class StoryInProgressError(ConflictError):
    """Review Story: the target already has a story job queued or running (one
    active job per target)."""

    code = "STORY_IN_PROGRESS"
    message = "A story is already being made for this analysis."


class StoryLimitReachedError(ConflictError):
    """Review Story: the target already has a story this month (one per analysis per
    calendar month, UTC). A failed story does not count."""

    code = "STORY_LIMIT_REACHED"
    message = "This analysis already has a story this month."


def error_body(code: str, message: str, details: list[dict] | None = None) -> dict:
    error = {"code": code, "message": message, "details": details or None}
    return ErrorResponse(error=error).model_dump(exclude_none=True)


def error_responses(*status_codes: int) -> dict:
    """OpenAPI `responses=` for the errors a route can return."""
    return {code: {"model": ErrorResponse} for code in status_codes}


def _field_issue(err: dict) -> dict:
    """One validation problem as {field, message}, phrased for end users."""
    # loc looks like ("body", "source_url"); the last item is the field name.
    field = str(err["loc"][-1]) if err["loc"] else "body"
    if err["type"] == "missing":
        message = "This field is required."
    elif err["type"] == "json_invalid":
        field, message = "body", "The request could not be read."
    elif err["type"].startswith("string_"):
        message = "Enter text for this field."
    else:
        # Our own validators raise ValueError("<friendly text>"); pydantic prefixes it.
        message = err["msg"].removeprefix("Value error, ")
    return {"field": field, "message": message}


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(RequestValidationError)
    async def _validation_error(
        _: Request, exc: RequestValidationError
    ) -> JSONResponse:
        # Built from our own messages only: never echo submitted values back.
        return JSONResponse(
            status_code=422,
            content=error_body(
                "VALIDATION_ERROR",
                "Please fix the highlighted fields and try again.",
                [_field_issue(err) for err in exc.errors()],
            ),
        )

    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
        return JSONResponse(
            status_code=exc.status_code,
            content=error_body(exc.code, exc.message),
            headers=headers,
        )

    @app.exception_handler(Exception)
    async def _unexpected_error(_: Request, exc: Exception) -> JSONResponse:
        # Starlette still logs the exception; the client gets only the generic body.
        return JSONResponse(
            status_code=500, content=error_body(AppError.code, AppError.message)
        )
