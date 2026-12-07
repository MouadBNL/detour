import { err, ok } from "@detour/result";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  HistoryDay,
  RequestHistoryEntry,
  SettingChangeHistoryEntry,
  WalkAwayHistoryEntry,
} from "../../lib/history.ts";
import type { ExtensionMessage, ExtensionResponse } from "../../lib/messages.ts";
import { HistoryApp } from "./history-app.tsx";

const mocks = vi.hoisted(() => ({
  sendMessage: vi.fn<(message: ExtensionMessage) => Promise<unknown>>(),
}));

vi.mock("../../lib/runtime.adapter.ts", () => ({
  sendExtensionMessage: (message: ExtensionMessage) => mocks.sendMessage(message),
}));

function requestEntry(overrides: Partial<RequestHistoryEntry> = {}): RequestHistoryEntry {
  return {
    kind: "request",
    id: "event-1",
    requestId: "request-1",
    site: "example.com",
    reason: "check one thing",
    minutes: 5,
    decision: "grant",
    gateHitAtMs: null,
    // 10:00 in Paris.
    atMs: Date.UTC(2026, 2, 14, 9, 0),
    timeZone: "Europe/Paris",
    openedAtMs: Date.UTC(2026, 2, 14, 9, 0),
    open: false,
    extraTimeMinutes: null,
    endedEarly: false,
    exitHits: [],
    followUp: null,
    ...overrides,
  };
}

function settingEntry(
  change: SettingChangeHistoryEntry["change"],
  site: string | null,
  atMs: number,
): SettingChangeHistoryEntry {
  return {
    kind: "setting_change",
    id: `${change}-${String(atMs)}`,
    change,
    site,
    atMs,
    timeZone: "Europe/Paris",
  };
}

function walkAwayEntry(site: string, atMs: number): WalkAwayHistoryEntry {
  return { kind: "walk_away", id: `hit-${String(atMs)}`, site, atMs, timeZone: "Europe/Paris" };
}

/** `hour`:00 on March 14, 2026 in Paris (UTC+1). */
function parisTime(hour: number) {
  return Date.UTC(2026, 2, 14, hour - 1, 0);
}

function historyReply(days: readonly HistoryDay[]) {
  const response: ExtensionResponse = { ok: true, type: "history", days };
  return ok(response);
}

function renderHistory() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HistoryApp />
    </QueryClientProvider>,
  );
}

function rowTexts(day: HTMLElement) {
  return within(day)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

/** Answers `list_history` from `days` (emptied once cleared) and `clear_history` with `cleared`. */
function serveHistory(cleared: ExtensionResponse = { ok: true, type: "history_cleared" }) {
  let days: readonly HistoryDay[] = [{ day: "2026-03-14", entries: [requestEntry()] }];
  mocks.sendMessage.mockImplementation(async (message) => {
    if (message.type !== "clear_history") return historyReply(days);
    if (cleared.ok) days = [];
    return ok(cleared);
  });
}

function clearRequests() {
  return mocks.sendMessage.mock.calls.filter(([message]) => message.type === "clear_history");
}

describe("HistoryApp", () => {
  beforeEach(() => {
    mocks.sendMessage.mockReset();
  });

  it("explains that there is nothing yet on a fresh install", async () => {
    mocks.sendMessage.mockResolvedValueOnce(historyReply([]));

    renderHistory();

    expect(
      await screen.findByText(
        "Nothing here yet. Your Requests and setting changes will show up here, day by day.",
      ),
    ).toBeTruthy();
    expect(mocks.sendMessage).toHaveBeenCalledWith({ type: "list_history" });
  });

  it("shows each day with its Request rows, newest first", async () => {
    mocks.sendMessage.mockResolvedValueOnce(
      historyReply([
        {
          day: "2026-03-15",
          entries: [
            requestEntry({
              id: "event-2",
              site: "news.org",
              reason: "headlines",
              minutes: 15,
              // 08:30 in Paris.
              atMs: Date.UTC(2026, 2, 15, 7, 30),
              openedAtMs: Date.UTC(2026, 2, 15, 7, 30),
            }),
          ],
        },
        { day: "2026-03-14", entries: [requestEntry()] },
      ]),
    );

    renderHistory();

    const days = await screen.findAllByRole("region");
    expect(days.map((day) => within(day).getByRole("heading").textContent)).toEqual([
      "Sunday, March 15, 2026",
      "Saturday, March 14, 2026",
    ]);
    const sunday = screen.getByRole("region", { name: "Sunday, March 15, 2026" });
    expect(within(sunday).getByText("news.org")).toBeTruthy();
    expect(within(sunday).getByText("headlines")).toBeTruthy();
    const saturday = screen.getByRole("region", { name: "Saturday, March 14, 2026" });
    expect(rowTexts(saturday)).toEqual([
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Unanswered",
    ]);
  });

  it("shows each Request's Follow-up, or that it went unanswered", async () => {
    mocks.sendMessage.mockResolvedValueOnce(
      historyReply([
        {
          day: "2026-03-14",
          entries: [
            requestEntry({ id: "unanswered", requestId: "unanswered" }),
            requestEntry({ id: "got", requestId: "got", followUp: "got_what_i_came_for" }),
            requestEntry({ id: "drifted", requestId: "drifted", followUp: "drifted" }),
            requestEntry({ id: "not", requestId: "not", followUp: "not_worth_it" }),
          ],
        },
      ]),
    );

    renderHistory();

    const day = await screen.findByRole("region", { name: "Saturday, March 14, 2026" });
    expect(rowTexts(day)).toEqual([
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Unanswered",
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Got what I came for",
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Drifted",
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Wasn't worth it",
    ]);
  });

  it("shows a Request whose Access window is still open as open, not unanswered", async () => {
    mocks.sendMessage.mockResolvedValueOnce(
      historyReply([{ day: "2026-03-14", entries: [requestEntry({ open: true })] }]),
    );

    renderHistory();

    const day = await screen.findByRole("region", { name: "Saturday, March 14, 2026" });
    expect(rowTexts(day)).toEqual([
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Open now",
    ]);
  });

  it("shows Extra time and an Access window that ended early", async () => {
    mocks.sendMessage.mockResolvedValueOnce(
      historyReply([
        {
          day: "2026-03-14",
          entries: [
            requestEntry({ id: "early", requestId: "early", site: "news.org", endedEarly: true }),
            requestEntry({
              id: "extra",
              requestId: "extra",
              extraTimeMinutes: 2,
              followUp: "drifted",
            }),
          ],
        },
      ]),
    );

    renderHistory();

    const day = await screen.findByRole("region", { name: "Saturday, March 14, 2026" });
    expect(rowTexts(day)).toEqual([
      "news.org10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Ended early",
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · +2 min Extra time · Drifted",
    ]);
  });

  it("lists setting changes among the Requests", async () => {
    mocks.sendMessage.mockResolvedValueOnce(
      historyReply([
        {
          day: "2026-03-14",
          entries: [
            settingEntry("site_removed", "news.org", parisTime(18)),
            settingEntry("resumed", null, parisTime(15)),
            settingEntry("paused", null, parisTime(14)),
            requestEntry({ followUp: "got_what_i_came_for" }),
            settingEntry("site_added", "news.org", parisTime(9)),
          ],
        },
      ]),
    );

    renderHistory();

    const day = await screen.findByRole("region", { name: "Saturday, March 14, 2026" });
    expect(rowTexts(day)).toEqual([
      "Stopped guarding news.org6:00 PM",
      "Resumed Detour3:00 PM",
      "Paused Detour2:00 PM",
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Got what I came for",
      "Started guarding news.org9:00 AM",
    ]);
  });

  it("shows Gate hits with no Request as walk-away entries between rows", async () => {
    mocks.sendMessage.mockResolvedValueOnce(
      historyReply([
        {
          day: "2026-03-14",
          entries: [
            walkAwayEntry("news.org", parisTime(16)),
            requestEntry(),
            walkAwayEntry("example.com", parisTime(9)),
          ],
        },
      ]),
    );

    renderHistory();

    const day = await screen.findByRole("region", { name: "Saturday, March 14, 2026" });
    expect(rowTexts(day)).toEqual([
      "Walked away from news.org4:00 PM",
      "example.com10:00 AMcheck one thing5 min · Granted · Opened at 10:00 AM · Unanswered",
      "Walked away from example.com9:00 AM",
    ]);
  });

  it("reports a load failure with the background worker's reason", async () => {
    mocks.sendMessage.mockResolvedValueOnce(err({ type: "runtime_failed", cause: "gone" }));

    renderHistory();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load your history. Could not reach the Detour background worker.",
    );
  });

  describe("clear all history", () => {
    it("asks for confirmation, and Cancel keeps everything", async () => {
      serveHistory();
      renderHistory();

      await userEvent.click(await screen.findByRole("button", { name: "Clear all history" }));
      expect(screen.getByText("Delete your whole history? This can't be undone.")).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

      expect(clearRequests()).toEqual([]);
      expect(screen.queryByRole("button", { name: "Clear history" })).toBeNull();
      expect(screen.getByRole("region", { name: "Saturday, March 14, 2026" })).toBeTruthy();
    });

    it("clears once confirmed and shows the empty state", async () => {
      serveHistory();
      renderHistory();

      await userEvent.click(await screen.findByRole("button", { name: "Clear all history" }));
      await userEvent.click(screen.getByRole("button", { name: "Clear history" }));

      expect(
        await screen.findByText(
          "Nothing here yet. Your Requests and setting changes will show up here, day by day.",
        ),
      ).toBeTruthy();
      expect(clearRequests()).toEqual([[{ type: "clear_history" }]]);
      expect(screen.queryByRole("region")).toBeNull();
      expect(screen.queryByRole("button", { name: "Clear all history" })).toBeNull();
    });

    it("keeps the history and says why when clearing fails", async () => {
      serveHistory({ ok: false, errorType: "storage_failed", message: "Database delete failed." });
      renderHistory();

      await userEvent.click(await screen.findByRole("button", { name: "Clear all history" }));
      await userEvent.click(screen.getByRole("button", { name: "Clear history" }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        "Could not clear your history. Database delete failed.",
      );
      expect(screen.getByRole("region", { name: "Saturday, March 14, 2026" })).toBeTruthy();
    });
  });
});
