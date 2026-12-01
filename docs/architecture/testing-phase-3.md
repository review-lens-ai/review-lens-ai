# Testing: Phase 3

## Q&A history persistence

- User B can't read or clear user A's history. [test_question_history.py:215](../../backend/tests/db/test_question_history.py#L215), [:231](../../backend/tests/db/test_question_history.py#L231)
- If the model fails, nothing is saved. [test_question_history.py:191](../../backend/tests/db/test_question_history.py#L191)
- The page shows the saved questions in order, marked as restored. [qa-history.integration.test.tsx:184](../../frontend/src/app/targets/[id]/qa-history.integration.test.tsx#L184)

## Analysis lifecycle

- Coming back reopens your analysis with its reviews and summary. [test_reopen_and_delete_target.py:35](../../backend/tests/db/test_reopen_and_delete_target.py#L35)
- A deleted analysis is gone from the list and from every page. [test_reopen_and_delete_target.py:73](../../backend/tests/db/test_reopen_and_delete_target.py#L73)
- Deleting your analysis doesn't touch anyone else's. [test_reopen_and_delete_target.py:93](../../backend/tests/db/test_reopen_and_delete_target.py#L93)

## Re-ingestion duplicate prevention

- The database won't store the same review twice for one analysis. [test_schema.py:147](../../backend/tests/db/test_schema.py#L147)
- A review that shows up in several refresh batches is saved once. [test_review_repository.py:262](../../backend/tests/db/test_review_repository.py#L262)
- An edited review is counted as updated, not as a duplicate. [test_refresh.py:98](../../backend/tests/unit/worker/test_refresh.py#L98)

## Failed-refresh preservation

- A failed refresh keeps the saved reviews and where collection left off. [test_refresh.py:205](../../backend/tests/db/ingestion_worker/test_refresh.py#L205)
- A refresh that fails while saving changes no reviews. [test_refresh.py:274](../../backend/tests/db/ingestion_worker/test_refresh.py#L274)
- A failed refresh leaves the cursor where it was. [test_refresh.py:81](../../backend/tests/unit/worker/test_refresh.py#L81)

## Supporting evidence association and ownership

- Every piece of evidence is a saved review of the analysis being asked about. [test_supporting_evidence.py:110](../../backend/tests/db/test_supporting_evidence.py#L110)
- A review from another analysis can never be evidence. [test_supporting_evidence.py:178](../../backend/tests/db/test_supporting_evidence.py#L178)
- The review text shown is the stored text, never the model's wording. [test_supporting_evidence.py:153](../../backend/tests/db/test_supporting_evidence.py#L153)

## Export behavior

- The CSV holds the analysis's saved reviews, with a meaningful file name. [test_target_exports.py:85](../../backend/tests/db/test_target_exports.py#L85)
- The CSV never holds another user's reviews. [test_target_exports.py:101](../../backend/tests/db/test_target_exports.py#L101)
- Exporting someone else's analysis gives the same 404 as a missing one. [test_target_exports.py:122](../../backend/tests/db/test_target_exports.py#L122)

## Student-designed feature: Review Story

Review Story turns an analysis's saved reviews into a short slide deck (see [review-story.md](review-story.md)). The tests below cover the non-happy paths.

Who can make a story, and when:

- Too few reviews gets a 409 and nothing is queued. [test_stories.py:164](../../backend/tests/api/test_stories.py#L164)
- A second story while one is being made gets a 409. [test_stories.py:187](../../backend/tests/api/test_stories.py#L187)
- Another user's analysis gets a 404 and nothing is queued. A 404 rather than a 403 means someone else's analysis looks the same as one that doesn't exist, and nothing being queued means user B can't use up user A's monthly story or spend model calls on it. [test_stories.py:197](../../backend/tests/api/test_stories.py#L197)
- A second story in the same month is refused. [test_review_story_repository.py:140](../../backend/tests/db/test_review_story_repository.py#L140)
- A failed story doesn't use up the month. [test_review_story_repository.py:148](../../backend/tests/db/test_review_story_repository.py#L148)

When making a story goes wrong:

- A stuck story is timed out so a new one can start. [test_review_story_repository.py:223](../../backend/tests/db/test_review_story_repository.py#L223)
- A failed model call keeps the finished steps but saves no story. [test_story_worker.py:199](../../backend/tests/db/test_story_worker.py#L199)
- A story that runs out of time fails with TIMEOUT and keeps its steps. [test_story_worker.py:220](../../backend/tests/db/test_story_worker.py#L220)
- A retry only reruns the steps that didn't finish. [test_story_worker.py:251](../../backend/tests/db/test_story_worker.py#L251)

What the user sees:

- The Story tab says why a story failed and retries the same one. [story-panel.integration.test.tsx:116](../../frontend/src/app/targets/[id]/story-panel.integration.test.tsx#L116)
- The Story tab offers Generate again once a story has been stuck too long. [story-panel.integration.test.tsx:105](../../frontend/src/app/targets/[id]/story-panel.integration.test.tsx#L105)
