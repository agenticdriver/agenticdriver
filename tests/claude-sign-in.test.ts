import assert from "node:assert/strict";
import test from "node:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DriverError } from "../src/errors.js";
import type { ManagementSnapshot } from "../src/management-types.js";
import { providerSetup } from "../src/provider-setup.js";
import {
  claudeSignInMethods,
  claudeSignInOrigins,
} from "../src/providers/claude-sign-in.js";
import { relayTerminalLogin } from "../src/providers/terminal-login.js";
import type { SetupMethod } from "../src/setup-types.js";

// A generic program with the shape of `claude auth login` (docs/validation): it prints
// a link, then an unterminated prompt, and reads lines until it accepts one.
const loginChild = String.raw`
console.log("Release notes: https://example.org/notes");
console.log(process.argv[1]);
process.stdout.write("Paste code here if prompted > ");
let buffer = "";
process.stdin.on("data", (data) => {
  buffer += data;
  for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
    if (buffer.slice(0, end) === "accepted-code") process.exit(0);
    console.error("Invalid code. Please make sure the full code was copied.");
  }
});
process.stdin.on("end", () => process.exit(1));
`;
const link =
  "https://claude.ai/oauth/authorize?client_id=example&state=example";
const login = (printed: string) => ({
  command: process.execPath,
  args: ["-e", loginChild, printed],
  env: { PATH: process.env.PATH },
  origins: claudeSignInOrigins,
  codeRejected: /^Invalid code\b/,
});
async function relay(printed: string, code: string) {
  const urls: string[] = [];
  let requests = 0;
  await relayTerminalLogin(login(printed), {
    signal: AbortSignal.timeout(5000),
    interaction(value) {
      if (value.type === "browser-code") urls.push(value.url);
    },
    async code() {
      requests++;
      return code;
    },
  });
  return { urls, requests };
}
const code = (expected: string) => (error: unknown) =>
  error instanceof DriverError && error.code === expected;

test("Claude's link is read from its own line, a shared line or a terminal hyperlink", async () => {
  for (const printed of [
    link,
    `If the browser didn't open, visit: ${link}`,
    `visit: \u001b]8;;${link}\u0007${link}\u001b]8;;\u0007`,
  ])
    assert.deepEqual(await relay(printed, "accepted-code"), {
      urls: [link],
      requests: 1,
    });
});

test("only Claude and Anthropic HTTPS origins are ever shown", async () => {
  for (const method of claudeSignInMethods)
    for (const origin of method.browserOrigins!)
      assert.match(
        origin,
        /^https:\/\/(claude\.ai|(platform\.)?claude\.com|console\.anthropic\.com)$/,
      );
  for (const printed of [
    "https://claude.ai.attacker.example.net/oauth/authorize",
    "http://claude.ai/oauth/authorize",
    "https://user:pass@claude.ai/oauth/authorize",
  ]) {
    let shown = false;
    const abort = new AbortController();
    const waiting = relayTerminalLogin(login(printed), {
      signal: abort.signal,
      interaction() {
        shown = true;
      },
      code: () => Promise.resolve("accepted-code"),
    });
    setTimeout(() => abort.abort(), 300);
    await assert.rejects(waiting, code("CANCELLED"));
    assert.equal(shown, false, printed);
  }
});

test("a refused code ends the attempt instead of waiting for another", async () => {
  await assert.rejects(relay(link, "truncated"), (error: unknown) => {
    assert.ok(code("SETUP_SIGN_IN_FAILED")(error));
    assert.equal(String(error).includes("truncated"), false);
    return true;
  });
});

async function host(methods: readonly SetupMethod[]) {
  const directory = await mkdtemp(join(tmpdir(), "driver-claude-setup-"));
  await chmod(directory, 0o700);
  const snapshot = (): ManagementSnapshot => ({
    version: 1,
    revision: "a".repeat(64),
    providers: [{ kind: "claude-code", id: "claude-code" }],
    supportedKinds: ["claude-code"],
  });
  const setup = await providerSetup({
    directory,
    snapshot,
    async configure() {
      throw new Error("Nothing is accepted in these tests.");
    },
    methods,
  });
  const accounts = join(directory, "provider-accounts");
  const existing = join(accounts, "claude-code-existing");
  await mkdir(existing, { mode: 0o700 });
  await writeFile(join(existing, "marker"), "kept");
  return {
    setup,
    accounts,
    start: (method: string, id = "claude-work") =>
      setup.request(
        {
          action: "start",
          revision: "a".repeat(64),
          method,
          provider: { kind: "claude-code", id, accountId: id },
        },
        "owner",
      ),
    async until(id: string, phase: string) {
      for (let i = 0; i < 250; i++) {
        const attempt = (await setup.request({ action: "status", id }, "owner"))
          .attempts[0]!;
        if (attempt.phase === phase) return attempt;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`The attempt never became ${phase}.`);
    },
    async close() {
      await setup.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("cancelling stops the login and removes only the new profile", async () => {
  let ended = false;
  const h = await host([
    {
      ...claudeSignInMethods[0]!,
      async signIn(context) {
        await writeFile(join(context.accountDirectory, "partial"), "");
        await relayTerminalLogin(login(link), context).finally(() => {
          ended = true;
        });
        return { email: null, plan: "unused" };
      },
    },
  ]);
  try {
    const id = (await h.start("claude-subscription")).attempts[0]!.id;
    const waiting = await h.until(id, "waiting");
    assert.deepEqual(waiting.interaction, { type: "browser-code", url: link });
    assert.equal((await readdir(h.accounts)).length, 2);
    await h.setup.request({ action: "cancel", id }, "owner");
    assert.equal(ended, true);
    assert.deepEqual(await readdir(h.accounts), ["claude-code-existing"]);
    assert.deepEqual(await readdir(join(h.accounts, "claude-code-existing")), [
      "marker",
    ]);
    await assert.rejects(
      h.start("claude-subscription", "claude-code"),
      code("SETUP_NEW_INSTANCE_REQUIRED"),
    );
  } finally {
    await h.close();
  }
});

test("Claude methods refuse another provider kind and a profile that is not new", async () => {
  const h = await host(claudeSignInMethods);
  const used = await mkdtemp(join(tmpdir(), "driver-claude-used-"));
  try {
    await assert.rejects(
      h.setup.request(
        {
          action: "start",
          revision: "a".repeat(64),
          method: "claude-subscription",
          provider: { kind: "codex", id: "codex-work", accountId: "work" },
        },
        "owner",
      ),
      code("SETUP_METHOD_UNSUPPORTED"),
    );
    await writeFile(join(used, "settings.json"), "{}");
    if (process.platform === "linux" && process.arch === "x64")
      await assert.rejects(
        claudeSignInMethods[0]!.signIn({
          binary: "/no-native-process-can-start",
          accountDirectory: used,
          signal: AbortSignal.timeout(5000),
          interaction() {},
          code: () => Promise.resolve("unused"),
          verifying() {},
        }),
        code("SETUP_PROFILE_UNSAFE"),
      );
  } finally {
    await h.close();
    await rm(used, { recursive: true, force: true });
  }
});
