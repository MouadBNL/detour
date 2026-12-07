import type { Result } from "@detour/result";
import overlayCss from "./expiry-overlay.css?inline";
import type { EndedAccessWindow } from "./access-windows.ts";
import { FOLLOW_UP_LABELS, FOLLOW_UPS, type FollowUp } from "./follow-up.ts";
import type { ExtensionMessage, ExtensionResponse } from "./messages.ts";
import type { RuntimeError } from "./runtime.adapter.ts";

const OVERLAY_HOST_ID = "detour-expiry-overlay-host";
const EXTRA_TIME_LABEL = "2 more minutes to wrap up";
const KEY_EVENTS = ["keydown", "keyup", "keypress"] as const;

type SendMessage = (message: ExtensionMessage) => Promise<Result<ExtensionResponse, RuntimeError>>;

type OverlayParts = {
  readonly host: HTMLDivElement;
  readonly shadow: ShadowRoot;
  readonly card: HTMLElement;
  readonly errorBanner: HTMLParagraphElement;
  readonly followUpButtons: readonly HTMLButtonElement[];
  /** Absent once the window's Extra time has been used: the dialog only asks for a Follow-up. */
  readonly extraTimeButton: HTMLButtonElement | null;
};

/** Unmounts the overlay mounted by this script instance (re-injection replaces it cleanly). */
let unmountActive: (() => void) | null = null;

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = "",
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function createButton(label: string, primary: boolean): HTMLButtonElement {
  const button = createElement("button", primary ? "detour-btn detour-btn-primary" : "detour-btn");
  button.type = "button";
  button.textContent = label;
  return button;
}

function renderParts(context: EndedAccessWindow | null): OverlayParts {
  const host = document.createElement("div");
  host.id = OVERLAY_HOST_ID;
  // Closed: host-page scripts get `host.shadowRoot === null`, so they cannot read the stated
  // reason or click the Follow-up buttons programmatically.
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = overlayCss;

  const card = createElement("section", "detour-card");
  card.tabIndex = -1;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "Detour pass expired");

  const domain = context?.domain ?? window.location.hostname;
  const eyebrow = createElement("p", "detour-eyebrow", `Detour · ${domain}`);
  const title = createElement(
    "h2",
    "detour-title",
    context !== null ? `${String(context.minutes)} min elapsed` : "Time is up",
  );
  const quote = createElement(
    "p",
    "detour-quote",
    context && context.reason.length > 0
      ? `You came here for "${context.reason}".`
      : "Your pass for this site has expired.",
  );
  const errorBanner = createElement("p", "detour-error");
  errorBanner.setAttribute("role", "alert");
  errorBanner.hidden = true;

  const actions = createElement("div", "detour-actions");
  const followUpButtons = FOLLOW_UPS.map((followUp) =>
    createButton(FOLLOW_UP_LABELS[followUp], false),
  );
  const extraTimeButton =
    context?.extraTimeAvailable === false ? null : createButton(EXTRA_TIME_LABEL, true);
  actions.append(...followUpButtons);
  if (extraTimeButton) actions.append(extraTimeButton);

  card.append(eyebrow, title, quote, errorBanner, actions);
  shadow.append(style, card);
  return { host, shadow, card, errorBanner, followUpButtons, extraTimeButton };
}

function lockButton(button: HTMLButtonElement, label: string): void {
  button.disabled = true;
  button.dataset["locked"] = "true";
  button.textContent = label;
}

function allButtons(parts: OverlayParts): readonly HTMLButtonElement[] {
  return parts.extraTimeButton
    ? [...parts.followUpButtons, parts.extraTimeButton]
    : parts.followUpButtons;
}

function enabledButtons(parts: OverlayParts): readonly HTMLButtonElement[] {
  return allButtons(parts).filter((button) => !button.disabled);
}

function setBusy(parts: OverlayParts, busy: boolean): void {
  parts.card.setAttribute("aria-busy", String(busy));
  for (const button of allButtons(parts)) {
    button.disabled = busy || button.dataset["locked"] === "true";
  }
}

function focusFirst(parts: OverlayParts): void {
  (enabledButtons(parts)[0] ?? parts.card).focus();
}

function trapTab(parts: OverlayParts, event: KeyboardEvent): void {
  event.preventDefault();
  const buttons = enabledButtons(parts);
  const first = buttons[0];
  const last = buttons.at(-1);
  if (first === undefined || last === undefined) {
    parts.card.focus();
    return;
  }
  const current = parts.shadow.activeElement;
  const index = buttons.findIndex((button) => button === current);
  if (event.shiftKey) {
    (index <= 0 ? last : (buttons[index - 1] ?? last)).focus();
    return;
  }
  (index === -1 || index === buttons.length - 1 ? first : (buttons[index + 1] ?? first)).focus();
}

function failureMessage(reply: Awaited<ReturnType<SendMessage>>): string {
  if (!reply.ok) return "Couldn't reach Detour. Check your connection to the extension and retry.";
  if (!reply.value.ok && reply.value.errorType === "extra_time_unavailable") {
    return "Wrap-up time isn't available for this pass. Choose another option.";
  }
  return "Detour couldn't save your answer. Try again or choose another option.";
}

/**
 * Mounts the end-of-window dialog in a closed Shadow DOM with focus trapping, key isolation
 * from host-page shortcuts, and error-retaining retry. The returned `shadow` reference exists so
 * callers (tests) can drive the closed root; the entrypoint ignores it, so nothing reaches the
 * host page's DOM or `window`.
 */
export function mountExpiryOverlay(
  context: EndedAccessWindow | null,
  sendMessage: SendMessage,
): { readonly host: HTMLElement; readonly shadow: ShadowRoot; readonly unmount: () => void } {
  unmountActive?.();
  document.getElementById(OVERLAY_HOST_ID)?.remove();

  const active = document.activeElement;
  const previousFocus = active instanceof HTMLElement ? active : null;
  const parts = renderParts(context);
  let mounted = true;

  const onKey = (event: KeyboardEvent): void => {
    if (!parts.host.isConnected) {
      unmount();
      return;
    }
    // Keep host-page keyboard shortcuts from firing while the modal is open; default actions
    // (Enter/Space activating a focused button) still run.
    event.stopPropagation();
    if (event.type === "keydown" && event.key === "Tab") trapTab(parts, event);
  };

  function unmount(): void {
    if (!mounted) return;
    mounted = false;
    for (const type of KEY_EVENTS) window.removeEventListener(type, onKey, true);
    parts.host.remove();
    if (unmountActive === unmount) unmountActive = null;
    if (previousFocus?.isConnected === true) previousFocus.focus();
  }

  const send = async (message: ExtensionMessage, button: HTMLButtonElement) => {
    setBusy(parts, true);
    parts.card.focus();
    const reply = await sendMessage(message);
    if (!mounted) return;
    if (reply.ok && reply.value.ok) {
      unmount();
      return;
    }
    if (reply.ok && !reply.value.ok && reply.value.errorType === "extra_time_unavailable") {
      if (parts.extraTimeButton) lockButton(parts.extraTimeButton, "Wrap-up unavailable");
    }
    setBusy(parts, false);
    parts.errorBanner.textContent = failureMessage(reply);
    parts.errorBanner.hidden = false;
    if (button.disabled) focusFirst(parts);
    else button.focus();
  };

  FOLLOW_UPS.forEach((followUp: FollowUp, index) => {
    const button = parts.followUpButtons[index];
    button?.addEventListener(
      "click",
      () => void send({ type: "submit_follow_up", followUp }, button),
    );
  });
  const { extraTimeButton } = parts;
  extraTimeButton?.addEventListener(
    "click",
    () => void send({ type: "take_extra_time" }, extraTimeButton),
  );

  for (const type of KEY_EVENTS) window.addEventListener(type, onKey, true);
  document.documentElement.append(parts.host);
  unmountActive = unmount;
  focusFirst(parts);
  return { host: parts.host, shadow: parts.shadow, unmount };
}
