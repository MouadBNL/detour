# Detour

Detour interrupts visits to sites the user chose to guard, asks why, and answers with a decision
that turns a habit into a conscious choice.

## Language

### Decisions

**Decision**:
The answer Detour gives to one request to open a guarded site: a **Grant**, a **Hold** or a
**Deny**.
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

**Access window**:
A span of minutes during which one guarded site is open, produced by a **Grant** or a claimed
**Hold**, and ending at a fixed time.
_Avoid_: Pass, unlock, visit, session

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
