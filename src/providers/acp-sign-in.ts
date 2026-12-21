import { readdir } from "node:fs/promises";
import { DriverError } from "../errors.js";
import type { SetupMethod, SetupMethodContext } from "../setup-types.js";
import { runProcess } from "./cli-process.js";
import type { AcpAuthMethod, AcpRegistryEntry } from "./acp-registry.js";
import {
  acpArguments,
  acpEnvironment,
  acpExecutable,
  acpInitialize,
  acpPlatformSupported,
  acpPolicies,
  acpVerifyAccount,
  acpVersion,
  restrictedRequest,
  withAcpProcess,
  type AcpLaunch,
} from "./acp.js";

/**
 * ACP sign-in on the setup method contract (`setup-types.ts`). The vendor program signs in
 * and keeps the credential; AgenticDriver relays only a URL and the code the user pastes.
 *
 * - `terminal` methods (Antigravity's `agy acp --login`) become `browser-code`.
 * - `agent` methods send ACP `authenticate`; the agent completes sign-in itself.
 * - `env_var` methods use the host's existing `api-key` and `secret-reference` methods;
 *   the adapter injects exactly that one variable.
 *
 * Not registered with `provider-setup.ts` or advertised in `providerDefinitions` yet:
 * Antigravity's live owner is still `antigravity.ts` until slice 08's real gate passes.
 */
const fail = (code: string, message: string): never => {
  throw new DriverError(code, message);
};
const protocolError = () =>
  fail(
    "SETUP_PROTOCOL_ERROR",
    "The native runtime returned an unsupported sign-in response.",
  );

function permitted<T extends AcpAuthMethod["type"]>(
  entry: AcpRegistryEntry,
  methodId: string,
  type: T,
) {
  const method = entry.authMethods.find((m) => m.id === methodId);
  if (method?.type !== type)
    throw new Error(`${entry.id} does not permit ${type} method ${methodId}.`);
  return method as Extract<AcpAuthMethod, { type: T }>;
}

/** The profile a sign-in writes into must be new and empty; existing sign-ins are never replaced. */
async function freshProfile(
  entry: AcpRegistryEntry,
  context: SetupMethodContext,
) {
  if (!acpPlatformSupported(entry))
    fail(
      "SETUP_UNAVAILABLE",
      `${entry.name} sign-in requires the qualified Linux x64 runtime.`,
    );
  if ((await readdir(context.accountDirectory)).length)
    fail(
      "SETUP_PROFILE_UNSAFE",
      "Sign-in requires a new private account profile.",
    );
}

/**
 * Relay a terminal login. The process is never given a display or browser variable, so it
 * cannot open anything itself; the first URL on an allowed origin is published as a
 * `browser-code` interaction for the user to open, and only then is the pasted code
 * awaited and written to the process once. Other output is read and dropped, never logged.
 */
export async function relayTerminalLogin(
  launch: AcpLaunch,
  origins: readonly string[],
  context: Pick<SetupMethodContext, "signal" | "interaction" | "code">,
) {
  let published = false;
  let delivered = false;
  let write: (data: string) => void = () => {};
  const scan = (line: string) => {
    if (published) return;
    for (const match of line.matchAll(/https:\/\/[^\s"'<>]+/g)) {
      let url: URL;
      try {
        url = new URL(match[0]);
      } catch {
        continue;
      }
      if (!origins.includes(url.origin) || url.username || url.password)
        continue;
      published = true;
      context.interaction({ type: "browser-code", url: url.href });
      context.code().then(
        (code) => {
          delivered = true;
          write(code + "\n");
        },
        () => {},
      );
      return;
    }
  };
  await runProcess(launch.command, launch.args, {
    env: launch.env,
    signal: context.signal,
    retainOutput: false,
    onStart(writer) {
      write = writer;
    },
    onLine: scan,
    onStderrLine: scan,
  }).catch((error: unknown) => {
    if (error instanceof DriverError && error.code === "CLI_FAILED")
      fail(
        "SETUP_SIGN_IN_FAILED",
        "The native runtime did not complete sign-in.",
      );
    throw error;
  });
  if (!published || !delivered) protocolError();
}

/** Antigravity's `agy acp --login`, and any other registry `terminal` method. */
export function acpTerminalMethod(
  entry: AcpRegistryEntry,
  methodId: string,
): SetupMethod {
  const method = permitted(entry, methodId, "terminal");
  return {
    id: `${entry.id}-${method.id}`,
    kind: entry.id,
    interaction: "browser-code",
    browserOrigins: method.browserOrigins,
    async signIn(context) {
      await freshProfile(entry, context);
      const profile = context.accountDirectory;
      const binary = await acpExecutable(entry, context.binary);
      const sandbox = await acpPolicies[entry.policy].signInSandbox(
        binary,
        profile,
      );
      try {
        const env = acpEnvironment(entry, profile);
        await acpVersion(entry, sandbox, env, context.signal);
        await relayTerminalLogin(
          {
            command: sandbox.command,
            args: acpArguments(entry, sandbox, profile, method.args),
            env,
          },
          method.browserOrigins,
          context,
        );
      } finally {
        await sandbox.close();
      }
      context.verifying();
      return acpVerifyAccount(entry, binary, profile, context.signal);
    },
  };
}

/** A registry `agent` method: ACP `authenticate`, then the same account verification. */
export function acpAgentMethod(
  entry: AcpRegistryEntry,
  methodId: string,
): SetupMethod {
  const method = permitted(entry, methodId, "agent");
  return {
    id: `${entry.id}-${method.id}`,
    kind: entry.id,
    interaction: "none",
    async signIn(context) {
      await freshProfile(entry, context);
      const profile = context.accountDirectory;
      const binary = await acpExecutable(entry, context.binary);
      const sandbox = await acpPolicies[entry.policy].signInSandbox(
        binary,
        profile,
      );
      try {
        const env = acpEnvironment(entry, profile);
        await acpVersion(entry, sandbox, env, context.signal);
        await withAcpProcess(
          {
            command: sandbox.command,
            args: acpArguments(entry, sandbox, profile),
            env,
          },
          context.signal,
          { request: restrictedRequest, notification() {} },
          async (rpc) => {
            const advertised = (
              await acpInitialize(rpc, entry)
            ).authMethods.find((m) => m.id === method.id);
            if (!advertised || (advertised.type ?? "agent") !== "agent")
              protocolError();
            await rpc.request("authenticate", { methodId: method.id });
          },
        );
      } finally {
        await sandbox.close();
      }
      context.verifying();
      return acpVerifyAccount(entry, binary, profile, context.signal);
    },
  };
}

/** A registry `env_var` method maps onto the host's existing secret methods. */
export function acpSecretMethod(entry: AcpRegistryEntry, methodId: string) {
  const method = permitted(entry, methodId, "env_var");
  return {
    method: method.id,
    variable: method.variable,
    setupMethods: ["api-key", "secret-reference"] as const,
  };
}
