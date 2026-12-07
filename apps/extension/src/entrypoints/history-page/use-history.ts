import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearHistoryMutationFn, historyQueryOptions } from "../../lib/extension-api.ts";

export function useHistory() {
  return useQuery(historyQueryOptions);
}

export function useClearHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: clearHistoryMutationFn,
    onSuccess: (result) =>
      result.ok ? queryClient.invalidateQueries(historyQueryOptions) : undefined,
  });
}
