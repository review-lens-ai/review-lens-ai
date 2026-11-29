# Review Story contract

The Review Story turns a target's saved reviews into a short slide story: what to keep
doing, then each phase of a customer's visit, ranked by its biggest gap, with counts,
average stars and real quotes. This page is the contract every story issue builds against.

- Schema: [`backend/app/schemas/stories.py`](../../backend/app/schemas/stories.py)
- Fixtures: [`contracts/`](../../contracts/README.md)
  - `review_story_restaurant.json`: a completed story (quotes from the Joe's Pizza eval reviews)
  - `review_story_jobs.json`: a job in each unfinished state (queued, running, failed)
- Tests: [`backend/tests/unit/test_story_contract.py`](../../backend/tests/unit/test_story_contract.py)

## A story is a background job

Making a story takes three model calls, too long for one request. So it works like an
ingestion run ([019-ingestion-pipeline.md](019-ingestion-pipeline.md)): the API queues a
job and returns at once, a worker runs the steps, and the Story tab polls until the job
finishes.

```
 Story tab                  API                             review_stories            Worker
 ─────────                  ───                             ──────────────            ──────
 [Generate story] ──POST …/stories──┐
                                    │ owner check → 404
                                    │ < threshold reviews → 409 NOT_ENOUGH_REVIEWS
                                    │ insert QUEUED ───────► status QUEUED
                                    │ (one active job per target → 409 STORY_IN_PROGRESS)
 "Generating…" ◄── 202 {job} ───────┘
      │ polls GET …/stories/latest while job is QUEUED/RUNNING        ┌─ pick up oldest QUEUED
      │                                                    RUNNING ◄──┤  mark running
      │                                                               │ 1. sample reviews (SQL)
      │                                     stage_results.phases ◄────┤ 2. model: name phases
      │                                                               │ 3. count phases (SQL)
      │                                 stage_results.pain_points ◄───┤ 4. model: group findings
      │                                                               │ 5. count findings, check citations (SQL)
      │                                                               │ 6. model: write narration
      │                              content, status COMPLETED ◄──────┤ 7. assemble, validate, save
 slides ◄── {story, job: null} ─────────────────────────────────────── │ any error → FAILED + error_code
 "Failed, try again" ◄── {story: previous, job: FAILED} ──────────────└─ no progress > 10 min → TIMEOUT
```

## Decisions

- **A job record, with the story inside it.** `review_stories` has one row per
  generation, with a `status` (`QUEUED`, `RUNNING`, `COMPLETED`, `FAILED`),
  `queued_at` / `started_at` / `finished_at`, and an `error_code`. `content` is null
  until the job completes. The API reports a job as `ReviewStoryJob` and a finished
  story as `ReviewStoryResponse` (a `COMPLETED` job with content and quotes), so a
  half-made story can never pass for a finished one.
- **One active job per target.** A unique index on `target_id` for `QUEUED`/`RUNNING`
  rows, as for ingestion runs, so a double click cannot start two. The second request
  gets `409 STORY_IN_PROGRESS`.
- **Partial results are kept for a retry.** Each model step writes its output to
  `stage_results` (jsonb, never returned by the API) as soon as it finishes. A retry
  requeues the same job and skips the steps already in `stage_results`. The SQL counts
  are cheap and always recalculated. `content` is written once, at the end, only after
  it passes validation; a failure never touches the previous completed story.
- **"Latest" means two things, and returns both.** `GET …/stories/latest` returns
  `LatestReviewStory`: `story`, the latest completed story, and `job`, the newest job
  when it has not completed. The tab keeps showing the previous story while a new one
  is generating or after it failed.
- **Numbers come from SQL, words from the model.** The model never counts. The slides,
  the slide outline and the Markdown report print the numbers in `content` and never
  recalculate them, so they always agree.
- **Content cites reviews by id only.** Quote text is never saved. On every read the API
  fills `quotes` from the reviews table, filtered by the target, so a quote is always
  real review text. A cited review that is gone is missing from `quotes`; the UI and
  exports skip that id.
- **Every text field and list has a maximum** (`stories.py` constants), so an oversized
  reply cannot be saved even if the prompt checks miss it.
- **Phases are stored in display order**: most low-rated mentions first, journey
  `position` breaking ties. `position` keeps the journey order for anything that needs it.
- **`keep_doing`** is the praise, most mentioned first: the first slide after the headline.
- **`schema_version`** is saved with the content, so a later shape change can still read
  old stories.
- **One shape for every place type.** A restaurant and a Walmart differ only in the
  phases the model names, so neither needs a schema change.
- **Fixtures live in `contracts/`**, outside both apps, so they never ship with
  production code and neither side reaches into the other's folder.

## Endpoints (issue 2)

In [`backend/app/api/stories.py`](../../backend/app/api/stories.py). The Story tab uses
the Orval-generated hooks.

| Method and path | Returns |
|---|---|
| `POST /api/v1/targets/{id}/stories` | `202 ReviewStoryJob` (`QUEUED`); `409 NOT_ENOUGH_REVIEWS` (no job, no model call); `409 STORY_IN_PROGRESS` |
| `GET /api/v1/targets/{id}/stories/latest` | `LatestReviewStory`; both fields null when there are no jobs |
| `GET /api/v1/targets/{id}/stories` | `ReviewStoryList`: every job, newest first |
| `GET /api/v1/targets/{id}/stories/{story_id}` | `ReviewStoryResponse`; `404` unless it is a completed story of yours |
| `POST /api/v1/targets/{id}/stories/{story_id}/retry` | `202 ReviewStoryJob`, requeued; `409` unless it `FAILED` |
| `DELETE /api/v1/targets/{id}/stories/{story_id}` | `204`; `409 STORY_IN_PROGRESS` while it is active |

Distinct error codes let the Story tab show "not enough reviews yet" or "already
generating" instead of a generic conflict. Another user's target or story is a `404`.

- **The minimum** is `STORY_MIN_REVIEWS` saved reviews (default 30). Below it the
  `409 NOT_ENOUGH_REVIEWS` message gives both numbers, e.g. "This analysis has 12
  reviews; a story needs at least 30." (`details` only holds field issues.)
- **Stuck jobs.** Storage's `create_job` first fails active jobs that made no progress
  for 10 minutes (`TIMEOUT`), as `create_run` does for ingestion, so a worker killed
  by a deploy cannot block a target with `STORY_IN_PROGRESS` for good.
- **Storage** is the `StoryStore` protocol in `stories.py`, which issue 1's repository
  implements; `get_story_store` returns it once issue 1 is merged.

## Story tab states (issue 6)

| `latest` | The tab shows |
|---|---|
| `story` null, `job` null | Empty, with Generate (or "not enough reviews yet" after a 409) |
| `job` `QUEUED` or `RUNNING` | "Generating…", over the previous `story` if there is one |
| `job` `FAILED` | "Failed, try again" (Retry), over the previous `story` if there is one |
| `story` set, `job` null | The slides |

## Using the fixtures

- Backend tests: `json.loads(...)` and `ReviewStoryResponse` / `ReviewStoryJob.model_validate`.
- Frontend tests and MSW handlers: import them directly; TypeScript infers their type.

  ```ts
  import story from "../../../contracts/review_story_restaurant.json";
  ```

  Once issue 2 adds the routes, Orval generates the types; code should use those.
