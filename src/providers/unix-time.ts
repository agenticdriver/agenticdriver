/** A vendor's Unix time in seconds as an ISO time; undefined unless it is a plausible one. */
export function unixTime(seconds: unknown): string | undefined {
  return typeof seconds === "number" &&
    Number.isFinite(seconds) &&
    seconds > 1_000_000_000 &&
    seconds < 100_000_000_000
    ? new Date(seconds * 1000).toISOString()
    : undefined;
}
