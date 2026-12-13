# ADR 0006: Prioritize guarding expired tabs over complete Exit hit history

- **Status:** Accepted
- **Date:** 2026-12-13
- **Context:** [Reconciliation in #25](https://github.com/MouadBNL/detour/issues/25) builds on
  [expiry recovery](0002-cross-browser-mv3-spike.md) and the
  [extension event log](0005-extension-storage-layout.md).

Detour records the end of an **Access window** and queues the site's tab sweep in one IndexedDB
transaction before acting on tabs. Once the sweep completes, a second transaction removes the
site from the pending sweeps. It also records one **Exit hit** if Detour gated at least one tab
and the associated **Access window** remains in history.

A browser redirect cannot participate in an IndexedDB transaction. If the redirect succeeds but
the second transaction fails, the site remains pending. A retry may find the tab already at the
**Gate** and no matching tabs left. Detour then clears the pending sweep without an **Exit hit**.

We accept this possible undercount. Recording a hit in advance could count a prompt the user never
saw. A pending sweep alone cannot tell us whether Detour redirected the tab or the user left.
We keep retrying unfinished enforcement without adding a separate recovery protocol for history.
