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

It is still **input to the model from the host's owner**. A careless or hostile skill can
make the agent do bad work in the run's folder, so read a skill before you add it.

## The folder

hashstack can write it, but any folder in this format works.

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
{ "formatVersion": 1, "current": "2026-12-22-a1b2c3" }
```

`manifest.json` describes that version:

```json
{
  "formatVersion": 1,
  "profile": "Logo design",
  "files": [
    {
      "path": "rules/AGENTS.md",
      "sha256": "…64 lowercase hex characters…",
      "executable": false
    },
    {
      "path": "skills/logo-design/SKILL.md",
      "sha256": "…",
      "executable": false
    },
    {
      "path": "skills/logo-design/scripts/check.py",
      "sha256": "…",
      "executable": true
    }
  ],
  "leftOut": [
    { "name": "code-review", "reason": "Turned off in this profile." }
  ],
  "plugins": ["figma"],
  "apps": ["notion"]
}
```

| Field                 |          | Rule                                                                     |
| --------------------- | -------- | ------------------------------------------------------------------------ |
| `formatVersion`       | required | exactly `1`, in both files                                               |
| `current`             | required | letters, digits, `.`, `_`, `-`; starts with a letter or digit; up to 128 |
| `profile`             | required | display name, 1 to 100 characters on one line                            |
| `files`               | required | **every** file of the version except `manifest.json`, each once          |
| `files[].path`        | required | relative, `/` between parts, no `.`, `..` or empty part, no `\`          |
| `files[].sha256`      | required | SHA-256 of the file's bytes                                              |
| `files[].executable`  | required | whether the owner's execute bit is set                                   |
| `leftOut[]`           | optional | `name` and `reason`, shown to the host's owner                           |
| `plugins[]`, `apps[]` | optional | names; never loaded, shown as left out                                   |

Other fields, such as `sources`, are allowed and ignored. So are other files and folders
beside `hashstack.json` and in `versions/`; inside the current version every file counts.

- A skill's folder name is its name: letters, digits, `.`, `_`, `-`, up to 64. `skills/`
  holds nothing but such folders, each with a `SKILL.md`.
- `SKILL.md` starts with YAML between two `---` lines, with a `description` of 1 to 4,096
  characters.
- Limits: 2,000 files, 32 MiB in total, 100 skills, and 100,000 bytes for a rules file.

**To change a profile**, write a complete new folder in `versions/`, then replace
`hashstack.json` with one rename. Never change a version in place. Keep the previous version
for a while: a run that is copying it when it disappears starts again once with the new one.

## What is checked

For each run the host copies the current version to a private folder, checks the copy
against its manifest, and uses only the copy. A later change does not reach a run that has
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
