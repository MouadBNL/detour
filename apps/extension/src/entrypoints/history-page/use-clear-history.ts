import { useMutation, useQueryClient } from "@tanstack/react-query";
import { clearHistoryMutationFn, historyQueryOptions } from "../../lib/extension-api.ts";

/** Clears the history, then reloads it. */
export function useClearHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: clearHistoryMutationFn,
    onSuccess: (result) =>
      result.ok ? queryClient.invalidateQueries(historyQueryOptions) : undefined,
  });
}
