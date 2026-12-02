---
name: ocw
description: >-
  Open Code War CLI — set the user's public coding-leaderboard profile (nickname, bio, role,
  company, city, links, side projects), check their rank/status, run battles, link a Google
  account, toggle tracking or the session briefing. Use when the user types `$ocw ...` or asks
  about Open Code War / OCW / opencodewar.dev (e.g. "내 OCW 순위", "OCW 닉네임 바꿔줘",
  "교전 만들어줘", "what's my opencodewar rank").
---

# Open Code War (`ocw`)

This is the Codex counterpart of Claude Code's `/ocw` slash command. Everything is done by one
bundled Node script; do not reimplement it, call its API yourself, or edit
`~/.open-code-war/config.json` by hand.

## How to run

The script lives two folders above this `SKILL.md`, in the plugin's `scripts/` folder:

```sh
node "<folder of this SKILL.md>/../../scripts/ocw-cli.mjs" "<arguments>"
```

- Pass all arguments as **one quoted string** (URLs with `?`, `&`, `#`, spaces and Korean text
  must not be split by the shell). With no arguments it runs `status`.
- The script needs **network access** (`https://opencodewar.dev`) and writes
  `~/.open-code-war/config.json`. If the sandbox blocks either, rerun the same command with
  escalated permissions and say why ("Open Code War CLI needs network access").
- Show the script's stdout to the user **as is**, without summarising or translating it. When the
  output mentions `/ocw <command>`, that is the same as `$ocw <command>` here.

## Commands

| Arguments | Effect |
|---|---|
| `status` (default) · `whoami` | Profile and today's rank |
| `help` | Full command list |
| `nickname <name>` | Register / change the public nickname |
| `bio <text>` · `role <title>` · `company <name>` · `city <city>` | Profile text (no value = clear) |
| `link <website\|blog\|github\|x\|linkedin> <url>` | Profile link (no url = clear) |
| `project add <name> :: <description> :: <url>` | Add a side project (max 10) |
| `project list` · `project main <n\|name>` · `project submarine <n\|name>` | List · set main · toggle hidden name |
| `project link <name>` · `project unlink` | Attribute prompts in the **current folder** to a project |
| `project auto on\|off` | Opt-in: count unlinked folders by folder name |
| `project remove <n\|name>` · `project clear` | Remove one · remove all projects |
| `battle new <name> <24h..7d>` · `battle join <code>` · `battle status [code]` · `battle leave <code>` | Battles (max 10 people) |
| `signup` (alias `login`) | Prints a Google sign-in URL; the next `ocw` run picks up the result |
| `email public\|private` | Show / hide the linked email on the profile |
| `brief on\|off` | Session-start briefing line |
| `enable` · `disable` | Turn prompt counting on / off |
| `random` | A random public profile |
| `delete` | Clear profile fields (keeps nickname, rank, usage) |
| `delete all` | **Permanently** delete everything, including usage history |

## Rules

- Read-only commands (`status`, `help`, `list`, `battle status`, `random`) can be run whenever the
  user asks about their Open Code War state.
- Run a command that changes the public profile or tracking (`nickname`, profile fields, `link`,
  `project …`, `battle new|join|leave`, `email`, `enable`, `disable`, `delete`) only when the user
  asked for that change, with the values they gave. Don't invent profile text.
- `delete all` cannot be undone: run it only after the user explicitly confirms permanent deletion
  in this conversation.
- Prompt **content** is never sent by this tool or by the plugin's hooks; only character counts.
