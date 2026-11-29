# Contracts

Example API responses that the backend and the frontend both test against, so the two
agree on a shape before the endpoint exists. Test data only: nothing here ships with
either app.

| File | Shape | Used by |
|---|---|---|
| `review_story_restaurant.json` | A completed `ReviewStoryResponse` | Story storage, API, Story tab, exports |
| `review_story_jobs.json` | A `ReviewStoryJob` in each unfinished state: queued, running, failed | Story API, Story tab |

The shapes are defined in `backend/app/schemas/` and checked against these files by the
backend's tests (e.g. `tests/unit/test_story_contract.py`). Change both together.
