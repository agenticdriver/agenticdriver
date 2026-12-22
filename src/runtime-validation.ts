import type {
  ProviderRuntimeAttempt,
  ProviderRuntimeRequest,
  ProviderRuntimeSnapshot,
} from "./runtime-types.js";

const uuid =
  /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-8][a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$/;
const text = (value: unknown, maximum: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= maximum;
const version = (value: unknown) =>
  typeof value === "string" && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value);
const time = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const problem = (value: { code: string; message: string } | undefined) =>
  value === undefined ||
  (Boolean(value) && text(value.code, 80) && text(value.message, 512));

function validAttempt(attempt: ProviderRuntimeAttempt) {
  const running = ["downloading", "verifying", "checking"].includes(
    attempt.phase,
  );
  return (
    (running || ["installed", "failed", "cancelled"].includes(attempt.phase)) &&
    typeof attempt.id === "string" &&
    uuid.test(attempt.id) &&
    (attempt.version === undefined || version(attempt.version)) &&
    count(attempt.downloadBytes) &&
    (attempt.totalBytes === undefined
      ? attempt.downloadBytes === 0
      : count(attempt.totalBytes) &&
        attempt.totalBytes > 0 &&
        attempt.downloadBytes <= attempt.totalBytes) &&
    typeof attempt.canCancel === "boolean" &&
    (!attempt.canCancel || running) &&
    time(attempt.updatedAt) &&
    problem(attempt.error) &&
    (attempt.phase === "failed") === (attempt.error !== undefined)
  );
}

// Kept independent of Zod so the shared browser component does not bundle server schemas.
export function matchesRuntimeResponse(
  value: unknown,
  request: ProviderRuntimeRequest,
): value is ProviderRuntimeSnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as ProviderRuntimeSnapshot;
  if (
    snapshot.version !== 2 ||
    !Array.isArray(snapshot.runtimes) ||
    snapshot.runtimes.length !== 1
  )
    return false;
  const r = snapshot.runtimes[0];
  return (
    Boolean(r) &&
    r!.kind === request.kind &&
    r!.platform === "linux-x64" &&
    typeof r!.automaticUpdates === "boolean" &&
    (r!.active === undefined ||
      (Boolean(r!.active) &&
        version(r!.active.version) &&
        text(r!.active.binary, 4096))) &&
    (r!.previous === undefined || version(r!.previous)) &&
    (r!.latest === undefined ||
      (Boolean(r!.latest) &&
        version(r!.latest.version) &&
        time(r!.latest.since))) &&
    (r!.checkedAt === undefined || time(r!.checkedAt)) &&
    problem(r!.error) &&
    (r!.attempt === undefined ||
      (Boolean(r!.attempt) && validAttempt(r!.attempt))) &&
    (request.action !== "configure" ||
      r!.automaticUpdates === request.automaticUpdates) &&
    (request.action !== "cancel" || r!.attempt?.id === request.id)
  );
}
