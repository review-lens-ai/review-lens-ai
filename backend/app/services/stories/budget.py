"""A time budget for making one Review Story.

    model = TimeBudgetModel(make_model(), STORY_TIME_BUDGET)
    ...                                  # StoryTimeBudgetError once the time is used up

A story is several model calls, one after another. STORY_TIMEOUT_SECONDS limits one
call, but nothing limited all of them, so a slow model could keep the single worker
busy (and every queued ingestion run and story waiting) for as long as it liked.

The budget is checked before each model call. A story that is over budget stops
there and fails with TIMEOUT. Its finished steps stay saved, so "Try again" only
asks the questions that did not finish.

A call that starts just before the budget ends can still run for its own limit
(STORY_TIMEOUT_SECONDS, tried again once after a failure). The budget leaves room for
that, so a story is finished or failed within STALE_JOB_AFTER, the time after which
the worker would give up on a story that made no progress (review_stories.py).
"""

import time
from collections.abc import Callable, Sequence

from langchain_core.messages import AIMessage, BaseMessage

from app.llm import BoundChatModel, ChatModel
from app.repositories.review_stories import STALE_JOB_AFTER

# The longest one call can run: its timeout, on the first try and on the one retry.
WORST_CALL_SECONDS = 2 * 60
# The time a story has to start new calls: the whole allowance minus one worst call.
STORY_TIME_BUDGET = STALE_JOB_AFTER.total_seconds() - WORST_CALL_SECONDS


class StoryTimeBudgetError(Exception):
    """The story used up its time budget before it was finished."""


class _BoundWithBudget:
    def __init__(self, bound: BoundChatModel, check: Callable[[], None]) -> None:
        self._bound = bound
        self._check = check

    def invoke(self, messages: Sequence[BaseMessage]) -> AIMessage:
        self._check()
        return self._bound.invoke(messages)


class TimeBudgetModel:
    """A ChatModel that refuses to start a call once `seconds` have passed since it
    was made. `clock` is for tests."""

    def __init__(
        self,
        model: ChatModel,
        seconds: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._model = model
        self._clock = clock
        self._deadline = clock() + seconds

    def _check(self) -> None:
        if self._clock() >= self._deadline:
            raise StoryTimeBudgetError("the story used up its time budget")

    def bind_tools(
        self, tools: Sequence[dict], *, tool_choice: str | None = None
    ) -> _BoundWithBudget:
        return _BoundWithBudget(
            self._model.bind_tools(tools, tool_choice=tool_choice), self._check
        )
