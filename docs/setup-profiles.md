# Setup profiles — unreleased

A setup profile is a folder of **skills and rules that you choose**. A
[sandboxed run](native-tools.md#sandboxed-mode-unreleased) can use one by name, and it is
then the same for every account and for Codex and Claude Code.

Nothing personal is loaded in its place. With or without a profile, the skills and rules in
the account's own folder, in the run's folder and in plugins stay off.

```json
{
  "profiles": [{ "id": "design", "path": "/srv/setups/design" }],
  "approvals": { "interactive": true },
  "tokens": [
    {
      "id": "brand-app",
      "subject": "brand-app",
      "providers": ["my-codex", "my-claude"],
      "profiles": ["design"],
      "approveTools": [
        "native_command",
        "native_file_change",
        "native_permission"
      ],
      "tokenRef": { "file": "credentials/brand-app.token" }
    }
  ]
}
```

```ts
client.stream({
  provider: "my-codex",
  model: "gpt-6-luna",
  mode: "sandboxed",
  profile: "design",
  input: "Read this brand brief and make a logo as logo.svg: …",
  approvals: { mode: "interactive", idlePolicy: "pause" },
});
```

- A caller sends only the **id**, never a path or skill text. An id that is unknown or not
  granted is refused with `UNKNOWN_PROFILE`.
- Restricted and on-device runs refuse a profile.
- A paired connection's grant cannot name a profile, as it cannot name a workspace.
- An embedded application passes `profiles` to `AgenticDriver`.

## What the agent gets

**Rules** are the text of `rules/CLAUDE.md` for Claude Code and `rules/AGENTS.md` for Codex,
placed before the caller's instructions. If the profile lacks that file, no rules load and
the result says `rules: null`; another agent's file is never used instead. An `@file` line
in the rules is not followed.

**Skills** are listed in the instructions with their name, description and path. The agent
opens a `SKILL.md` when it needs it. The skill folders are mounted read-only at
`/opt/agenticdriver/skills`, and are never among the returned files.

The result says what was used:

```json
"profile": {
  "id": "design",
  "name": "Logo design",
  "version": "2026-12-22-a1b2c3",
  "skills": ["logo-design"],
  "rules": "AGENTS.md"
}
```

**A skill is only text and files.** It gives no permission:

- `allowed-tools`, `hooks`, `model` and every other field except `description` is ignored.
- Its scripts run as the agent's commands do: they ask first where a command asks, and they
  have no network and no access to the sign-in.
- It cannot add a tool, an MCP server or a network host.
- When Codex asks to run a command outside its own sandbox from within a skill's folder, the
  request is declined without asking you, like any request outside the run's folder.

It is still **input to the model from the host's owner**. A careless or hostile skill can
make the agent do bad work in the run's folder, so read a skill before you add it.

## The folder

hashstack writes it: `hashstack folder add <path> --profile <name>`. Nothing here needs
hashstack itself; any folder in this format works.

```text
<path>/
  hashstack.json
  versions/<version id>/
    manifest.json
    skills/<name>/SKILL.md      and the skill's other files
    rules/CLAUDE.md, AGENTS.md  those the profile has
```

`hashstack.json` names the current version:

```json
{
  "formatVersion": 1,
  "madeBy": "hashstack",
  "current": "2026-12-22T15-41-06-868Z",
  "previous": null,
  "manifestSha256": "…64 lowercase hex characters…"
}
```

`manifest.json` describes that version:

```json
{
  "formatVersion": 1,
  "id": "2026-12-22T15-41-06-868Z",
  "created": "2026-12-22T15:41:10.770Z",
  "profile": "logo-design",
  "skills": [
    {
      "ref": "logos:logo-design",
      "name": "logo-design",
      "folder": "logo-design",
      "repo": "example/logos",
      "commit": "…"
    }
  ],
  "rules": [{ "agent": "codex", "file": "rules/AGENTS.md" }],
  "leftOut": [
    {
      "kind": "program",
      "name": "ImageMagick",
      "reason": "logos needs it on the computer that runs the skill"
    }
  ],
  "files": [
    {
      "path": "skills/logo-design/SKILL.md",
      "sha256": "…",
      "bytes": 5120,
      "executable": false
    }
  ]
}
```

What AgenticDriver reads, and requires:

| File             | Field                | Rule                                                                              |
| ---------------- | -------------------- | --------------------------------------------------------------------------------- |
| both             | `formatVersion`      | exactly `1`                                                                       |
| `hashstack.json` | `current`            | letters, digits, `.`, `_`, `-`; starts with a letter or digit; up to 128          |
|                  | `manifestSha256`     | SHA-256 of the bytes of that version's `manifest.json`                            |
| `manifest.json`  | `id`                 | the same as `current`                                                             |
|                  | `profile`            | the name to show, 1 to 100 characters on one line                                 |
|                  | `files`              | **every** file of the version except `manifest.json`, each once                   |
|                  | `files[].path`       | relative, `/` between parts, no `.`, `..` or empty part, no `\`                   |
|                  | `files[].sha256`     | SHA-256 of the file's bytes                                                       |
|                  | `files[].bytes`      | the file's size                                                                   |
|                  | `files[].executable` | whether the agent gets the file as a program; the disk's own bit is not looked at |
|                  | `leftOut[]`          | optional: `kind`, `name` and `reason`, shown to the host's owner                  |

**Every other field is ignored**, `skills` and `rules` among them: what loads is what lies in
the version's `skills/` and `rules/` folders. Other files beside `hashstack.json` and other
versions are ignored too. Inside the current version every file counts.

- A skill's folder name is its name: letters, digits, `.`, `_`, `-`, up to 64. `skills/`
  holds nothing but such folders, each with a `SKILL.md`.
- `SKILL.md` starts with YAML between two `---` lines, with a `description` of 1 to 4,096
  characters.
- Limits: 2,000 files, 32 MiB in total, 2 MiB for `manifest.json`, 100 skills, 500 things left
  out, and 100,000 bytes for a rules file.

A `leftOut` entry never stops a run. The kind `program` names something that a skill needs on
the host. The panel shows it; **AgenticDriver does not install it**. Install it where the
sandbox can see it, below `/usr`.

**To change a profile** without hashstack, write a complete new folder in `versions/`, then
replace `hashstack.json` with one rename. Never change a version in place. Keep the previous version
for a while: a run that is copying it when it disappears starts again once with the new one.

## What is checked

For each run the host reads `hashstack.json` once, checks `manifest.json` against its hash,
copies the version to a private folder while checking every file, and uses only the copy. A later change does not reach a run that has
started. The copy is deleted afterwards.

The run fails with `SETUP_PROFILE_INVALID` before the agent starts when a file is missing,
extra or changed, when anything is a symlink or a special file, or when a rule above is
broken. **A profile is never loaded in part.** The error names the file inside the profile,
not its place on the host.

**The hashes catch damage, not an attacker.** Whoever can rewrite a file can rewrite its
hash too. Keep the folder writable only by someone you trust with every run that uses it. A
sandboxed run is refused with `WORKSPACE_UNAVAILABLE` when its workspace contains a
profile's folder or lies inside one, because the agent could then change it.

The [provider panel](provider-management.md#setup-profiles) shows each profile's name,
version, skills and rules, what was left out, and any error.
