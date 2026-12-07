import { useQuery } from "@tanstack/react-query";
import { historyQueryOptions } from "../../lib/extension-api.ts";

export function useHistory() {
  return useQuery(historyQueryOptions);
}
