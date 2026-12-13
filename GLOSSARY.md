# Detour

Detour interrupts visits to sites the user chose to guard, asks why, and answers with a decision
that turns a habit into a conscious choice.

## Language

### Requests

**Gate**:
The page Detour shows in place of a guarded site, where the user can make a **Request**.
_Avoid_: Blocked page, interstitial

**Gate hit**:
One visit to a guarded site, started by the user, that lands on the **Gate**, whether or not a
**Request** follows. Detour sending a tab to the **Gate** itself is not a **Gate hit**.
_Avoid_: Block, interception

**Request**:
What the user submits at the **Gate** to open a guarded site: how many minutes and why. Each
**Request** receives exactly one **Decision**.
_Avoid_: Unlock, attempt, ask

### Decisions

**Decision**:
The answer Detour gives to one **Request**: a **Grant**, a **Hold** or a **Deny**.
_Avoid_: Verdict, ruling, response

**Grant**:
A **Decision** that opens an **Access window** now.
_Avoid_: Approval, allow

**Hold**:
A **Decision** that opens an **Access window** after a short wait, at a time shown up front, with
its length agreed at the moment of the hold. "Wait" is the word used in UI copy.
_Avoid_: Cooldown, waiting room, delay

**Deny**:
A **Decision** that keeps the site closed because one of the user's own rules says so, and names
that rule.
_Avoid_: Block, refusal

### Access windows

**Access window**:
A span of minutes during which one guarded site is open, produced by a **Grant** or a claimed
**Hold**, and ending at a fixed time.
_Avoid_: Pass, unlock, visit, session

**Extra time**:
Minutes added after an **Access window** ends, belonging to that window rather than to a new
**Request**. "Wrap-up" is the UI label for the one-time 2-minute Extra time.
_Avoid_: Extension, overtime, wrap-up

**Exit hit**:
The end of an **Access window** or its **Extra time** while the user is still on the site, where
Detour asks them to stop. It ends in **Extra time**, a **Follow-up**, or the tab closing; a
window that ends after the user left has no **Exit hit**.
_Avoid_: Wall hit, timeout, last call

**Follow-up**:
The user's one-tap judgement of an ended **Access window**: got what they came for, drifted, or
wasn't worth it.
_Avoid_: Verdict, feedback, reflection

### Limits

**Daily limit**:
The total minutes of **Access windows** the user allows themselves across all guarded sites in one
day, where a day starts at 4:00 AM local time.
_Avoid_: Budget, quota

### Accounts

**Starter allowance**:
The one-time balance of managed decisions a new account receives, so the user can try Detour
without their own model key.
_Avoid_: Welcome grant, credits, free tier
