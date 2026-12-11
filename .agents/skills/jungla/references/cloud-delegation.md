# Delegating to the cloud (owner order, 2026-12-03)

Every heavy worker is a Claude Code cloud session (project rule CLOUD-FIRST-DELEGATION). Read once per session: the `claude-cloud` skill and `autonomous-delivery/references/cloud-execution.md`. This file only holds what is the Jungla's.

## Before the first launch of the day

1. Environment id: `$JUNGLA_STATE_DIR/cloud-pilot/bunkai-env.id`, passed per launch, never through `/remote-env`.
2. Web login of the profile: `autonomous-delivery/scripts/cloud/wake-session.sh --check` (exit 0). A browser already open on that profile is somebody else's: wait, never close it.
3. The `claude` sign-in is valid. An expired sign-in or profile is an owner request (`references/owner-requests.md`).

`CLAUDE_CLOUD_PLAYWRIGHT_PROFILE` lives in the `env` block of the user `settings.json`; read it with `printenv` and trust the value printed.

A one-off session that only reports names and exit codes through a PR comment is enough to prove the environment after a change to it.

## Dispatch

- Brief from `cloud-brief-template.md`, kept under `$JUNGLA_STATE_DIR/runs/<date>-<slug>/`; the brief is the prompt.
- Launch with `autonomous-delivery/scripts/cloud/launch-session.sh <KEY> <prompt-file>`; wait with `watch-pr.sh` in the background next to the Jungla watcher; register the session URL in `active_runs`.
- One heavy worker at a time still holds.

## What stays with the Jungla

Jira, migration apply, independent review, merge, read-backs, Slack and owner requests. A UI change still gets a look at the Vercel preview before the merge. The brief of that browser check says: never `playwright-cli fill` the password (its snapshot keeps it in plain text), sign in from a script that reads the variables in-process and keeps the session in memory, and when a cleanup is denied, report it instead of working around it.

Merge order for a cloud PR: independent review (findings go back to the same session), rebuild the same trees with `git commit-tree -S` on a `-signed` branch, re-run the touched test files on the primary checkout, open the superseding PR, merge it, close the first one. Before that push, delete the files your own launch's `wake-session.sh` left under the checkout's `.playwright/.playwright/output/`: the pre-push `format:check` fails on them (seen three times, 2026-12-04 to 2026-12-10). A worker's DONE that lists a live-database isolation file as skipped is not evidence: run that file on the Mac (scratch worktree, `.env` and `node_modules` symlinked, the guard, `--timeout=90000`) before the merge.

## Known gaps (measured, not yet closed)

- Commits made in the cloud under the automation noreply identity land `verified: false` and `staging` requires signatures; under the environment identity they verify but are authored as the assistant, against Critical Rule #3. The 2026-11-29 way out is to rebuild the trees locally with `git commit-tree -S` on a new branch and open a superseding PR.
- Tests that need `SUPABASE_JWT_SECRET` cannot run in the cloud while that secret stays out of the environment, and running them used a local throwaway worktree. Ask the owner when a change depends on them.
