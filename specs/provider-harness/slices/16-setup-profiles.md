# 16 — Setup profiles: shared skills and rules for sandboxed runs

## Contract unlocked
A run can use a named set of skills and rules, the same for every account and for Codex
and Claude. Needs 07, 14.

## Why
Each account has its own private folder, so personal skills and rules differ per account.
AgenticDriver therefore turns them off in every mode. The user wants chosen setups, managed by hashstack, that stay the same
when switching accounts (2026-12-22).

## The folder (hashstack's format 1)
```
<path>/
  hashstack.json          formatVersion, current version id, manifestSha256; replaced last, in one rename
  versions/<id>/
    skills/<name>/SKILL.md, plus the skill's other files
    rules/CLAUDE.md, AGENTS.md, GEMINI.md   (those the profile has)
    manifest.json         formatVersion, id, profile, skills, rules, files, leftOut
```
Nothing requires hashstack itself: any folder in this format works. It may contain other
files. hashstack owns the format; [setup profiles](../../../docs/setup-profiles.md) says what
our reader requires of it. As its author asked:
- Check `manifestSha256` before trusting `manifest.json`.
- Set the execute bit on the copy from the manifest; never compare it with the disk.
- Ignore unknown fields within format 1; refuse only an unknown `formatVersion`. A file inside
  the version that the manifest does not list is still refused.
- `leftOut[].kind` is `skill`, `manual`, `program`, `connector`, `plugin` or `import`. A
  `program` is something a skill needs on the host: show it, never install it or fail the run.

## Seam
- Host config `profiles: [{ id, path }]`; a caller's grant lists profile ids; `RunRequest.profile`
  is an id. Callers never send a path or skill content.
- One owner, `src/setup-profile.ts`: read the pointer once, copy that version to a private
  per-run folder, verify the copy, then use only the copy. If the version disappears while
  copying, reread the pointer once.
- Refuse the run, before dispatch, on a missing, extra or changed file, a symlink or special
  file, a path outside the version, an unknown format version, or a size/count limit.
  Never load part of a profile. Hashes catch damage, not someone who can rewrite both files
  and manifest; the folder must be writable only by a trusted user. Say so in the docs.
- **Sandboxed mode only.** `restricted` and `device` refuse a profile. The copy is mounted
  read-only, and is never among the returned files.
- Rules: `CLAUDE.md` for Claude, `AGENTS.md` for Codex. If the profile lacks that file, no
  rules load and the run says so. No other file is substituted.
- Skills: the agent sees each skill's name and description and opens `SKILL.md` when needed.
  Use the vendor's own skill loading only if it can be limited to exactly this folder;
  otherwise list them in the instructions. Personal, project and plugin skills, hooks,
  memory and MCP servers stay off, and the existing inventory checks must still prove it.
- A skill grants nothing: `allowed-tools` and similar fields never skip an approval, and its
  scripts run in the same sandbox with the same network limits.
- The result names the profile, version id and skills made available.
- Host panel: each profile's name, version, skills, what was left out, and any error.

## Verification
- Seam tests for every refusal above, a version replaced during a run, and grants.
- Real runs on Prometheus, Codex and Claude: a skill with a distinctive harmless
  instruction and a script is followed; the same profile across two connections; a skill
  claiming to pre-approve commands does not; a profile-free run sees no skills.
- **Does it help?** The Fernhill logo brief with and without a design skill, several times
  each, compared without knowing which is which. Report it honestly if there is no gain.
- Restricted regressions. Four clients. Panel gate as in the README.
- Read hashstack's example folder unchanged.
