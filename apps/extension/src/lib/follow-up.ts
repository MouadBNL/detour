/** The answers a Follow-up can give about an ended Access window (GLOSSARY.md). */
export const FOLLOW_UPS = ["got_what_i_came_for", "drifted", "not_worth_it"] as const;

/** The user's one-tap judgement of an ended Access window. */
export type FollowUp = (typeof FOLLOW_UPS)[number];

/** How each Follow-up reads in the end-of-window dialog and in history. */
export const FOLLOW_UP_LABELS: Readonly<Record<FollowUp, string>> = {
  got_what_i_came_for: "Got what I came for",
  drifted: "Drifted",
  not_worth_it: "Wasn't worth it",
};

export function isFollowUp(value: unknown): value is FollowUp {
  return FOLLOW_UPS.some((followUp) => followUp === value);
}
