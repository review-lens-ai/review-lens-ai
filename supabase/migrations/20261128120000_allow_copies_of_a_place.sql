-- S3-003: Save As makes a separate analysis of the same place (S3-BR-005), so a
-- copy must be allowed to share its original's place id.

-- true for an analysis made with Save As; false for one added from a link.
alter table public.analysis_targets
    add column is_copy boolean not null default false;

comment on column public.analysis_targets.is_copy is
    'True when the target was made with Save As from another target (S3-003).';

-- A user still cannot add the same place twice from a link, but a Save As copy
-- shares the place id with its original. Without that, the copy could not be
-- created with the place id, or could not be refreshed without it.
drop index public.analysis_targets_owner_place_key;
create unique index analysis_targets_owner_place_key
    on public.analysis_targets (owner_id, platform, source_place_id)
    where source_place_id is not null and not is_copy;
