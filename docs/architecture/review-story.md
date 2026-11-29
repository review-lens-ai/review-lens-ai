# Review Story contract

The Review Story turns a target's saved reviews into a short slide story: what to keep
doing, then each phase of a customer's visit, ranked by its biggest gap, with counts,
average stars and real quotes. This page is the contract every story issue builds against.

- Schema: [`backend/app/schemas/stories.py`](../../backend/app/schemas/stories.py)
- Fixture: [`backend/app/fixtures/review_story_restaurant.json`](../../backend/app/fixtures/review_story_restaurant.json)
  (a `ReviewStoryResponse`, using the Joe's Pizza eval reviews as quotes)
- Tests: [`backend/tests/unit/test_story_contract.py`](../../backend/tests/unit/test_story_contract.py)

## Flow

1. The user clicks Generate story (or a monthly job does).
2. The API checks the owner. Fewer reviews than the threshold: `409`, nothing saved, no
   model call.
3. SQL takes a labelled sample of reviews from every star level (`stories/sampling.py`).
4. Model call 1 names 3 to 6 phases for this place, with keywords for each.
5. SQL counts each phase (`stories/counts.py`).
6. Model call 2 groups complaints and praise into labelled findings, citing reviews.
7. SQL counts each finding and checks every cited review belongs to this target.
8. Model call 3 writes the headline, summary and narration from the final numbers.
9. The content is saved as one `jsonb` document in one transaction.

A bad reply or a failure at any step saves nothing and keeps the previous story.

## Decisions

- **Numbers come from SQL, words from the model.** The model never counts. The slides,
  the slide outline and the Markdown report print the numbers in `content` and never
  recalculate them, so they always agree.
- **Content cites reviews by id only.** Quote text is never saved. On every read the API
  fills `quotes` from the reviews table, filtered by the target, so a quote is always
  real review text. A cited review that is gone is missing from `quotes`; the UI and
  exports skip that id.
- **Phases are stored in display order**: most low-rated mentions first, journey
  `position` breaking ties. `position` keeps the journey order for anything that needs it.
- **`keep_doing`** is the praise, most mentioned first. It is the first slide after the
  headline.
- **`schema_version`** is saved with the content, so a later shape change can still read
  old stories.
- **One shape for every place type.** A restaurant and a Walmart differ only in the
  phases the model names, so neither needs a schema change.

## Proposed endpoints (issue 2)

| Method and path | Returns |
|---|---|
| `POST /api/v1/targets/{id}/stories` | `201 ReviewStoryResponse`; `409 NOT_ENOUGH_REVIEWS` |
| `GET /api/v1/targets/{id}/stories/latest` | `ReviewStoryResponse`; `404` when none |
| `GET /api/v1/targets/{id}/stories` | `ReviewStoryList`, newest first |
| `DELETE /api/v1/targets/{id}/stories/{story_id}` | `204` |

A distinct error code for the threshold lets the Story tab show "not enough reviews yet"
instead of a generic conflict. Another user's target or story is a `404`.

## Using the fixture

- Backend tests: load it with `json.loads(...)` and `ReviewStoryResponse.model_validate`.
- Frontend tests and MSW handlers: import it directly; TypeScript infers its type.

  ```ts
  import story from "../../../backend/app/fixtures/review_story_restaurant.json";
  ```

  Once issue 2 adds the routes, Orval generates `ReviewStoryResponse` and code should use
  that type instead of the inferred one.
