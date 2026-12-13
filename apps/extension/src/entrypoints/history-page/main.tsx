import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../styles.css";
import { createQueryClient } from "../../lib/query-client.ts";
import { HistoryApp } from "./history-app.tsx";

const root = document.getElementById("root");
const queryClient = createQueryClient();

if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <HistoryApp />
      </QueryClientProvider>
    </StrictMode>,
  );
}
