/** When and where a background operation runs: UTC milliseconds and the IANA time zone. */
export type Clock = {
  readonly nowMs: number;
  readonly timeZone: string;
};

/** Reads the current time and the time zone in force right now. */
export function readClock(): Clock {
  return { nowMs: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}
