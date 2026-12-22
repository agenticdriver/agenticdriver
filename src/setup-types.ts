import { z } from "zod";
import {
  ClaudeProviderConfigSchema,
  CodexProviderConfigSchema,
} from "./provider-config.js";

const revision = z.string().regex(/^[a-f0-9]{64}$/);
/** A sign-in method ID advertised in `providerDefinitions`. */
const methodId = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
/** Write-only. A one-time code the vendor page shows, pasted back by the user. */
const submittedCode = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[\x21-\x7e]+$/);
const browserUrl = z
  .string()
  .max(2048)
  .regex(/^https:\/\//)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  });
const signInConfig = {
  accountId: CodexProviderConfigSchema.shape.id,
  binary: z.string().min(1).max(4096).optional(),
};
/** The connection a sign-in creates. The host supplies its new account directory. */
export const ProviderSetupConfigSchema = z.discriminatedUnion("kind", [
  CodexProviderConfigSchema.omit({ accountDirectory: true }).extend(
    signInConfig,
  ),
  ClaudeProviderConfigSchema.omit({ accountDirectory: true }).extend(
    signInConfig,
  ),
]);
export type ProviderSetupConfig = z.infer<typeof ProviderSetupConfigSchema>;
export const ProviderSetupRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      revision,
      method: methodId,
      provider: ProviderSetupConfigSchema,
    })
    .strict(),
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("status"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("accept"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("cancel"), id: z.uuid() }).strict(),
  z
    .object({ action: z.literal("submit"), id: z.uuid(), code: submittedCode })
    .strict(),
]);
export type ProviderSetupRequest = z.infer<typeof ProviderSetupRequestSchema>;
/** What the user does to finish a native sign-in. Never carries a submitted code. */
export const ProviderSetupInteractionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("device-code"),
    verificationUrl: z.literal("https://auth.openai.com/codex/device"),
    userCode: z.string().regex(/^[A-Z0-9-]{4,40}$/),
  }),
  z.object({ type: z.literal("browser-code"), url: browserUrl }),
]);
export type ProviderSetupInteraction = z.infer<
  typeof ProviderSetupInteractionSchema
>;
export const ProviderSetupAttemptSchema = z.object({
  id: z.uuid(),
  providerId: CodexProviderConfigSchema.shape.id,
  accountId: CodexProviderConfigSchema.shape.id,
  name: z.string().min(1).max(100),
  revision,
  method: methodId,
  phase: z.enum([
    "starting",
    "waiting",
    "verifying",
    "ready",
    "succeeded",
    "failed",
    "cancelled",
    "expired",
  ]),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  interaction: ProviderSetupInteractionSchema.optional(),
  account: z
    .object({
      email: z.string().max(320).nullable(),
      plan: z.string().min(1).max(80),
      providerAccountId: z.string().min(1).max(256).optional(),
    })
    .optional(),
  error: z
    .object({
      code: z.string().min(1).max(80),
      message: z.string().min(1).max(512),
    })
    .optional(),
});
export type ProviderSetupAttempt = z.infer<typeof ProviderSetupAttemptSchema>;
export const ProviderSetupSnapshotSchema = z.object({
  version: z.literal(2),
  attempts: z.array(ProviderSetupAttemptSchema).max(32),
});
export type ProviderSetupSnapshot = z.infer<typeof ProviderSetupSnapshotSchema>;
export function matchesSetupResponse(
  value: ProviderSetupSnapshot,
  input: ProviderSetupRequest,
): boolean {
  if (new Set(value.attempts.map((a) => a.id)).size !== value.attempts.length)
    return false;
  if (input.action === "list") return true;
  if (value.attempts.length !== 1) return false;
  const attempt = value.attempts[0]!;
  return input.action === "start"
    ? attempt.providerId === input.provider.id &&
        attempt.accountId === input.provider.accountId &&
        attempt.revision === input.revision &&
        attempt.method === input.method
    : attempt.id === input.id;
}
export type ProviderSetupAccount = NonNullable<ProviderSetupAttempt["account"]>;
/** What `provider-setup.ts` gives a method for one attempt. It owns everything else. */
export interface SetupMethodContext {
  binary?: string;
  /** New, empty and private; removed by the host unless the account is accepted. */
  accountDirectory: string;
  signal: AbortSignal;
  interaction(value: ProviderSetupInteraction): void;
  /** The one code the attempt's caller submits. Only for `browser-code` methods. */
  code(): Promise<string>;
  verifying(): void;
}
/** One native sign-in method. Its ID and interaction match its `providerDefinitions` entry. */
export interface SetupMethod {
  id: string;
  kind: string;
  /** `none`: the native runtime completes sign-in itself and the attempt only verifies. */
  interaction: ProviderSetupInteraction["type"] | "none";
  /** `browser-code` URLs must use one of these origins. */
  browserOrigins?: readonly string[];
  /** Attempt lifetime, at most 15 minutes (the default). */
  lifetimeMs?: number;
  signIn(context: SetupMethodContext): Promise<ProviderSetupAccount>;
}
/** The host transport supplies the authenticated caller, never an input request field. */
export interface ProviderSetup {
  request(input: unknown, caller: string): Promise<ProviderSetupSnapshot>;
  close(): Promise<void>;
}
