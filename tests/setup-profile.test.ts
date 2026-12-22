import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  AccessPolicySchema,
  ConnectionGrantSchema,
} from "../src/authorization.js";
import { AgenticDriver } from "../src/driver.js";
import { validateHostConfig } from "../src/host.js";
import { disabledSkills } from "../src/providers/codex-controls.js";
import { runProcess } from "../src/providers/cli-process.js";
import { codex } from "../src/providers/index.js";
import { openSandbox, removeFolder, SKILLS_PATH } from "../src/sandbox.js";
import { serve } from "../src/server.js";
import { SetupProfiles } from "../src/setup-profile.js";
import { sandboxMissing } from "./sandbox-host.js";

// Copies are made in the temporary directory; an own one shows whether any is left behind.
const temporary = mkdtempSync(join(tmpdir(), "ad-profile-"));
process.env.TMPDIR = temporary;
test.after(() => removeFolder(temporary));
const copies = async () =>
  (await readdir(temporary)).filter((name) =>
    name.startsWith("agenticdriver-run-"),
  );

const skill = (description: string, extra = "") =>
  `---\nname: logo-design\ndescription: ${description}\n${extra}---\n\n# Logo design\n\nStart from one idea.\n`;
const script = "#!/bin/sh\necho checked\n";
/**
 * A version as its writer sees it: path to text. The manifest calls scripts executable. The
 * disk never does, as on a drive that keeps no such bit.
 */
const version = {
  "skills/logo-design/SKILL.md": skill(
    ">-\n  Plan a logo\n  before drawing it.",
    "allowed-tools: Bash(*)\n",
  ),
  "skills/logo-design/scripts/check.sh": script,
  "rules/AGENTS.md": "Use British spelling. See @house-style.md.\n",
  "rules/GEMINI.md": "For Gemini.\n",
};
const leftOut = [
  {
    kind: "program",
    name: "ImageMagick",
    reason: "logo-design needs it on the computer that runs the skill",
  },
  { kind: "later", name: "figma", reason: "Not included." },
];
const sha256 = (data: string) =>
  createHash("sha256").update(data).digest("hex");

async function folder(t: TestContext) {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "agenticdriver-profile-")),
  );
  t.after(() => removeFolder(path));
  return path;
}
/** Write a version and its manifest, without making it current. */
async function write(
  profile: string,
  id: string,
  files: Record<string, string> = version,
  extra: object = {},
) {
  const root = join(profile, "versions", id);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const manifest = {
    formatVersion: 1,
    id,
    created: "2026-12-22T15:41:10.770Z",
    profile: "Logo design",
    files: Object.entries(files).map(([path, text]) => ({
      path,
      sha256: sha256(text),
      bytes: Buffer.byteLength(text),
      executable: path.endsWith(".sh"),
    })),
    leftOut,
    addedLater: { any: "thing" },
    ...extra,
  };
  await writeFile(join(root, "manifest.json"), JSON.stringify(manifest));
  return root;
}
/** Make a version current as hashstack does: one rename. */
async function publish(profile: string, id: string, extra: object = {}) {
  const manifest = await readFile(
    join(profile, "versions", id, "manifest.json"),
    "utf8",
  ).catch(() => "");
  const next = join(profile, "hashstack.json.new");
  await writeFile(
    next,
    JSON.stringify({
      formatVersion: 1,
      madeBy: "hashstack",
      current: id,
      previous: null,
      manifestSha256: sha256(manifest),
      ...extra,
    }),
  );
  await rename(next, join(profile, "hashstack.json"));
}
async function profile(t: TestContext) {
  const path = join(await folder(t), "design");
  const root = await write(path, "v1");
  await publish(path, "v1");
  return { path, root, profiles: new SetupProfiles([{ id: "design", path }]) };
}

test("a profile gives each agent its own rules and the same skills", async (t) => {
  const { path, profiles } = await profile(t);
  // Anything beside the current version is not this host's business.
  await writeFile(join(path, "README.md"), "x");
  await mkdir(join(path, "versions", "broken"));
  await symlink("/etc", join(path, "versions", "link"));

  const forCodex = await profiles.open("design", "codex");
  t.after(forCodex.close);
  assert.deepEqual(forCodex.used, {
    id: "design",
    name: "Logo design",
    version: "v1",
    skills: ["logo-design"],
    rules: "AGENTS.md",
  });
  assert.match(forCodex.instructions, /Use British spelling\./);
  assert.ok(
    forCodex.instructions.includes(
      `- logo-design: Plan a logo before drawing it. (file: ${SKILLS_PATH}/logo-design/SKILL.md)`,
    ),
  );
  // Neither the grant that the skill claims nor its body is in the prompt.
  assert.doesNotMatch(forCodex.instructions, /allowed-tools|Bash|one idea/);

  const forClaude = await profiles.open("design", "claude-code");
  assert.equal(forClaude.used.rules, null, "AGENTS.md must not stand in");
  assert.doesNotMatch(forClaude.instructions, /Rules from|British|Gemini/);
  assert.match(forClaude.instructions, /- logo-design: /);
  const copy = dirname(forClaude.skills!);
  assert.equal((await stat(copy)).mode & 0o777, 0o700);
  await forClaude.close();
  await assert.rejects(stat(copy), { code: "ENOENT" });

  // The run keeps its copy when the profile changes.
  await writeFile(
    join(path, "versions/v1/skills/logo-design/scripts/check.sh"),
    "#!/bin/sh\necho changed\n",
  );
  const kept = join(forCodex.skills!, "logo-design/scripts/check.sh");
  assert.equal(await readFile(kept, "utf8"), script);
  assert.equal((await stat(kept)).mode & 0o777, 0o500);
});

test("a damaged or unknown profile is refused whole, naming the file", async (t) => {
  const { path, profiles } = await profile(t);
  const pristine = join(await folder(t), "pristine");
  await cp(path, pristine, { recursive: true });
  const v1 = join(path, "versions/v1");
  const manifest = JSON.parse(
    await readFile(join(v1, "manifest.json"), "utf8"),
  ) as { files: { path: string }[] };
  const rewrite = async (change: object) => {
    await writeFile(
      join(v1, "manifest.json"),
      JSON.stringify({ ...manifest, ...change }),
    );
    await publish(path, "v1");
  };
  const only = async (files: Record<string, string>, extra: object = {}) => {
    await removeFolder(v1);
    await write(path, "v1", files, extra);
    await publish(path, "v1");
  };
  const file = "skills/logo-design/SKILL.md";
  const remove = (name: string) => rename(join(v1, name), join(pristine, "x"));
  const refusals: [string, () => Promise<unknown>, RegExp][] = [
    ["missing file", () => remove("rules/GEMINI.md"), /GEMINI\.md" is missing/],
    [
      "extra file",
      () => writeFile(join(v1, "skills/logo-design/extra.md"), "x"),
      /extra\.md" is not in the manifest/,
    ],
    [
      "changed file",
      () => writeFile(join(v1, file), skill("Something else")),
      /SKILL\.md" was changed/,
    ],
    [
      "changed manifest",
      () =>
        writeFile(join(v1, "manifest.json"), JSON.stringify(manifest) + " "),
      /manifest\.json is not the one hashstack\.json names/,
    ],
    [
      "manifest of another version",
      () => rewrite({ id: "v2" }),
      /manifest\.json is for another version/,
    ],
    [
      "wrong size",
      () =>
        rewrite({
          files: manifest.files.map((entry) => ({ ...entry, bytes: 1 })),
        }),
      /was changed/,
    ],
    [
      "no manifest hash",
      () => publish(path, "v1", { manifestSha256: undefined }),
      /hashstack\.json does not match the format at manifestSha256/,
    ],
    [
      "link to a file",
      async () => {
        await remove("rules/GEMINI.md");
        await symlink("AGENTS.md", join(v1, "rules/GEMINI.md"));
      },
      /GEMINI\.md" is a link or a special file/,
    ],
    [
      "link to a folder",
      () => symlink("/etc", join(v1, "skills/etc")),
      /skills\/etc" is a link/,
    ],
    [
      "special file",
      async () => execFileSync("mkfifo", [join(v1, "rules/pipe")]),
      /pipe" is a link or a special file/,
    ],
    [
      "the version is a link",
      async () => {
        await rename(v1, join(path, "elsewhere"));
        await symlink("../elsewhere", v1);
      },
      /current version is missing or is not a folder/,
    ],
    [
      "the pointer is a link",
      async () => {
        await rename(join(path, "hashstack.json"), join(path, "real.json"));
        await symlink("real.json", join(path, "hashstack.json"));
      },
      /hashstack\.json is a link/,
    ],
    ["no version", () => publish(path, "v9"), /current version is missing/],
    ["no manifest", () => remove("manifest.json"), /manifest\.json is missing/],
    [
      "path outside the version",
      () => publish(path, "../v1"),
      /hashstack\.json does not match the format at current/,
    ],
    ...["../v2/x", "/etc/passwd", "a/./b", "a//b", "a\\b", "a/", "..", ""].map(
      (at): [string, () => Promise<unknown>, RegExp] => [
        `manifest path ${JSON.stringify(at)}`,
        () =>
          rewrite({
            files: [...manifest.files, { ...manifest.files[0], path: at }],
          }),
        /manifest\.json does not match the format at files\.4\.path/,
      ],
    ),
    [
      "a file listed twice",
      () => rewrite({ files: [...manifest.files, manifest.files[0]] }),
      /does not match the format at files/,
    ],
    [
      "unknown pointer format",
      () => publish(path, "v1", { formatVersion: 2 }),
      /hashstack\.json has a format version/,
    ],
    [
      "unknown manifest format",
      () => rewrite({ formatVersion: "1" }),
      /manifest\.json has a format version/,
    ],
    [
      "not JSON",
      () => writeFile(join(path, "hashstack.json"), "{"),
      /is not JSON/,
    ],
    [
      "a skill without SKILL.md",
      () => only({ "skills/logo-design/notes.md": "x" }),
      /SKILL\.md" is missing/,
    ],
    [
      "a file directly in skills",
      () => only({ "skills/README.md": "x" }),
      /README\.md" is not in a valid skill folder/,
    ],
    ["no description", () => only({ [file]: skill('""') }), /no usable descr/],
    ["no YAML", () => only({ [file]: "# Logo\n" }), /start with valid YAML/],
    [
      "bad YAML",
      () => only({ [file]: skill("a: b") }),
      /start with valid YAML/,
    ],
    [
      "too many files",
      () =>
        only(
          Object.fromEntries(
            Array.from({ length: 2001 }, (_, i) => [`assets/${i}`, ""]),
          ),
        ),
      /does not match the format at files/,
    ],
    [
      "too large",
      () => only({ "assets/a": "x".repeat(33 * 1024 ** 2) }),
      /assets\/a" is too large/,
    ],
    [
      "too many skills",
      () =>
        only(
          Object.fromEntries(
            Array.from({ length: 101 }, (_, i) => [
              `skills/s${i}/SKILL.md`,
              skill("x"),
            ]),
          ),
        ),
      /too many skills/,
    ],
    [
      "rules too large",
      () => only({ "rules/AGENTS.md": "x".repeat(100_001) }),
      /AGENTS\.md" is too large/,
    ],
  ];
  for (const [name, damage, message] of refusals) {
    await damage();
    const refused = await profiles.open("design", "codex").then(
      () => assert.fail(`${name}: accepted`),
      (error: { code: string; message: string }) => error,
    );
    assert.equal(refused.code, "SETUP_PROFILE_INVALID", name);
    assert.match(refused.message, message, name);
    assert.ok(!refused.message.includes(path), `${name}: names the host path`);
    const [status] = await profiles.inspect();
    assert.match(status!.error!, message, name);
    assert.deepEqual(await copies(), [], `${name}: left a copy`);
    await removeFolder(path);
    await cp(pristine, path, { recursive: true });
  }
  // Positive control: the restored profile is accepted.
  await (await profiles.open("design", "codex")).close();
});

test("a version replaced and removed while it is copied is read again once", async (t) => {
  const path = join(await folder(t), "design");
  const bulk = Object.fromEntries(
    Array.from({ length: 1900 }, (_, i) => [`bulk-one/${i}`, `${i}`]),
  );
  await write(path, "v1", { ...version, ...bulk });
  await write(path, "v2");
  await publish(path, "v1");
  const profiles = new SetupProfiles([{ id: "design", path }]);
  const opening = profiles.open("design", "codex");
  while (!(await copies()).length) await delay(1);
  await publish(path, "v2");
  await removeFolder(join(path, "versions/v1"));
  const opened = await opening;
  assert.equal(opened.used.version, "v2");
  assert.deepEqual((await readdir(dirname(opened.skills!))).sort(), [
    "rules",
    "skills",
  ]);
  await opened.close();
  assert.deepEqual(await copies(), []);
});

test("the skills are readable, runnable and read-only inside the sandbox", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const { profiles } = await profile(t);
  const opened = await profiles.open("design", "codex");
  t.after(opened.close);
  const base = await folder(t);
  for (const name of ["root", "account"]) await mkdir(join(base, name));
  const sandbox = await openSandbox({
    root: join(base, "root"),
    profile: join(base, "account"),
    skills: opened.skills,
    programs: [],
    env: {},
    hosts: [],
    signIn: { file: "none", hosts: [] },
  });
  try {
    const output = await runProcess(
      sandbox.command,
      [
        ...sandbox.prefix,
        "/bin/bash",
        "-c",
        `cd ${SKILLS_PATH}/logo-design
         grep -c 'one idea' SKILL.md; scripts/check.sh
         for path in SKILL.md new ../new; do (echo x > $path) 2>/dev/null && echo WROTE $path; done
         chmod u+w SKILL.md 2>/dev/null && echo CHMOD; ls /opt/agenticdriver`,
      ],
      { env: sandbox.env, signal: AbortSignal.timeout(20_000) },
    );
    assert.equal(output, "1\nchecked\nskills\n");
  } finally {
    await sandbox.close();
  }
});

const interactive = { mode: "interactive", idlePolicy: "pause" } as const;
const request = {
  provider: "codex",
  model: "gpt-6-luna",
  input: "Read brief.md and make a logo as logo.svg.",
  mode: "sandboxed" as const,
  profile: "design",
  approvals: interactive,
};
/** No executable exists at this path, so a run that passes every gate stops there. */
const driver = (
  path: string,
  options: Partial<ConstructorParameters<typeof AgenticDriver>[0]> = {},
) =>
  new AgenticDriver({
    providers: [codex({ binary: "/nonexistent/codex" })],
    profiles: [{ id: "design", path }],
    approvals: { interactive: true },
    ...options,
  });
const qualified = process.platform === "linux" && process.arch === "x64";

test("only a sandboxed run with a granted, sound profile reaches the agent", async (t) => {
  if (!qualified) return t.skip("Codex sandboxed mode needs Linux x64");
  const { path, root } = await profile(t);
  const host = driver(path);
  for (const mode of ["restricted", undefined, "device"] as const)
    assert.throws(
      () => host.validate({ ...request, mode, workspace: undefined }),
      {
        code: "INVALID_REQUEST",
      },
    );
  assert.throws(() => host.validate({ ...request, profile: "other" }), {
    code: "UNKNOWN_PROFILE",
  });
  assert.throws(
    () => host.validate({ ...request, profile: "../design" } as never),
    { code: "INVALID_REQUEST" },
  );
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const outcome = async (
    input: object = request,
    profiles: string[] | undefined = ["design"],
    from = host,
  ) => {
    try {
      for await (const event of from.stream(input as typeof request, {
        profiles,
        workspaces: ["brand"],
      }))
        if (event.type === "run.failed")
          return `${event.error.code} ${event.error.outcome ?? ""}`.trim();
    } catch (error) {
      return `refused ${(error as { code: string }).code}`;
    }
    return "completed";
  };
  assert.equal(await outcome(request, []), "refused UNKNOWN_PROFILE");
  // Positive control: past every gate, only the missing executable stops it.
  assert.equal(await outcome(), "CLI_UNAVAILABLE");

  // An agent that could write to the profile would decide what later runs are told.
  for (const workspace of [dirname(path), path, join(root, "skills")])
    for (const input of [request, { ...request, profile: undefined }])
      assert.equal(
        await outcome(
          { ...input, workspace: "brand" },
          undefined,
          driver(path, { workspaces: [{ id: "brand", path: workspace }] }),
        ),
        "refused WORKSPACE_UNAVAILABLE",
        workspace,
      );

  await writeFile(join(root, "rules/AGENTS.md"), "changed");
  assert.equal(await outcome(), "SETUP_PROFILE_INVALID");
});

test("a profile needs a grant from the host's own configuration", async (t) => {
  if (!qualified) return t.skip("Codex sandboxed mode needs Linux x64");
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const { path } = await profile(t);
  const token = (name: string) => `${name}-${"x".repeat(40)}`;
  const entry = (name: string, profiles?: string[]) => ({
    token: token(name),
    subject: name,
    providers: ["codex"],
    approveTools: ["native_command", "native_file_change", "native_permission"],
    profiles,
  });
  const running = await serve(driver(path), {
    port: 0,
    tokens: [entry("granted", ["design"]), entry("ungranted")],
  });
  t.after(() => running.close());
  const send = async (name: string) => {
    const response = await fetch(`${running.url}/v1/runs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token(name)}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(request),
    });
    const text = await response.text();
    return `${response.status} ${/"code":"([A-Z_]+)"/.exec(text)?.[1]}`;
  };
  assert.equal(await send("ungranted"), "400 UNKNOWN_PROFILE");
  assert.equal(await send("granted"), "200 CLI_UNAVAILABLE");

  const grant = { subject: "app", providers: ["codex"], profiles: ["design"] };
  assert.deepEqual(AccessPolicySchema.parse(grant).profiles, ["design"]);
  assert.equal("profiles" in ConnectionGrantSchema.parse(grant), false);
});

test("host configuration validates profile ids and token grants", () => {
  const base = {
    version: 1,
    providers: [{ kind: "codex", id: "codex" }],
    profiles: [{ id: "design", path: "setups/design" }],
    tokens: [
      {
        id: "app",
        subject: "app",
        tokenRef: { file: "app.token" },
        providers: ["codex"],
        profiles: ["design"],
      },
    ],
  };
  assert.equal(validateHostConfig(base).profiles?.[0]?.id, "design");
  for (const invalid of [
    { ...base, profiles: [...base.profiles, { id: "design", path: "x" }] },
    { ...base, tokens: [{ ...base.tokens[0], profiles: ["other"] }] },
    { ...base, profiles: [{ id: "../design", path: "x" }] },
  ])
    assert.throws(() => validateHostConfig(invalid), {
      code: "INVALID_CONFIG",
    });
});

test("the host's owner sees what each profile holds and leaves out", async (t) => {
  const { path } = await profile(t);
  const host = new AgenticDriver({
    providers: [],
    profiles: [
      { id: "design", path },
      { id: "gone", path: join(path, "absent") },
    ],
  });
  assert.deepEqual(await host.inspectSetupProfiles(), [
    {
      id: "design",
      name: "Logo design",
      version: "v1",
      skills: ["logo-design"],
      rules: ["AGENTS.md", "GEMINI.md"],
      leftOut,
    },
    { id: "gone", error: "hashstack.json is missing." },
  ]);
});

test("every skill Codex finds by itself is turned off by path", () => {
  assert.deepEqual(
    disabledSkills({
      data: [
        {
          cwd: "/srv/brand",
          errors: [],
          skills: [
            {
              name: "a",
              path: "/home/me/.codex/skills/a/SKILL.md",
              scope: "user",
            },
            {
              name: "b",
              path: "/srv/brand/.agents/skills/b/SKILL.md",
              scope: "repo",
            },
          ],
        },
      ],
    }),
    {
      "skills.config": [
        { path: "/home/me/.codex/skills/a/SKILL.md", enabled: false },
        { path: "/srv/brand/.agents/skills/b/SKILL.md", enabled: false },
      ],
    },
  );
  assert.throws(() => disabledSkills({ data: [{ skills: [{ name: "a" }] }] }));
});
