// @vitest-environment happy-dom
import { err, ok, type Result } from "@detour/result";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { mountExpiryOverlay } from "./expiry-overlay-dom.ts";
import type { EndedAccessWindow } from "./access-windows.ts";
import type { ExtensionMessage, ExtensionResponse } from "./messages.ts";
import type { RuntimeError } from "./runtime.adapter.ts";

type Reply = Result<ExtensionResponse, RuntimeError>;

const REASON = "check the release notes";

const context = (overrides: Partial<EndedAccessWindow> = {}): EndedAccessWindow => ({
  domain: "news.example",
  reason: REASON,
  requestId: "request-1",
  minutes: 5,
  endedAtMs: 1_000,
  extraTimeAvailable: true,
  ...overrides,
});

const recorded: Reply = ok({
  ok: true,
  type: "follow_up_recorded",
  domain: "news.example",
  followUp: "got_what_i_came_for",
});

const extraTimeAdded: Reply = ok({
  ok: true,
  type: "extra_time_added",
  domain: "news.example",
  expiresAtMs: 121_000,
});

function buttons(shadow: ShadowRoot): HTMLButtonElement[] {
  return [...shadow.querySelectorAll("button")];
}

function button(shadow: ShadowRoot, name: RegExp): HTMLButtonElement {
  const match = buttons(shadow).find((candidate) => name.test(candidate.textContent));
  assert(match !== undefined, `button ${String(name)} not found`);
  return match;
}

function alertText(shadow: ShadowRoot): string {
  const banner = shadow.querySelector('[role="alert"]');
  assert(banner instanceof HTMLElement);
  return banner.hidden ? "" : banner.textContent;
}

function pressTab(target: Element, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function deferred(): { promise: Promise<Reply>; resolve: (reply: Reply) => void } {
  const settle: { resolve: (reply: Reply) => void } = { resolve: () => undefined };
  const promise = new Promise<Reply>((res) => {
    settle.resolve = res;
  });
  return { promise, resolve: (reply) => settle.resolve(reply) };
}

let pageInput: HTMLInputElement;

beforeEach(() => {
  pageInput = document.createElement("input");
  document.body.append(pageInput);
  pageInput.focus();
});

afterEach(() => {
  document.documentElement.querySelector("#detour-expiry-overlay-host")?.remove();
  document.body.replaceChildren();
});

describe("mountExpiryOverlay", () => {
  it("uses a closed shadow root so the host page cannot read the stated reason", () => {
    const send = vi.fn<(message: ExtensionMessage) => Promise<Reply>>();
    const { host, shadow, unmount } = mountExpiryOverlay(context(), send);

    expect(host.isConnected).toBe(true);
    expect(host.shadowRoot).toBeNull();
    expect(document.documentElement.textContent).not.toContain(REASON);
    expect(shadow.textContent).toContain(REASON);
    unmount();
  });

  it("sends the Follow-up without a domain, then removes the overlay and restores focus", async () => {
    const send = vi.fn<(message: ExtensionMessage) => Promise<Reply>>().mockResolvedValue(recorded);
    const { host, shadow } = mountExpiryOverlay(context(), send);

    button(shadow, /Got what I came for/).click();
    await vi.waitFor(() => expect(host.isConnected).toBe(false));

    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "submit_follow_up",
      followUp: "got_what_i_came_for",
    });
    expect(document.activeElement).toBe(pageInput);
  });

  it("takes Extra time through its own message, then removes the overlay", async () => {
    const send = vi
      .fn<(message: ExtensionMessage) => Promise<Reply>>()
      .mockResolvedValue(extraTimeAdded);
    const { host, shadow } = mountExpiryOverlay(context(), send);

    button(shadow, /2 more minutes/).click();
    await vi.waitFor(() => expect(host.isConnected).toBe(false));

    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "take_extra_time" });
  });

  it("disables every button while a request is in flight", async () => {
    const pending = deferred();
    const send = vi
      .fn<(message: ExtensionMessage) => Promise<Reply>>()
      .mockReturnValue(pending.promise);
    const { host, shadow } = mountExpiryOverlay(context(), send);

    button(shadow, /Drifted/).click();
    expect(buttons(shadow).every((candidate) => candidate.disabled)).toBe(true);
    button(shadow, /Drifted/).click();
    expect(send).toHaveBeenCalledTimes(1);

    pending.resolve(recorded);
    await vi.waitFor(() => expect(host.isConnected).toBe(false));
  });

  it("keeps the overlay open on transport failure and lets a retry dismiss it", async () => {
    const send = vi
      .fn<(message: ExtensionMessage) => Promise<Reply>>()
      .mockResolvedValueOnce(err({ type: "runtime_failed", cause: "disconnected" }))
      .mockResolvedValueOnce(recorded);
    const { host, shadow } = mountExpiryOverlay(context(), send);

    button(shadow, /Drifted/).click();
    await vi.waitFor(() => expect(alertText(shadow)).toMatch(/couldn't reach detour/i));

    expect(host.isConnected).toBe(true);
    expect(buttons(shadow).every((candidate) => !candidate.disabled)).toBe(true);

    button(shadow, /Drifted/).click();
    await vi.waitFor(() => expect(host.isConnected).toBe(false));
    expect(send).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(pageInput);
  });

  it("locks the Extra time button when Extra time is unavailable while keeping Follow-ups retryable", async () => {
    const send = vi
      .fn<(message: ExtensionMessage) => Promise<Reply>>()
      .mockResolvedValueOnce(
        ok({ ok: false, errorType: "extra_time_unavailable", message: "already used" }),
      )
      .mockResolvedValueOnce(recorded);
    const { host, shadow } = mountExpiryOverlay(context(), send);

    button(shadow, /2 more minutes/).click();
    await vi.waitFor(() => expect(alertText(shadow)).toMatch(/wrap-up/i));

    expect(host.isConnected).toBe(true);
    expect(button(shadow, /Wrap-up unavailable/).disabled).toBe(true);
    expect(button(shadow, /Wasn't worth it/).disabled).toBe(false);

    button(shadow, /Wasn't worth it/).click();
    await vi.waitFor(() => expect(host.isConnected).toBe(false));
    expect(send).toHaveBeenLastCalledWith({ type: "submit_follow_up", followUp: "not_worth_it" });
  });

  it("shows a generic retry error for other background failures", async () => {
    const send = vi
      .fn<(message: ExtensionMessage) => Promise<Reply>>()
      .mockResolvedValue(ok({ ok: false, errorType: "tabs_scripting_failed", message: "nope" }));
    const { host, shadow, unmount } = mountExpiryOverlay(context(), send);

    button(shadow, /2 more minutes/).click();
    await vi.waitFor(() => expect(alertText(shadow)).toMatch(/try again/i));

    expect(host.isConnected).toBe(true);
    expect(button(shadow, /2 more minutes/).disabled).toBe(false);
    unmount();
  });

  it("asks only for the Follow-up once Extra time has been used", () => {
    const send = vi.fn<(message: ExtensionMessage) => Promise<Reply>>();
    const { shadow, unmount } = mountExpiryOverlay(context({ extraTimeAvailable: false }), send);

    expect(buttons(shadow).map((candidate) => candidate.textContent)).toEqual([
      "Got what I came for",
      "Drifted",
      "Wasn't worth it",
    ]);
    unmount();
  });

  it("focuses the first button and wraps Tab / Shift+Tab inside the dialog", () => {
    const pageKeys = vi.fn<(event: KeyboardEvent) => void>();
    document.addEventListener("keydown", pageKeys);
    const send = vi.fn<(message: ExtensionMessage) => Promise<Reply>>();
    const { shadow, unmount } = mountExpiryOverlay(context({ extraTimeAvailable: false }), send);
    const [first, second, third] = buttons(shadow);
    assert(first !== undefined && second !== undefined && third !== undefined);

    expect(shadow.activeElement).toBe(first);
    expect(pressTab(first).defaultPrevented).toBe(true);
    expect(shadow.activeElement).toBe(second);
    pressTab(second);
    expect(shadow.activeElement).toBe(third);
    // There is no Extra time button, so Tab wraps from the last Follow-up button to the first.
    pressTab(third);
    expect(shadow.activeElement).toBe(first);
    pressTab(first, true);
    expect(shadow.activeElement).toBe(third);
    expect(pageKeys).not.toHaveBeenCalled();

    unmount();
    expect(document.activeElement).toBe(pageInput);
    pressTab(pageInput);
    expect(pageKeys).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", pageKeys);
  });

  it("replaces a previous overlay on re-mount without leaking it", () => {
    const send = vi.fn<(message: ExtensionMessage) => Promise<Reply>>();
    const firstMount = mountExpiryOverlay(context(), send);
    const secondMount = mountExpiryOverlay(context(), send);

    expect(firstMount.host.isConnected).toBe(false);
    expect(document.querySelectorAll("#detour-expiry-overlay-host")).toHaveLength(1);
    secondMount.unmount();
    expect(document.activeElement).toBe(pageInput);
  });
});
