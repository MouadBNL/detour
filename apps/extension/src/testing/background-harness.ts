import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createBackgroundController } from "../lib/background-controller.ts";
import type { Clock } from "../lib/clock.ts";
import { freshIdbFactory } from "./fake-indexeddb.ts";

/** The background's clock at `nowMs`, in a fixed IANA time zone unless one is given. */
export function at(nowMs: number, timeZone = "Europe/Paris"): Clock {
  return { nowMs, timeZone };
}

/** A background controller over a fresh, empty fake IndexedDB (or the given factory). */
export function createTestBackground(idbFactory: IDBFactory = freshIdbFactory()) {
  return createBackgroundController(idbFactory);
}

/** A message from one of this extension's own pages (popup, Gate). */
export function extensionSender(): Browser.runtime.MessageSender {
  return { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL("/popup.html") };
}

/** A message from a content script running in tab `tabId` at `url`. */
export function contentSender(tabId: number, url: string): Browser.runtime.MessageSender {
  const tab: Browser.tabs.Tab = {
    id: tabId,
    url,
    index: 0,
    windowId: 1,
    pinned: false,
    highlighted: false,
    active: true,
    incognito: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
    frozen: false,
    lastAccessed: 0,
  };
  return { id: fakeBrowser.runtime.id, url, tab };
}
