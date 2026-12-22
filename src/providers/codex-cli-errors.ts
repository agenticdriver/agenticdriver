import { DriverError } from "../errors.js";
import { unixTime } from "./unix-time.js";

/** When the exhausted windows in `account/rateLimits/updated` all recover. */
export function codexLimitReset(params: unknown): string | undefined {
  const limits = (
    params as { rateLimits?: Record<string, unknown> } | undefined
  )?.rateLimits;
  const resets = [limits?.primary, limits?.secondary]
    .map((window) => window as Record<string, unknown> | null | undefined)
    .filter((window) => Number(window?.usedPercent) >= 100)
    .map((window) => unixTime(window!.resetsAt));
  return resets.includes(undefined) ? undefined : resets.sort().at(-1);
}

/** Recognize native diagnostics privately; never expose their bodies or URLs. */
export function codexCliFailure(
  input: unknown,
  resetsAt?: string,
): DriverError | undefined {
  const value =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : undefined;
  const message =
    typeof input === "string"
      ? input
      : typeof value?.message === "string"
        ? value.message
        : "";
  // These prefixes are emitted by the native CLI, not arbitrary model output.
  // A number or an error phrase embedded in an unknown diagnostic is insufficient.
  if (
    /^unexpected status 401\b/i.test(message) ||
    /^Your access token could not be refreshed(?: because your refresh token (?:has expired|was already used|was revoked))?\. Please log out and sign in again\.$/.test(
      message,
    )
  )
    return new DriverError(
      "CLI_AUTH_REQUIRED",
      "Codex CLI needs a valid sign-in for the selected account. Reauthenticate through the official CLI before retrying.",
    );
  if (
    // Codex's own error codes for an exhausted ChatGPT allowance.
    value?.codexErrorInfo === "usageLimitExceeded" ||
    value?.codexErrorInfo === "rateLimitExceeded" ||
    /^(?:unexpected status 429\b|exceeded retry limit, last status: 429\b)/i.test(
      message,
    )
  )
    return new DriverError(
      "RATE_LIMITED",
      "Codex CLI reported a rate limit for the selected account/model. Wait for its allowance to recover before retrying.",
      true,
      undefined,
      resetsAt ? { resetsAt } : undefined,
    );
  if (
    /^unexpected status 404\b[^\n]*: The model\b[^\n]*does not exist\b/i.test(
      message,
    )
  )
    return new DriverError(
      "UNSUPPORTED_MODEL",
      "Codex CLI cannot access the explicitly selected model. Choose an available model explicitly.",
    );
  if (
    /^[^\n]{0,120}The '[^'\n]{1,200}' model requires a newer version of Codex\./.test(
      message,
    )
  )
    return new DriverError(
      "CLI_UPGRADE_REQUIRED",
      "The selected model needs a newer Codex CLI. Update it, or use the managed copy.",
    );
  return undefined;
}
