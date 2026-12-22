import { z } from "zod";

/**
 * Data-only entries for agents driven through the generic ACP adapter (`acp.ts`).
 * An entry names an exact qualified version, how to launch the unmodified vendor
 * program, where its per-account profile goes, which sign-in methods it may use and
 * which single credential each `env_var` method injects. Behaviour lives in the
 * adapter and in the policy the entry names, never here.
 */
const slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
/** Ambient secrets never pass through; a credential arrives only through its method. */
const credentialLike = /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/;
const passThrough = envName.refine((name) => !credentialLike.test(name), {
  message: "Credentials reach an agent only through an env_var method.",
});
const flag = z.string().regex(/^--[a-z][a-z0-9-]*(=[a-z0-9-]+)?$/);
const httpsOrigin = z
  .string()
  .regex(/^https:\/\/[a-z0-9.-]+$/)
  .refine((value) => new URL(value).origin === value);

export const AcpAuthMethodSchema = z.discriminatedUnion("type", [
  /** ACP `authenticate`: the agent completes sign-in itself. */
  z.object({ type: z.literal("agent"), id: slug }).strict(),
  /** The agent's own terminal login, relayed as a `browser-code` setup interaction. */
  z
    .object({
      type: z.literal("terminal"),
      id: slug,
      args: z.array(flag).min(1).max(4),
      browserOrigins: z.array(httpsOrigin).min(1).max(4),
    })
    .strict(),
  /** One host-stored secret injected under exactly this name. */
  z
    .object({ type: z.literal("env_var"), id: slug, variable: envName })
    .strict(),
]);
export type AcpAuthMethod = z.infer<typeof AcpAuthMethodSchema>;

export const AcpRegistryEntrySchema = z
  .object({
    id: slug,
    name: z.string().min(1).max(80),
    /** Exact version the adapter accepts; anything else is `CLI_UPGRADE_REQUIRED`. */
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    launch: z
      .object({
        /** Bare executable name found on the host PATH, or an absolute path. */
        binary: z.string().regex(/^(\/[^\0]+|[a-z][a-z0-9._-]*)$/),
        args: z.array(z.string().min(1).max(200)).min(1).max(16),
      })
      .strict(),
    /** Flag that takes the private per-account profile directory. */
    profileArgument: flag,
    /** Variable that also receives the profile directory, when the agent reads one. */
    profileEnvironment: envName.optional(),
    /** Variables passed through from the host allowlist (`cliEnvironment()`). */
    environment: z.array(passThrough).max(16),
    /** Fixed settings. A credential-like name may only be a switch, never hold a value. */
    fixedEnvironment: z
      .record(envName, z.string().max(200))
      .refine((values) =>
        Object.entries(values).every(
          ([name, value]) =>
            !credentialLike.test(name) || /^(0|1|true|false)$/.test(value),
        ),
      ),
    /**
     * Files in the profile that show it holds its own account. At least one must exist
     * after a sign-in. Only their existence is checked; they are never opened.
     */
    accountFiles: z
      .array(z.string().regex(/^[a-z0-9-]+(\/[a-z0-9-]+)*$/))
      .min(1)
      .optional(),
    authMethods: z.array(AcpAuthMethodSchema).min(1).max(8),
    /** Names the code that owns this agent's restricted-mode pre-execution gate. */
    policy: z.enum(["antigravity-owned-hooks"]),
    platforms: z.array(z.enum(["linux-x64"])).min(1),
    usageStatId: slug.optional(),
  })
  .strict()
  .superRefine((entry, context) => {
    const ids = entry.authMethods.map((method) => method.id);
    if (new Set(ids).size !== ids.length)
      context.addIssue({ code: "custom", message: "Duplicate auth method." });
    const passed = new Set([
      ...entry.environment,
      ...Object.keys(entry.fixedEnvironment),
      ...(entry.profileEnvironment ? [entry.profileEnvironment] : []),
    ]);
    for (const method of entry.authMethods)
      if (method.type === "env_var" && passed.has(method.variable))
        context.addIssue({
          code: "custom",
          message: "A credential variable cannot also pass through.",
        });
  });
export type AcpRegistryEntry = z.infer<typeof AcpRegistryEntrySchema>;

/**
 * Antigravity: `agy acp --gemini-dir <private profile>`, qualified by probe 02 on 1.6.1
 * (docs/validation/antigravity-acp-probe-2026-12-21.md). agy 1.6.1 advertises
 * `oauth-personal`, `gemini-api-key` and `agent-platform` without a `type` or variable
 * name, plus `terminal-login` (`--login`). Only the terminal login is permitted:
 * `oauth-personal` through `authenticate` can open a browser on the host, and no
 * advertised method names the variable an API key would need.
 */
const antigravity = {
  id: "antigravity",
  name: "Antigravity",
  version: "1.6.1",
  launch: {
    binary: "agy",
    args: [
      "acp",
      "--app-data-dir",
      "antigravity-acp",
      "--disable-telemetry",
      "--include-default-customizations=false",
    ],
  },
  profileArgument: "--gemini-dir",
  profileEnvironment: "GEMINI_HOME",
  environment: [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "SSL_CERT_FILE",
  ],
  fixedEnvironment: {
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    // Undocumented. Without it agy keeps one sign-in for every profile in the OS keyring,
    // so `accountFiles` must confirm that it still has this effect.
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
  },
  accountFiles: [
    "antigravity-acp/antigravity-oauth-token",
    "antigravity-acp/antigravity-oauth-token-unified",
  ],
  authMethods: [
    {
      type: "terminal",
      id: "terminal-login",
      args: ["--login"],
      browserOrigins: ["https://accounts.google.com"],
    },
  ],
  policy: "antigravity-owned-hooks",
  platforms: ["linux-x64"],
  usageStatId: "antigravity",
} satisfies z.input<typeof AcpRegistryEntrySchema>;

export const acpRegistry: readonly AcpRegistryEntry[] = Object.freeze(
  [antigravity].map((entry) => AcpRegistryEntrySchema.parse(entry)),
);

export function acpEntry(id: string): AcpRegistryEntry {
  const entry = acpRegistry.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`No ACP registry entry named ${id}.`);
  return entry;
}
