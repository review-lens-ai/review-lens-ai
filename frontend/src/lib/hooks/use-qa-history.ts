// S3-007: a target's saved questions and answers. S3-008: clearing them.
//
// The requests are the generated useListQuestions and useClearQuestions; a 401 is
// handled for every request by the QueryProvider.
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, errorMessage, isUnauthorized } from "@/lib/api";
import {
  getListQuestionsQueryKey,
  type QuestionList,
  useClearQuestions,
  useListQuestions,
} from "@/lib/generated/api";
import type { SavedQaExchange } from "@/lib/qa-history";

// The target is gone or not this user's. A 404 without this code (e.g. the endpoint not
// deployed yet) only means the history couldn't load.
function isTargetMissing(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NOT_FOUND";
}

type QaHistoryState = {
  // null while loading, and when loading failed.
  exchanges: SavedQaExchange[] | null;
  // Every saved question, including earlier ones not in `exchanges` (the backend sends
  // only the latest page). null while loading, and when loading failed.
  total: number | null;
  // The history couldn't load. Q&A still works; earlier questions just aren't shown.
  failed: boolean;
  targetMissing: boolean;
};

// enabled: false until the Q&A panel is first opened, so a workspace visit that never
// opens it sends no request.
export function useQaHistory(targetId: string, { enabled }: { enabled: boolean }): QaHistoryState {
  // One page: the latest questions (the backend's default page size), oldest first.
  const { data, error } = useListQuestions(targetId, undefined, { query: { enabled } });

  return {
    exchanges: data?.items ?? null,
    total: data?.total ?? null,
    failed: Boolean(error) && !isUnauthorized(error) && !isTargetMissing(error),
    targetMissing: isTargetMissing(error),
  };
}

export function useClearQaHistory(
  targetId: string,
  { onCleared, onTargetMissing }: { onCleared: () => void; onTargetMissing: () => void },
) {
  const queryClient = useQueryClient();
  const { mutate, isPending, error, reset } = useClearQuestions();

  const clear = useCallback(
    () =>
      mutate(
        { targetId },
        {
          onSuccess: () => {
            // Coming back to this target later shows the empty history without a reload.
            queryClient.setQueryData<QuestionList>(getListQuestionsQueryKey(targetId), {
              items: [],
              total: 0,
              limit: 0,
              offset: 0,
            });
            onCleared();
          },
          onError: (failure) => {
            if (isTargetMissing(failure)) onTargetMissing();
          },
        },
      ),
    [mutate, targetId, queryClient, onCleared, onTargetMissing],
  );

  // A 401 is redirecting to /login and a missing target shows the not-found page.
  const message =
    error && !isUnauthorized(error) && !isTargetMissing(error) ? errorMessage(error) : null;

  return { clear, clearing: isPending, error: message, reset };
}
