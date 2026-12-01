-- Review Story: one row per story generation job. The API queues a row (QUEUED), the
-- worker makes the story (RUNNING), and the row ends COMPLETED with its content or
-- FAILED with an error code. docs/architecture/review-story.md has the flow.
--
-- Ownership is through the target, like questions and reviews: there is no owner_id
-- column. ReviewStoryRepository checks the owner before reading or writing a row.
-- RLS rationale: see the first migration.
--
-- content is the StoryContent JSON (backend/app/schemas/stories.py). It cites
-- reviews by id only; quote text is read from public.reviews on every read.

create table public.review_stories (
    id          uuid        primary key default gen_random_uuid(),
    -- Deleting an analysis deletes its stories. A Save As copy starts with none.
    target_id   uuid        not null references public.analysis_targets (id) on delete cascade,
    status      text        not null default 'QUEUED'
                check (status in ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
    queued_at   timestamptz not null default now(),
    started_at  timestamptz,
    finished_at timestamptz,
    error_code  text
                check (error_code in ('MODEL_UNAVAILABLE', 'INVALID_MODEL_REPLY', 'TIMEOUT', 'UNEXPECTED')),
    content     jsonb       check (jsonb_typeof(content) = 'object'),
    -- Each model step's output, by step name, saved as soon as the step finishes. A
    -- retry keeps it, so the worker skips the steps that already worked. Cleared
    -- when the job completes. Never returned by the API.
    stage_results jsonb     not null default '{}'::jsonb
                check (jsonb_typeof(stage_results) = 'object'),
    -- The calendar month (UTC) the job was queued in. A retry queues the job again,
    -- so it counts for the month it is retried in.
    month       date        generated always as
                (date_trunc('month', queued_at at time zone 'UTC')::date) stored,

    -- The same rules as ReviewStoryJob and ReviewStoryResponse, so a worker bug
    -- cannot save a row the API would refuse to return.
    constraint review_stories_content_when_completed
        check ((content is not null) = (status = 'COMPLETED')),
    constraint review_stories_error_when_failed
        check ((error_code is not null) = (status = 'FAILED')),
    constraint review_stories_finished_when_done
        check ((finished_at is not null) = (status in ('COMPLETED', 'FAILED'))),
    constraint review_stories_started_unless_queued
        check ((started_at is null) = (status = 'QUEUED') or status = 'FAILED'),
    -- Partial results only exist while a job is unfinished.
    constraint review_stories_no_stage_results_when_completed
        check (status <> 'COMPLETED' or stage_results = '{}'::jsonb)
);

-- One active job per target: a double click cannot start two. The repository turns
-- a clash into 409 STORY_IN_PROGRESS.
create unique index review_stories_one_active_per_target_idx
    on public.review_stories (target_id)
    where status in ('QUEUED', 'RUNNING');

-- One story per analysis per month, so the free model's daily request limit is not
-- spent on repeats. A failed job does not count, so the user can try again. The
-- repository turns a clash into 409 STORY_LIMIT_REACHED.
create unique index review_stories_one_per_month_idx
    on public.review_stories (target_id, month)
    where status <> 'FAILED';

-- Latest and list read a target's jobs newest first.
create index review_stories_target_queued_idx
    on public.review_stories (target_id, queued_at desc);

alter table public.review_stories enable row level security;
revoke all on table public.review_stories from anon, authenticated;
