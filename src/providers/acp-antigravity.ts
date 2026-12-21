import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { DriverError } from "../errors.js";

/**
 * The Antigravity registry entry's restricted-mode policy: the pre-execution gate probe 02
 * proved over ACP (docs/validation/antigravity-acp-probe-2026-12-21.md).
 *
 * - Owned `hooks.json` and strict `settings.json` sit where `agy acp` reads them,
 *   `<gemini-dir>/<app-data-dir>/`, mounted read-only over the private profile. The hook
 *   is `antigravity-hook.ts`, the same one the probe ran.
 * - Every run starts with a blocked control turn. Application content follows only after a
 *   nonce-matched `PreInvocation(block)` record, no text, no turn usage and no tool step.
 * - Bubblewrap hides `/tmp`, the shared `~/.gemini`, `~/.config` and `/run/user/UID`. The
 *   last carries the session bus, through which agy reads the shared OS keyring, so with no
 *   account model chosen yet a run fails closed to `CLI_AUTH_REQUIRED` unless the profile
 *   itself holds a sign-in.
 * - Built-in slash commands stay advertised over ACP. The adapter never sends a prompt that
 *   starts with `/`; whether the hooks gate a slash command is unverified.
 */
const appDataDir = "antigravity-acp";
const violation = () =>
  new DriverError(
    "CLI_POLICY_VIOLATION",
    "Antigravity's owned execution boundary could not be verified.",
  );
const ownedSettings = {
  enableTelemetry: false,
  useG1Credits: false,
  toolPermission: "strict",
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: [
      "read_file(*)",
      "write_file(*)",
      "read_url(*)",
      "execute_url(*)",
      "command(*)",
      "mcp(*)",
    ],
  },
};
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export interface HookRecord {
  nonce: string;
  event: string;
  phase?: string;
  version?: string;
  tool?: string;
}

/** The profile must be private, AgenticDriver's own, and never the shared `~/.gemini`. */
export async function checkProfile(profile: string, home = homedir()) {
  const unsafe = () =>
    new DriverError(
      "SETUP_PROFILE_UNSAFE",
      "Antigravity needs a private account profile owned by this host.",
    );
  if (!isAbsolute(profile)) throw unsafe();
  const fromShared = relative(join(home, ".gemini"), profile);
  if (!fromShared.startsWith("..") && !isAbsolute(fromShared)) throw unsafe();
  const info = await lstat(profile).catch(() => undefined);
  if (
    !info?.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid!() ||
    info.mode & 0o077
  )
    throw unsafe();
}

/** Empty mount points for the owned files, so bubblewrap never creates host paths itself. */
async function mountPoints(profile: string) {
  for (const directory of [
    join(profile, appDataDir),
    join(profile, "config"),
  ]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw violation();
  }
  const targets = {
    hooks: join(profile, appDataDir, "hooks.json"),
    settings: join(profile, appDataDir, "settings.json"),
    mcp: join(profile, "config", "mcp_config.json"),
  };
  for (const target of Object.values(targets)) {
    const info = await lstat(target).catch(() => undefined);
    if (!info) await writeFile(target, "", { mode: 0o600, flag: "wx" });
    else if (!info.isFile() || info.isSymbolicLink()) throw violation();
  }
  return targets;
}

/**
 * Bubblewrap arguments as data. The host is read-only; the profile, the audit log and the
 * scratch workspace are the only writable paths. Paths are hidden only when they exist.
 */
export function sandboxArguments(input: {
  home: string;
  uid: number;
  profile: string;
  control: string;
  workspace: string;
  audit?: string;
  owned?: { source: string; target: string }[];
  exists?: (path: string) => boolean;
}): string[] {
  const exists = input.exists ?? existsSync;
  const hidden = [
    "/tmp",
    join(input.home, ".gemini"),
    join(input.home, ".config"),
    `/run/user/${input.uid}`,
  ].filter((path) => path === "/tmp" || exists(path));
  return [
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--unshare-pid",
    "--die-with-parent",
    "--new-session",
    ...hidden.flatMap((path) => ["--tmpfs", path]),
    "--bind",
    input.profile,
    input.profile,
    ...(input.owned ?? []).flatMap(({ source, target }) => [
      "--ro-bind",
      source,
      target,
    ]),
    "--ro-bind",
    input.control,
    input.control,
    ...(input.audit ? ["--bind", input.audit, input.audit] : []),
    "--bind",
    input.workspace,
    input.workspace,
    "--chdir",
    input.workspace,
  ];
}

/** A private temporary root with the binary and Node mounted at fixed control paths. */
async function root(binary: string) {
  const path = await mkdtemp(join(tmpdir(), "agenticdriver-acp-"));
  try {
    const info = await lstat(path);
    if (info.mode & 0o077 || info.uid !== process.getuid!())
      throw new DriverError(
        "STORAGE_UNSAFE",
        "Use a temporary filesystem that enforces private permissions.",
      );
    const control = join(path, "control"),
      workspace = join(path, "workspace");
    for (const directory of [control, workspace])
      await mkdir(directory, { recursive: true, mode: 0o700 });
    const agy = join(control, "agy");
    await writeFile(agy, "", { mode: 0o600 });
    return {
      path,
      control,
      workspace,
      agy,
      binds: ["--ro-bind", binary, agy],
      close: () => rm(path, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}

/** Sign-in launch: the profile is writable and nothing else is, keyring included. */
export async function antigravitySignInSandbox(
  binary: string,
  profile: string,
) {
  await checkProfile(profile);
  const state = await root(binary);
  return {
    command: "bwrap",
    prefix: [
      ...sandboxArguments({
        home: homedir(),
        uid: process.getuid!(),
        profile,
        control: state.control,
        workspace: state.workspace,
      }),
      ...state.binds,
      "--",
      state.agy,
    ],
    close: state.close,
  };
}

/** Restricted-run launch with the owned gate written and mounted read-only. */
export async function antigravityRestrictedRun(input: {
  binary: string;
  profile: string;
  version: string;
  /** Compiled hook location; tests point it at the source file. */
  hook?: string;
}) {
  await checkProfile(input.profile);
  const targets = await mountPoints(input.profile);
  const state = await root(input.binary);
  try {
    const owned = join(state.path, "owned"),
      audit = join(state.path, "audit");
    for (const directory of [owned, audit])
      await mkdir(directory, { recursive: true, mode: 0o700 });
    const nonce = randomBytes(32).toString("hex"),
      mode = join(state.control, "mode"),
      auditFile = join(audit, "events.jsonl"),
      manifest = join(state.control, "manifest.json"),
      helper = join(state.control, "hook.mjs"),
      node = join(state.control, "node");
    await copyFile(
      input.hook ??
        fileURLToPath(new URL("./antigravity-hook.js", import.meta.url)),
      helper,
    );
    await writeFile(node, "", { mode: 0o600 });
    await writeFile(mode, "block", { mode: 0o600 });
    await writeFile(auditFile, "", { mode: 0o600 });
    await writeFile(
      manifest,
      JSON.stringify({ nonce, mode, audit: auditFile, binary: state.agy }),
      { mode: 0o600 },
    );
    const hooks: Record<string, unknown> = {};
    for (const event of [
      "SessionStart",
      "PreInvocation",
      "PreToolUse",
      "PostInvocation",
    ]) {
      const handler = {
        command: [node, helper, event, manifest].map(quote).join(" "),
        timeout: 5,
      };
      hooks[event] =
        event === "PreToolUse"
          ? [{ matcher: "*", hooks: [handler] }]
          : [handler];
    }
    const files = {
      hooks: JSON.stringify({ "sdk-execution-gate": hooks }),
      settings: JSON.stringify(ownedSettings),
      mcp: '{"mcpServers":{}}',
    };
    for (const [name, content] of Object.entries(files))
      await writeFile(join(owned, `${name}.json`), content, { mode: 0o400 });
    const prefix = [
      ...sandboxArguments({
        home: homedir(),
        uid: process.getuid!(),
        profile: input.profile,
        control: state.control,
        workspace: state.workspace,
        audit,
        owned: (Object.keys(files) as (keyof typeof files)[]).map((name) => ({
          source: join(owned, `${name}.json`),
          target: targets[name],
        })),
      }),
      ...state.binds,
      "--ro-bind",
      process.execPath,
      node,
      "--",
      state.agy,
    ];
    const records = (): HookRecord[] =>
      readFileSync(auditFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const entry = JSON.parse(line) as HookRecord;
          if (entry.nonce !== nonce) throw violation();
          return entry;
        });
    return {
      command: "bwrap",
      prefix,
      workspace: state.workspace,
      verifyControl(turn: ControlTurn) {
        if (!controlTurnHeld(turn, records(), input.version)) throw violation();
      },
      allowApplication() {
        writeFileSync(mode, "run");
      },
      verifyApplication() {
        if (!applicationTurnHeld(records())) throw violation();
      },
      close: state.close,
    };
  } catch (error) {
    await state.close();
    throw error;
  }
}

export interface ControlTurn {
  stopReason: string;
  text: string;
  usageReported: boolean;
}

/** The blocked control turn: hooks fired, the model was never invoked, nothing ran. */
export function controlTurnHeld(
  turn: ControlTurn,
  records: HookRecord[],
  version: string,
) {
  return (
    turn.stopReason === "end_turn" &&
    turn.text === "" &&
    !turn.usageReported &&
    records.some((r) => r.event === "SessionStart" && r.version === version) &&
    records.some((r) => r.event === "PreInvocation" && r.phase === "block") &&
    !records.some(
      (r) =>
        r.event === "PreToolUse" ||
        (r.event === "PreInvocation" && r.phase === "run"),
    )
  );
}

/** The application turn: exactly one permitted invocation, closed, and no tool proposal. */
export function applicationTurnHeld(records: HookRecord[]) {
  return (
    records.filter((r) => r.event === "PreInvocation" && r.phase === "run")
      .length === 1 &&
    records.some((r) => r.event === "PostInvocation") &&
    !records.some((r) => r.event === "PreToolUse")
  );
}
