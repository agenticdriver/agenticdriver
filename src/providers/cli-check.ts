import { constants } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { abortable, DriverError } from "../errors.js";
import { cliEnvironment, runProcess } from "./cli-process.js";

/** What makes a vendor CLI version acceptable. Checks replace an exact version pin. */
export interface CliRule {
  name: string;
  /** Matches the trimmed `--version` output; group 1 is the version. */
  version: RegExp;
  /** The first version this SDK qualified. Older ones are refused unchecked. */
  minimum: string;
  /** Versions known to be broken, refused unchecked. */
  broken: readonly string[];
  /** A wrapper every start of this CLI needs, such as the sandbox that hides a keyring. */
  sandbox?(
    binary: string,
    profile: string,
  ): Promise<{ command: string; prefix: string[]; close(): Promise<void> }>;
  /** Prove restricted mode's controls, with no prompt and an empty home. */
  prove(input: {
    binary: string;
    version: string;
    /** Private, empty and removed afterwards. */
    directory: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
  }): Promise<void>;
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((value) => value.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return x![i]! - y![i]!;
  return 0;
}

/** Versions refused before any check, or before a download. */
export function refusedVersion(
  rule: Pick<CliRule, "name" | "minimum" | "broken">,
  version: string,
): DriverError | undefined {
  if (compareVersions(version, rule.minimum) < 0)
    return new DriverError(
      "CLI_UPGRADE_REQUIRED",
      `${rule.name} ${version} is older than ${rule.minimum}, the first supported version. Update it, or use the managed copy.`,
    );
  if (rule.broken.includes(version))
    return new DriverError(
      "CLI_UPGRADE_REQUIRED",
      `${rule.name} ${version} is known not to work. Use the managed copy.`,
    );
  return undefined;
}

/** Names the control that failed. The message is fixed text plus public tool names. */
export const controlFailed = (rule: Pick<CliRule, "name">, control: string) =>
  new DriverError(
    "CLI_UPGRADE_REQUIRED",
    `This ${rule.name} version failed a restricted-mode check: ${control}. Use the managed copy, or update AgenticDriver.`,
  );

/**
 * The executable a run will use. Directory links are resolved once, so an update that
 * moves a managed `active` link cannot change the version under a run. The file name is
 * kept because version-manager shims dispatch on it.
 */
export async function locate(
  binary: string,
): Promise<{ path: string; stamp: string }> {
  if (process.platform === "win32") return { path: binary, stamp: "" };
  const candidates = isAbsolute(binary)
    ? [binary]
    : (process.env.PATH ?? "")
        .split(delimiter)
        .filter(isAbsolute)
        .map((directory) => join(directory, binary));
  for (const candidate of candidates)
    try {
      await access(candidate, constants.X_OK);
      const path = join(
        await realpath(dirname(candidate)),
        basename(candidate),
      );
      const info = await stat(path);
      if (!info.isFile()) continue;
      return {
        path,
        stamp: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(
          ":",
        ),
      };
    } catch {
      /* Try the next PATH entry. */
    }
  throw new DriverError(
    "CLI_UNAVAILABLE",
    "The CLI executable could not be started.",
  );
}

/** Nothing here leads to an account: no home, session bus or vendor profile. */
export function accountFreeEnvironment(home: string): NodeJS.ProcessEnv {
  const env = cliEnvironment();
  return {
    ...Object.fromEntries(
      [
        "PATH",
        "LANG",
        "LC_ALL",
        "SystemRoot",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "SSL_CERT_FILE",
        "NODE_EXTRA_CA_CERTS",
        "CODEX_CA_CERTIFICATE",
      ].flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]])),
    ),
    HOME: home,
    USERPROFILE: home,
    ...Object.fromEntries(
      ["TMPDIR", "TMP", "TEMP"].map((key) => [key, join(home, "tmp")]),
    ),
    CODEX_HOME: join(home, "codex"),
    CLAUDE_CONFIG_DIR: join(home, "claude"),
  };
}

interface Checked {
  path: string;
  version: string;
}
const proven = new Map<string, Promise<Checked>>();

async function check(rule: CliRule, path: string): Promise<Checked> {
  const home = await mkdtemp(join(tmpdir(), "agenticdriver-check-"));
  try {
    const env = accountFreeEnvironment(home);
    for (const key of ["TMPDIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR"] as const)
      await mkdir(env[key]!, { mode: 0o700 });
    const signal = AbortSignal.timeout(60_000);
    const directory = join(home, "work");
    await mkdir(directory, { mode: 0o700 });
    const sandbox = await rule.sandbox?.(path, directory);
    let output: string;
    try {
      output = await runProcess(
        sandbox?.command ?? path,
        [...(sandbox?.prefix ?? []), "--version"],
        { env, cwd: home, signal },
      );
    } finally {
      await sandbox?.close();
    }
    const version = rule.version.exec(output.trim())?.[1];
    if (!version) throw controlFailed(rule, "its version could not be read");
    const refused = refusedVersion(rule, version);
    if (refused) throw refused;
    await rule.prove({ binary: path, version, directory, env, signal });
    return { path, version };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/**
 * Resolve and check the executable a run will use. One proof is shared by every
 * caller and kept until the file changes; a failure is never remembered.
 */
export async function checkedCli(
  rule: CliRule,
  binary: string,
  signal: AbortSignal,
): Promise<Checked> {
  signal.throwIfAborted();
  const { path, stamp } = await locate(binary);
  const key = [rule.name, path, stamp].join("\0");
  let pending = proven.get(key);
  if (!pending) {
    pending = check(rule, path);
    proven.set(key, pending);
    pending.catch(() => proven.delete(key));
  }
  return abortable(pending, signal);
}
