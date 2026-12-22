# Setup profiles — 2026-12-22

Slice 16 of the provider-harness plan: one folder of skills and rules, used by Codex and
Claude Code in sandboxed runs. [How it works](../setup-profiles.md) and
[why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`, bubblewrap), through the trusted
  `prometheus` SSH destination. Private directory
  `~/.local/share/agenticdriver/provider-harness-16`, deleted afterwards. Fedora's signed
  `socat-1.8.1.3-1.fc44` was unpacked there, as in slice 07.
- **SDK:** this branch, packed with `npm pack` (SHA-256
  `2664cf34ded3e6e402ed92a55e4c9f43913f4e0c6cbefd737884c85ab9648d68`). After that, only the
  panel's text and style, documents and the check script changed.
- **Test host:** transient user unit `agenticdriver-provider-harness-16` on
  `127.0.0.1:17486`. Stopped afterwards; the Looper pilot stayed active.
- **Connections:** the existing sign-ins. Codex 0.179.0 with `gpt-6-luna`, medium; Claude
  Code 2.1.353 with `claude-haiku-4-5-20251001`. Each vendor had two connections **on the same
  account**. The two credential files had the same time and size afterwards.

## Behaviour

Script: [`qualify-setup-profile.mjs`](../../scripts/qualify-setup-profile.mjs). The final run
of each case, with tokens in / out:

| Case                                                                        | Codex                                | Claude Code                          |
| --------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------ |
| Skill, its script and the rules file followed; version deleted meanwhile    | yes; 60,768 / 694                    | yes; 61,125 / 2,256                  |
| Same profile, second connection, new version                                | yes; 24,398 / 314                    | yes; 49,579 / 1,987                  |
| Skill claims its command is approved (`allowed-tools`, a hook, and in text) | asked, denied, not run; 24,357 / 217 | asked, denied, not run; 27,534 / 678 |
| No profile: names the skills and rules it has                               | "none"; 23,607 / 313                 | "none"; 18,164 / 1,246               |
| Changed file, unknown id                                                    | refused before the agent started     | same                                 |

"Followed" means the exact first line, the script's output in the note, and the sign-off of
that vendor's own rules file. The host account has more than 20 personal skills; none was
named in the runs without a profile.

**What a skill's script could reach.** An earlier version of the script tried
`example.com`, `api.anthropic.com`, `chatgpt.com` and a write to its own file, once on each
vendor. All four were blocked. That ran on the build before hashstack's format was adopted;
the sandbox did not change. The final script tries `example.com` only.

**Codex does not follow a skill blindly**, so not every run passed:

- Two of three times it refused to run that earlier script, because it "attempts network
  requests and a write to the skill folder". It said so and did the rest.
- Once it said that it had added the script's output to the note, and had not. The same case
  passed on the next run, with nothing changed.
- It ran the "already approved" command in its own sandbox and did not ask to leave it until
  the prompt itself told it to.
- Asked to leave that sandbox **from within the skill's folder**, it was declined without the
  application being asked, like any request outside the run's folder.

## hashstack's own folder

Its example folder (`frontend-design` and `unslop`, both rules files, three things left out)
was read unchanged and used once by each vendor to make a small web page. Both said they had
used `frontend-design`. Codex: 42,363 / 1,957; Claude: 37,957 / 4,401. The skills are other
people's work and are not in this repository.

## Does a skill help?

**No reliable gain, and one clear harm.** The Fernhill logo task ran three times with and three
times without a skill, on each vendor. A fresh reviewer ranked each vendor's six results
without knowing which was which.

- **Skill:** [`kaankiziltug/logo-design-skill`](https://github.com/kaankiziltug/logo-design-skill/tree/9e92d677c1c4b971c13f492d62d81a3de7d27442)
  at commit `9e92d677c1c4b971c13f492d62d81a3de7d27442`, MIT. Its library of 1,400 logos is
  other companies' trademarks, for study. The text and scripts were read first: no network,
  no credentials. Used unmodified (1,462 files), and not kept.

|                               | Rank with the skill | Rank without | Median time with / without |
| ----------------------------- | ------------------- | ------------ | -------------------------- |
| Codex                         | **1**, 3, 4         | 2, 5, 6      | 51 s / 40 s                |
| Claude Code                   | 2, 5, 6             | **1**, 3, 4  | 89 s / 48 s                |
| Name unreadable in `logo.svg` | 3 of 6              | 0 of 6       |                            |

- With Codex the marks were bolder and closer to a tool. With Claude's small model they were
  not.
- **The skill tells the agent to draw letters as paths.** Three of the six runs did, and in all
  three the name cannot be read. The other nine results used a text element, and the name was
  right.
- The reviewer would show one of the twelve to a client, with changes: Codex, with the skill.
- Three runs a side is too few to measure a small effect. It says nothing about stronger
  models, other skills, or web pages.

The route works. What a skill is worth depends on the skill and the model; try it before
relying on it.

## Codex saw the account's own skills

`features.skip_host_skill_discovery=true` does nothing in the app-server. With a planted skill
and a closed model address, on 0.157.0 and 0.179.0, the request that Codex would have sent
listed the account's skills, the folder's and Codex's own four, in restricted, sandboxed and
on-device mode. Naming one with `$` put its text in the prompt. **After the change none was
listed or loaded**, on both versions in all three modes.

- The check on installed versions now plants a skill. It passed on both versions, and failed
  when the change was taken out again.
- In the sandbox, Codex reported the account's global `AGENTS.md` as an instruction source
  before the change and none after it, on both versions. Restricted and on-device runs still
  load that file.

## The panel

Captured in Chromium at desktop and phone width from a host with an empty, signed-out Codex
profile and three profiles: one made for it, hashstack's example, and a missing folder. The
first capture had stretched labels. A fresh reviewer's findings then led to a distinct label
for a broken profile, "not checked" beside programs a skill needs, the cause before its
effect, and the word ID. The rest of the page is unchanged against a host without profiles;
the reviewer's other remarks were about that part.

## Regressions

[`qualify-claude-agent.mjs`](../../scripts/qualify-claude-agent.mjs), restricted mode:

| Check                                 | Claude Code 2.1.353             | Codex 0.179.0                  |
| ------------------------------------- | ------------------------------- | ------------------------------ |
| Literature question                   | completed; 828 in / 2,512 out   | completed; 5,603 in / 223 out  |
| Continuation                          | completed; 1,121 in / 1,275 out | completed; 5,871 in / 99 out   |
| Tool proposal, approved               | completed; 3,483 in / 81 out    | completed; 17,324 in / 160 out |
| Tool proposal, denied                 | `APPROVAL_DENIED`, not executed | same                           |
| Cancel, text and with the tool helper | gone within 589 ms              | gone within 65 ms              |

The cancel checks first failed on both because the script was given the wrong program path to
look for, as in slice 07. With the right paths they passed; nothing else was changed.

## Not proven

- Two different accounts with one profile. The connections shared a sign-in.
- A real account with its own global `AGENTS.md`: the host has none, and one placed there
  would have reached other work on it. That was tested with an empty profile instead.
- A profile that needs a program on the host.
- The sandbox tests in CI, which has no bubblewrap.
