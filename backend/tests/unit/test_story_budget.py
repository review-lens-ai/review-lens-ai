"""The time budget for one Review Story (app/services/stories/budget.py)."""

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from app.repositories.review_stories import STALE_JOB_AFTER
from app.services.stories.budget import (
    STORY_TIME_BUDGET,
    WORST_CALL_SECONDS,
    StoryTimeBudgetError,
    TimeBudgetModel,
)
from tests.unit.qa.conftest import FakeChatModel

ASK = [HumanMessage(content="hi")]
TOOLS = [{"name": "t", "description": "", "parameters": {}}]


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _ask(model: TimeBudgetModel) -> AIMessage:
    return model.bind_tools(TOOLS, tool_choice="t").invoke(ASK)


def test_calls_inside_the_budget_reach_the_model():
    clock, inner = (
        Clock(),
        FakeChatModel(AIMessage(content="a"), AIMessage(content="b")),
    )
    model = TimeBudgetModel(inner, 100, clock)

    assert _ask(model).content == "a"
    clock.now = 99.9
    assert _ask(model).content == "b"
    assert inner.calls[0]["tool_choice"] == "t"


def test_a_call_after_the_budget_is_refused_and_never_reaches_the_model():
    clock, inner = Clock(), FakeChatModel(AIMessage(content="a"))
    model = TimeBudgetModel(inner, 100, clock)
    clock.now = 100

    with pytest.raises(StoryTimeBudgetError):
        _ask(model)

    assert inner.calls == []


def test_the_clock_starts_when_the_model_is_made_not_when_the_module_loads():
    clock = Clock()
    clock.now = 5000
    model = TimeBudgetModel(FakeChatModel(AIMessage(content="a")), 100, clock)

    assert _ask(model).content == "a"


def test_a_story_is_finished_or_failed_before_the_worker_would_give_up_on_it():
    """The last call can start just inside the budget and run for its own limit
    (60 seconds, tried twice). That must still end before STALE_JOB_AFTER."""
    assert STORY_TIME_BUDGET + WORST_CALL_SECONDS <= STALE_JOB_AFTER.total_seconds()
    assert STORY_TIME_BUDGET > 0
