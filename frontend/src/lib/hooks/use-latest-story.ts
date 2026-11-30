// A target's latest Review Story and its newest unfinished job, kept fresh while a story is
// being made, plus starting a story and retrying a failed one. Built on the generated hooks,
// the same way useLatestRun is for ingestion.
import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import {
  getGetLatestStoryQueryKey,
  type LatestReviewStory,
  type ReviewStoryJob,
  useCreateStory,
  useGetLatestStory,
  useRetryStory,
} from "@/lib/generated/api";

// While a story is being made, check this often...
const POLL_EVERY_MS = 4_000;
// ...but stop after this long: the job is stuck. (A story takes a few minutes; the backend
// fails a stuck job as TIMEOUT.)
const POLL_LIMIT_MS = 12 * 60_000;

export function isMaking(job: ReviewStoryJob | null | undefined): boolean {
  return job?.status === "QUEUED" || job?.status === "RUNNING";
}

// How long until this job counts as stuck: 0 once it is.
function timeLeft(job: ReviewStoryJob): number {
  return Math.max(0, POLL_LIMIT_MS - (Date.now() - Date.parse(job.started_at ?? job.queued_at)));
}

function pollInterval(latest: LatestReviewStory | undefined): number | false {
  const job = latest?.job;
  if (!job || !isMaking(job)) return false;
  return timeLeft(job) > 0 ? POLL_EVERY_MS : false;
}

export function useLatestStory(targetId: string) {
  const queryClient = useQueryClient();
  const latestKey = getGetLatestStoryQueryKey(targetId);

  const latest = useGetLatestStory(targetId, {
    query: { refetchInterval: (query) => pollInterval(query.state.data) },
  });

  // Show the queued job at once, over the previous story; polling takes over from there.
  const showJob = (job: ReviewStoryJob) =>
    queryClient.setQueryData<LatestReviewStory>(latestKey, (previous) => ({
      story: previous?.story ?? null,
      job,
    }));
  // 409 STORY_IN_PROGRESS: a story is already being made. Load it, so the tab shows it.
  const reloadIfInProgress = (error: unknown) => {
    if (error instanceof ApiError && error.code === "STORY_IN_PROGRESS") {
      void queryClient.invalidateQueries({ queryKey: latestKey });
    }
  };

  const create = useCreateStory({
    mutation: { onSuccess: showJob, onError: reloadIfInProgress },
  });
  const retry = useRetryStory({
    mutation: { onSuccess: showJob, onError: reloadIfInProgress },
  });

  // Stuck: still queued or running after POLL_LIMIT_MS, so polling has stopped. By then
  // the backend has timed it out for a new story, so the tab offers Generate again.
  const job = latest.data?.job ?? null;
  const [stuckJobId, setStuckJobId] = useState<string | null>(null);
  useEffect(() => {
    if (!job || !isMaking(job)) return;
    const timer = setTimeout(() => setStuckJobId(job.id), timeLeft(job));
    return () => clearTimeout(timer);
  }, [job]);

  const { mutate: createMutate, reset: resetCreate } = create;
  const { mutate: retryMutate, reset: resetRetry } = retry;
  const generate = useCallback(() => {
    resetRetry();
    createMutate({ targetId });
  }, [createMutate, resetRetry, targetId]);
  const retryStory = useCallback(
    (storyId: string) => {
      resetCreate();
      retryMutate({ targetId, storyId });
    },
    [retryMutate, resetCreate, targetId],
  );

  return {
    // The latest finished story, or null when there has never been one.
    story: latest.data?.story ?? null,
    // The newest job when it has not finished (queued, running or failed), else null.
    job,
    stuck: job !== null && isMaking(job) && stuckJobId === job.id,
    loaded: !latest.isPending,
    loadFailed: latest.isError,
    generate,
    retry: retryStory,
    starting: create.isPending || retry.isPending,
    // Why the last Generate or Retry was refused (e.g. not enough reviews), or null.
    startError: create.error ?? retry.error ?? null,
  };
}
