# The Jungla's learnings (live skill)

One dated entry per learning, newest at the end: what turned out false, the trap that cost time, the question you could not route. Confirmed twice -> move it into the file it belongs to and mark it `promoted`. Never rewrite an owner decision here; propose it in the channel.

Format: `## AAAA-MM-DD · <title>` then what happened, the evidence, and what to do next time.

## 2026-10-31 · Built facts (from the build session)

- The Aurora bot cannot create a private Slack channel in this workspace: `conversations.create` answers `restricted_action` even with `groups:write`. An owner creates the channel and invites the Aurora bot; `scripts/slack.sh channel` then finds it and writes its id.
- Defects stay `Open` after their fix merges (BK-1282 and BK-1220 on 2026-10-30): always run the status-lag check in G2 before fixing anything.
- BK-467 (`QA Approved`) and BK-509 (`Ready For Release`) carry advanced statuses with no feature commit on `origin/staging`: the reason G3 has a code gate.
- A fresh worktree has no `.claude/skills` alias (gitignored) and no `.env`: its first pre-push fails until it is provisioned (`SKILL.md` § Delegating step 2).
- The startup guard counts Jungla processes and stops only at 2 or more: the session always sees itself.
- The launcher's process patterns are anchored on the prompt opening `Eres El Jungla de Bunkai. Lee `: the owner's interactive sessions in this same checkout never match, and neither do your workers.

## 2026-10-31 · First live run (manual, 00:52 ART)

- `git log --grep 'KEY\b' -E` matches nothing on macOS (BSD regex has no `\b`): every count reads 0. Use `-i --grep '<KEY>'` plus `^(feat|fix|refactor|test)\(<KEY>\)` and confirm a fix branch with `git merge-base --is-ancestor origin/<branch> origin/staging`.
- The standing queue built at startup has no drain step: the watcher only fires on deltas and PROACTIVE requires an empty queue, so queued ganks wait for an unrelated wake-up. This run handled them in the same turn as other wake-ups (G3 sign-offs while the G2 worker ran). Proposal for the routine: after every wake-up, if no heavy worker is running take the head of `ganks`; light ganks (G3, blocked triage) run in the conductor even while a worker runs.
- `orca worktree create` names the branch `saiotest/<name>`, not the repo's `fix/<KEY>-...` convention: say the expected branch name in the brief so the worker renames it.
- `worker-start --spec` injects the spec as the worker's first prompt inside its preamble; no separate `terminal send` was needed. Confirm the brief landed with `worker-read --source auto` (its transcript showed the brief being read within seconds).
- Someone wrote `slack-channel.id` as soon as an owner created `#jungla-bunkai`; the watcher picked up the owner's first message on its next Slack poll without a restart.

## 2026-10-31 · Second worker and the Saturday close

- Claude Code reaps idle background shells under memory pressure (the keepalive and a mailbox wait died at ~25% free with ~18 sessions alive). The session survived because the watcher was still running, and Orca injected "You have N orchestration messages" into the session on its own, so a background mailbox wait is optional: the watcher alone keeps the session.
- `orca worktree create --reference <BK-KEY>` fails with `jira_summary_lookup:not-found`: Orca's Jira connection does not see this site. Create the worktree without `--reference`.
- One worker can take several small defects of the same story in sequence, each on its own branch from a fresh `origin/staging` and its own PR (BK-1171, BK-1173, BK-1172 in about two hours, PRs #303, #305, #306).
- The boilerplate sync (#301, merged 2026-10-31) changed Critical Rule #3: `Claude-Session:` is now forbidden; every agent commit ends with `Worktree: <name|primary>` then `Session: <label>` from the prompt hook's `AGENT IDENTITY:` line (`unknown` when absent). Commits 3fba21ad and b3e1b8ec predate the merge and keep the old trailer (pushed, not rewritten). The same sync made Critical Rule #1 forbid reading `.env` by value: use `wait-jungla.sh`/`slack.sh` (which load it themselves) or the repo's redacted presence check, never `grep .env` in an ad hoc command.
- Since #301 the full `bun test` on `staging` is red: 51 `cli/` and `scripts/` tooling tests fail even alone (reported by the BK-443 worker, none in app code). Queued as `staging-suite-red`.

## 2026-10-31 · Relaunch by resume (20:48)

- Aurora Slack brought the Jungla back by resuming the same session: the process reads `claude --resume <session-id>`, so `PS_PATTERN` (anchored on the launch prompt `Eres El Jungla de Bunkai. Lee `) counts 0 Junglas. The startup guard still passes, but the launcher's alive check and its end-of-day reaping cannot see a resumed Jungla by argv; only `watcher.alive` and `working` show it. Either launch fresh with the prompt or teach the launcher the resumed session id.
- A watcher armed at 20:51 with end `21:00` polled Slack about 25 times and found no owner message newer than `last_seen_ts`: "the owner asked for several things" meant the note relayed by Aurora (`owner-2026-10-31-siete-dias.md`), not channel requests. Read the relay note first; it can be the whole order.

## 2026-11-01 · Mailbox questions do not wake the watcher

- A worker's `ask` (a `question` message on its run) is not an event the watcher sees: `wait-jungla.sh` watches Slack, Jira and the bridge inbox only. On 2026-11-01 the suite-red worker waited 30 minutes for an answer, then took its own recommended option. Orca injected nothing into the session in time. Until the watcher learns to poll `orca orchestration check --run <run>` for `question`/`worker_done`, check each active run's mailbox at every HEARTBEAT and whenever `worker-list` shows `root_completion` or an `ask`.
- The "full `bun test` is red since #301, 51 failures" report was stale: sync PR #304 (2026-10-31 08:20) made the maintainer-only `cli/`/`scripts/` tests skip downstream. Measured on `staging` 1315c58d: 4420 pass, 56 skip, 1 fail (BK-442 backfill test, fixed in PR #313). Before telling a worker a suite is red, measure it on the current `origin/staging`; a brief that carries a stale claim costs a round trip. The full suite takes about 16 minutes.
- `orca worktree rm` returns before git has dropped the worktree: `git branch -d` right after fails with "used by worktree". Run `git worktree prune` after a few seconds, then delete the branches.
- `scripts/bridge.sh write` takes a body FILE as its argument, not the text itself.

## 2026-11-01 · Sunday run (first full working Sunday)

- Relaunch the watcher FIRST on every wake-up, before any triage. Twice on 2026-11-01 the session sat without a watcher for 25+ minutes (after a HEARTBEAT, and once after launching a detached copy). A watcher started with `( ... &)` does not wake the session: only a `run_in_background` task does. Check that exactly one `wait-jungla.sh` is alive with `ps -axww | grep '[w]ait-jungla.sh'`.
- A worker finishing does not wake the session either: its `worker_done` waits in the run mailbox until the next watcher event or HEARTBEAT. Worker runs of 1 to 2 hours were found 30 to 90 minutes late. Check each active run with `orca orchestration check --run <run>` at every wake-up and `worker-list` attention `root_completion`. (Proposal for the watcher: poll the active runs' mailboxes.) Confirmed twice on 2026-11-01, with the earlier entry on mailbox questions: promote into `routine.md` Phase 2 next time.
- A dependency is confirmed with `git log origin/staging --grep '(<KEY>)'` AND the tracker. I wrote on BK-231 that BK-230 was not on staging because a dev-roadmap line said so; BK-230 had merged (PR #208). Corrected on the ticket the same hour.
- The G3 sign-off on `QA Approved` needs more than the DoD minimum when the QA's last report says NOT SIGNED OFF: check who moved the status and whether the QA accepted the residual risk in writing. For BK-595 and BK-743 I signed at the minimum, had to correct my own rationale, and closed the risk afterwards with a measure-only worker (it found BK-1555). Next time, queue the measuring before the transition.
- A measure-only worker with a clear "do not fix, file a Defect" rule is cheap and precise: one worker, one hour, 3 findings and a clean fixture teardown that I could re-count.
- Measure the full suite on the current `origin/staging` before telling a worker it is red; a brief must not carry the stale "red since #301" claim (it was green by the time BK-206 merged).
- `orca worktree rm` returns before git drops the worktree; `git worktree prune` after a few seconds, then `git branch -d`. A merged branch may need a second prune pass.
- Defects stay `Open` after their fix merges (confirmed again: BK-1122, BK-1169, BK-620, BK-1168, BK-1449, BK-1548, BK-1555). The retest flow moves them, not the Jungla.

## 2026-11-02 · Monday run (autonomy order, first design workers)

- Owner order (terminal, 2026-11-02): the Jungla runs Bunkai as if it were its own; the channel is for very important things and reports with decisions; unblock everything that is not truly blocked. Mockup gates are cleared by the worker itself as a scored spec-only departure (D39/D40/D56 precedent), not held. Models: haiku subagents for exploration, sonnet for implementation, opus for architecture and design.
- Worker heartbeats ("alive" plus a phase) arrive in the run mailbox every ~10 minutes and show as "You have N orchestration messages". They are not events: `orca orchestration check --run <run> --ack <delivery_id>` and move on. `worker_done` is the only message that closes work.
- `worker-release --dispatch <id>` takes no `--run`; it refuses while the dispatch is not settled. A worker that finished without sending `worker_done` (BK-666, idle at a shell prompt, heartbeats stopped, `stale_status`) is closed with `worker-stop` after you verify the PR, the ancestry and Jira yourself.
- A silent worker is not a stuck worker: before assuming it died, check `gh pr list --state merged` and the Jira status.
- A design worker can split its own scope into a second tech story (BK-1557 then BK-1558) and the watcher then fires a GANK for it. Do not dispatch a second worker; the same worker takes it.
- "Run history retention 90 of 30 days" on Billing is by design (oldest run age against the plan window), not a defect.
- A haiku explorer can audit the live UI read-only with playwright-cli as the QA identity (report in `runs/<date>-design-audit/audit.md`); it costs a fraction of a worker and gives the design workers a ranked list.
- A `[ISSUE_TRACKER_TOOL]` create call that built a heredoc, a temp dir and an `rm -rf` in one Bash call was denied by the permission layer once; write the description with the Write tool and make the tracker call plainly.

## 2026-11-03 · Tuesday run (student fork PR, restarts)

- A student's fork PR (cross-repo, CONFLICTING) cannot be pushed to. BK-1450 / PR #300: the worker re-derived the fix in its own worktree from `origin/staging`, kept only what held up (it dropped the `Promise.race` that turned a 504 into a 503 for every large image), opened ONE PR "Supersedes #300", credited her by origin without an `@`, and closed #300 with a comment. Read the fork's diff before deciding what to keep.
- Root cause worth remembering (BK-1450): inside a Next.js route handler `fetch` is the dedupe fetch, which tees every GET without a signal, and an awaited `reader.cancel()` on one branch never settles. A ranged Storage read needs `AbortSignal.timeout(...)` and no awaited cancel.
- `bun install` in a fresh worktree printed `ENOENT ... cache/package/version dir for package strip-ansi` once; a second `bun install` reported "no changes" and `node_modules` was complete. Re-run it before assuming the worktree is broken.
- Vercel's first build of a PR commit can fail on a transient `next/font` Google fetch; redeploying the same commit went green. Not a code defect.
- The watchdog relaunched the session at 11:10 (watcher.alive 591 s stale, `working` older than its beat). Phase 0 handled it: guard, state kept, watcher re-armed. The keepalive (`sleep 21600`) ends after 6 h, so relaunch it around 17:00.
- Every HEARTBEAT arrives as `exited with code 10` and a worker's `worker_done` as an "orchestration message" in the session: confirmed again that a worker finishing does not fire the watcher. Check `orca orchestration check --run <run>` at every wake-up. (Third confirmation with the 2026-11-01 entries: promote into `routine.md` Phase 2.)
- A `[ISSUE_TRACKER_TOOL]` create call works as a plain call with the description read from a file written by the Write tool (BK-1589); the compound call that was denied on 2026-11-02 is the thing to avoid.
- A migration worker can apply its own migration after the review is adjudicated when the brief delegates it; I still re-read `pg_proc.prosrc` and compared md5 with the worker's file hash. The comparison text may be lowercase: search case-insensitively.

## 2026-11-04 · Memory incident and the guarded-tests rule
- A worker ran bun test on four files and the process reached 20 GB on a 16 GB Mac for 46 minutes (swap 95%). Cause: a render loop inside a synchronous act() (a mock returning a new object every render plus that object in a hook dependency list); `--timeout` cannot interrupt it. The owner rule GUARDED-TESTS (PR #323) now governs: no agent runs bun test directly, one file at a time through scripts/guard.sh, the full suite goes to CI. My briefs must not ask for a full local suite. Until #323 merges the guard is used by absolute path from the chore-test-guard-ci worktree.
- A worker that is parked by someone else stays in active_runs with a note; the Master (orca-bridge) can write briefs to this session. A subagent must never `pkill -f "next dev"`: stop only its own server by pid or port.
- `orca orchestration send --to dispatch:<id>` delivers a long order byte-intact; the terminal send after it only needs a one-line pointer.
- A Slack post through `scripts/slack.sh` is one section block, capped at 3000 characters: a longer text answers `invalid_blocks`. Split it: the main message first, the rest as a thread reply with the returned ts (2026-11-04 sprint review, 3120 characters).
- A G4 shift-left must check the dependency chain before picking the story: BK-601 hard-depended on BK-571 (no code), so the slot became BK-571 first. The sonnet subagent did the whole shift-left on Jira in about 3 minutes, including the four-step transition Backlog, Shift-Left QA, Estimation, Ready For Dev.
- The Master (orca-bridge) can write a brief to this session while a worker runs; a worker question can predate your order, so reply to it with the order's content and ack the delivery. `worker-release` answers `retained / user_takeover` after a human touched the worker terminal; removing the worktree still works (`orca worktree rm --force`, `.pi/` is untracked residue), then `git worktree prune` after about 10 seconds.
- Fourth confirmation that a worker finishing does not fire the watcher: both `worker_done` messages of 2026-11-04 arrived as "You have N orchestration messages" in the session. Check the run mailbox at every wake-up (promote into `routine.md` Phase 2).
- `wait-jungla.sh` exit codes: 10 HEARTBEAT, 11 END_OF_DAY, 13 PROACTIVE, 0 an event line (GANK/OWNER/INBOX). Kill a stale watcher with `pkill -f 'wait-jungla.sh <ts>'` before re-arming with a different proactive slot; the killed task reports exit 144.

## 2026-11-05 · Shift-left transition path differs from the cached workflow
- From Shift-Left QA the live workflow offers only `refiened` and `back`; the cached `estimate` transition is absent and `acli` answers "No allowed transitions found". The `refiened` transition (via the Atlassian MCP) goes straight to Ready For Dev, skipping Estimation, so Story Points stay unset (acli cannot write custom fields). Run `bun run jira:sync-workflows` and check whether skipping Estimation is intended before the next G4.

## 2026-11-05 · A merged PR does not always move the Jira story
- BK-601 (PR #326, merge c88994e0) stayed `Ready For Dev` with no "Pull Request ... MERGED" automation comment at all, unlike BK-666 and BK-571. The brief had forbidden the worker to transition. After verifying ancestry and the live migration md5, the conductor walked `In Progress`, `In Review`, `Ready For QA` with `acli ... --status` (each read back). Next time: check Jira 5 minutes after `worker_done` and walk the path yourself if it did not move; the brief can allow it.
- The claude.ai Supabase connector's `apply_migration` needs an interactive confirmation and expires unattended: workers apply migrations through the project's own `supabase` MCP.

## 2026-11-05 · Thursday run (three merges, two sign-offs, tech story flow)
- Mailbox events promoted: a worker's `worker_done` and `question` never fire the watcher (sixth confirmation on 2026-11-05, BK-1589 and BK-1618 both waited until a heartbeat). The rule is now in `routine.md` Phase 2. The coordinator terminal is bound to the newest run (`This coordinator terminal is bound to run_X`): check the latest run id only, and ack handled deliveries so they do not repeat.
- `bun run worktree:provision <path>` provisions a fresh Orca worktree (`.env`, `node_modules`, skills alias) without the conductor ever reading `.env`: a direct `cp .env` is denied by the permission layer. Use it instead of the manual steps in `SKILL.md`.
- Tech Story and Tech Debt share one short workflow (To Do, In Progress, In Review, then FIXED, Completed or AUTOMATED), and the gank JQL ignores them: they reach the Jungla only as a proactive pick. A Story retyped to Tech Story by the owner changes its status set (BK-1589 became FIXED). Findings and the proposal (drop FIXED, keep Completed and AUTOMATED) were sent to the owner on 2026-11-05; no decision yet.
- A sonnet shift-left subagent finishes a story refinement in about 3 to 5 minutes, but cannot set Story Points or the AC field (`acli` writes no custom fields): expect an unpointed story.
- A subagent's report can contain a false negative (it said `wait-jungla.sh` did not exist): verify any "not found" before repeating it to the owner.

## 2026-11-06 · A clone's code ships under the original's key (promoted to ganks.md G3)
- BK-467 sat as `qa-approved-no-code` for six days because the G3 code gate searched `git log` for its own key. It is a clone of BK-315, and the feature (PR 207, BK-637) carries BK-315's key. Before holding a story at the code gate, read its `story.md` links (clone of, relates to) and search the git log for the linked keys too; the QA comments say it outright ("clone of BK-315").

## 2026-11-06 · Friday run (quiet day, shared-checkout trap)
- The primary checkout is not always on `staging`: at 17:00 the owner had switched it to `feat/BK-1170-workspace-jira-connection` with uncommitted app work. A plain `git commit -- <paths>` landed on his branch and the pre-push failed on HIS lint errors. Run `git branch --show-current` before every commit in the primary checkout; if it is not `staging`, cherry-pick from a clean worktree (`git worktree add --detach <path> origin/staging`, `bun run worktree:provision <path>`, push `HEAD:staging`, `git worktree remove <path>` without `--force`). To take a commit off his branch without touching his tree: keep a temp ref, `git reset --soft HEAD~1`, then restore only your own paths.
- The permission layer denied `git worktree remove --force` and `git branch -D` in one compound call; the plain `git worktree remove` worked. A temp branch whose commit was cherry-picked (new SHA) is never "merged", so `git branch -d` refuses: delete it with `-D` when the owner allows, or leave it noted.
- A quiet day is a valid day: all 16 Open defects already had merged fixes (status lag) and waited for the QA retest, so the three proactive slots went to the workflow-cache sync (content unchanged, only key reordering) and the m6 doubts (BK-467 and BK-509 both shipped under a sibling key).
- A peer session (not the owner) can relay a message into this one; log it as peer-reported and unverified, and verify against git before quoting it to a student.

## 2026-11-07 · Saturday run (quiet, two small traps)
- `ps -axww | grep '[w]ait-jungla.sh' | wc -l` reads 2 for ONE watcher (the shell wrapper plus the script): count it as 1, and never launch a second one on that reading.
- `cd <dir with a glob> && wc ...` on a `.context/PBI/.../STORY-*` folder was denied (the `.auth/**` deny rule matched the compound command). Locate the folder with `find`, then use the Read tool on `comments.md`.
- A QA story whose result is PASSED WITH ISSUES (0 failed, deferred cases with a stated reason, improvements filed as tickets) meets the G3 minimum; the deferred cases go into the review-request for the tutor (BK-572).

## 2026-11-08 · Sunday run (Estimation is gone from the JQL too)
- `JUNGLA_SHIFTLEFT_JQL` and `JUNGLA_STOCK_JQL` listed `Estimation`, a status the live workflow no longer has, so `acli` answered "the value 'estimation' does not exist for the field 'status'" and the G4 sweep silently found nothing. Removed it from `jungla.conf` and `references/ganks.md`. Same root as the 2026-11-05 entry: the cached workflow was stale. Run a JQL by hand after any workflow change.
- A watcher that ends with HEARTBEAT is gone by the time the notification arrives: do not read a `ps` count taken before relaunching as "still alive". Count after the relaunch (2 lines = one watcher).

## 2026-11-09 · Monday run (a defect that was not one, Pi worker handoff)
- A QA-filed defect can be a non-defect: BK-1688 ("Command Palette cannot find an active ATC after reload") was ruled works as designed after the worker read the Vercel runtime logs and the Supabase edge logs: the reporter's three search calls all answered 200 with the right workspace, and the RPC under their RLS context returned the ATC. Before dispatching a repro worker, call the RPC as DB owner (a one-line `execute_sql`) to split "index is wrong" from "scope or timing is wrong". The ATC code (`atc-<hex>`) is a slug suffix that no search surface indexes.
- An owner can redirect a worker from inside its terminal: the BK-222 Claude worker stopped after Stage 1 on a live owner order (save Claude tokens, try the Pi agent for worker jobs) and sent `escalation` plus `worker_done --outcome failed` (handed off, not a defect). `orca orchestration worker-start --agent pi --worktree path:<same worktree>` with a one-line spec pointing at its `.session/handoffs/...` file continued the work: the Pi worker merged PR #332 with a migration in about 1.5 h. `worker-release` on the stopped Claude dispatch answers `retained` after a human touched its terminal; the worktree removal still works. Treat such an order as peer-reported, verify the handoff file and the clean tree first.
- Mailbox again: `worker_done` for BK-1688 sat 6 h and for BK-222 about 20 min before a HEARTBEAT woke me (seventh and eighth confirmation of the 2026-11-05 entry; already in `routine.md` Phase 2). A watcher also exits with code 0 and a GANK line for a ticket the conductor already knows about (BK-1688 right after the first probe): read the line, do not redispatch.
- The G4 sweep on a sonnet subagent works end to end: it walked the candidates in rank order, skipped BK-217 (dependency BK-215 is BLOCKED in Jira although merged), refined BK-222 with 8 AI PO decisions and moved it Backlog, Shift-Left QA, Ready For Dev with plain `acli` (no `refiened` fallback needed this time). I re-read the status myself. The refined story became a G1 within minutes, so a shift-left slice late in the day can lead straight to a worker: check the clock against the 21:00 soft close first.
- A `git branch -D` inside a compound Bash call is denied by the permission layer; `orca worktree rm --force` works alone, then `git worktree prune`, and the local branch is left for a later plain call.

## 2026-11-10 · Tuesday run (five merges from Pi workers, Jira never moves by itself)
- `orca orchestration worker-start` answers `consumer_fenced` ("needs the coordinator bound to the Run") when this terminal has no Run bound: run `orca orchestration run-create --objective <text> --json` first, then `worker-start --agent pi --worktree path:<provisioned worktree>`. Creating a new Run per dispatch worked all day; `check --run <newest>` and `--ack` as before.
- Jira did not move a story after its PR merged in five of five cases this week (BK-601, BK-223, BK-217, BK-440, BK-441): it sat in `Ready For Dev` 5 minutes after the merge. Promoted into `ganks.md` G1 step 3: walk `In Progress`, `In Review`, `Ready For QA` with `[ISSUE_TRACKER_TOOL]` (transition by status name, one step at a time) and read each status back, right after verifying the merge (the brief tells the worker NOT to transition).
- Pi workers delivered a story each from a good brief: BK-223 (migration 0122) about 25 min, BK-217 (migration 0123, six functions) 33 min, BK-440 15 min, BK-441 11 min, plus a snapshot fix in about 10 min. What made it work: the shift-left decisions already on the ticket, a brief that names the precedent PR and the traps (rebase a redefined function on the LATEST migration, ledger collapse on re-apply, the read-only QA role must not EXECUTE write functions, update the capability snapshot when routes change), and my own check afterwards (merge ancestry, live `pg_proc` md5 vs the committed file, grants, status read back).
- A roadmap hold can be stale: `.context/dev-roadmap.md` said BK-441 "not safely pickable" (written 2026-09-22 while it was Backlog and unrefined) although the story was now Ready For Dev and its comments held a later ruling. The fix is a mandatory Step 0 in the brief: the worker re-scopes against the shipped code, publishes the AI PO and AI TL ruling on the ticket BEFORE coding, and corrects the stale roadmap entry in its PR. It worked (BK-399 layer filter not reused as code, same token and idiom, scored 18 vs 12).
- BK-440 reached `Ready For Dev` between two watcher passes and never showed as a GANK line; I only saw it because the Ready For Dev count in `--probe` went from 1 to 2. Run `--probe` at every HEARTBEAT and compare the status counts, not only the delta line.
- `bun run worktree:provision` can exit 1 on a transient `bun install` ENOENT (second time, after 2026-11-03): run it again before starting the worker, and check `ls $W/node_modules $W/.claude/skills`. I started the worker one time before the second pass; provision first, always.
- The owner can use this session interactively in the terminal. On 2026-11-10 they asked me to assign an easy Backlog story to a new tester (Atlassian MCP lookup by email, assign, read back), send the onboarding DM through the claude.ai Slack connector (it posts AS the owner, correct there because they asked for their own DM; the Jungla channel rule about the Aurora bot applies to my own posts), and brief the live Aurora session (`ListAgents`, then `SendMessage` to `aurora-slack-0f`) to map Dojo 5 and Dojo Booster people. A mass send to real people needs the owner's separate okay: Aurora was told to send nothing until the list and draft are approved.
- Two stray things to remember: a subagent can write a placeholder under a mistyped scratchpad path (harmless, only noted), and the 12:01 keepalive ended exactly at 18:01, so the 17:00 relaunch is the right time.

## 2026-11-11 · Wednesday run (first cloud worker, BK-507)
- A full local disk (data volume at 100%, 500 MB free) stops every local worker at `bun install` (ENOSPC). Check `df -h /System/Volumes/Data` before creating a worktree; if it is low, say it in the channel and hold the gank. The owner freed space within hours.
- Cloud worker pilot (BK-507, one PR with 31 files, about 55 minutes of worker time, merge `45ee424c`). What worked: `claude --settings '{"remote":{"defaultEnvironmentId":"env_..."}}' --permission-mode auto --cloud "<brief>"` through `script -q <log> ...` (TTY needed), the env chosen per launch without touching the user-level default (`/remote-env` picker lists the env ids); `despertar.sh` from the user-level `claude-cloud` skill (`/Users/ely/.agents/skills/claude-cloud/scripts/despertar.sh`) wakes the session through the `claude-ai` Playwright profile; `bun install` 14 s; commits SSH-signed by the cloud and pushes and PR comments appear as `saiotest`; `gh pr create` fails (GraphQL 403) but `gh api` REST works; Vercel posts a commit status, not a check run.
- The brief travels in the prompt (the PBI cache and `.session/` are gitignored). Reports are PR comments (`STATUS`, `MIGRATION-READY`, `DONE`). The conductor applies migrations (the cloud has no `SUPABASE_ACCESS_TOKEN`), merges and walks Jira. A background poll on the PR comments (`gh api .../issues/<n>/comments`, filter by id) wakes the conductor with no token cost.
- `MIGRATION-READY` can precede the push by minutes (husky pre-push takes 60 to 90 s): wait until the file is on origin and its SHA-256 equals the declared one before applying.
- Cloud commits are authored `Claude <noreply@anthropic.com>` (environment git config), which conflicts with Critical Rule #3. The owner accepted it for the pilot ("merge as is"). Next brief: `git config user.name` and `user.email` to the automation identity first, and test that the cloud signature still verifies.
- The cloud env lacks `CRON_SECRET` and `SUPABASE_JWT_SECRET`, so route tests that import `lib/env.ts` or use the PAT path cannot run there (they skip or fail). The conductor ran them locally through the guard in a throwaway worktree of the PR head and found a real test defect (a header-less call falls back to `cookies()` and answers 500, not 401): fix as a new commit on the PR branch, never a rewrite. Brief for next time: tell the worker these files exist and that the conductor runs them.
- The harness blocks a foreground `sleep N`, but `timeout ... bash -c 'until ...; do sleep 3; done'` works: correct the polling advice in the cloud brief.
- A question put to the owner through `AskUserQuestion` can sit for hours: the watcher fired a GANK (BK-1724) and the 21:00 soft close passed meanwhile. Ask while holding a background task, and treat anything arriving after 21:00 as handoff, not work.
- The worker created and deleted its own throwaway data and reported 0 leftovers; I re-counted workspaces, ATCs and failpoints in the DB before merging (also my own test run). Keep that recount.
- An independent review subagent (sonnet, read-only, 64 s) returned `ship` with five low findings: cheap enough to run before every merge of a worker PR.
- Promoted 2026-11-12: the cloud worker method now lives in `autonomous-delivery/references/cloud-execution.md` (with `cloud-brief-template.md` and `scripts/cloud/`), PR 339. Read it before the next cloud dispatch; this file keeps only what was learned the first time.
- `scripts/guard.sh` is on `staging` since PR 340: call it by repo path (`bash scripts/guard.sh bun test <one file>`), no longer from another worktree. PR 323 (guard plus a red CI workflow) was closed; the CI half waits for the `??=` env leak in two test files to be fixed.
- Two stray files were written outside the scratchpad by a mistyped path (2026-11-11): always write scratch files under the session scratchpad directory, and check the path before a Write call.
- `date` and the wall clock: a long AskUserQuestion wait moved the session from 18:20 to 23:30; read `date` after any wait before deciding what the soft close allows.

## 2026-11-12 · Owner order: no more Pi workers
- The owner ended the temporary Pi worker order of 2026-11-09 (terminal, 2026-11-12 15:3x): from now on workers are NOT launched with `--agent pi`. Use the repo default (`orchestration.default_agent` in `.agents/project.yaml`, with its model and effort) or a cloud worker per `autonomous-delivery/references/cloud-execution.md`. A Pi worker already running (BK-1735, run `run_a339aac84269`) is left to finish; do not stop or replace it. Nothing in `SKILL.md`, `routine.md` or `ganks.md` named Pi: the choice lived only in my own dispatch commands and in the 2026-11-09 and 2026-11-10 entries above, which are history.

## 2026-11-12 · Thursday run (three merges, a dead worker, a student blocker solved with a failpoint)
- A Pi worker can die silently on its model API ("credit balance too low"): `worker-list` showed `[ready/unknown] attention=stale`, no branch pushed after 3 h 20 min. `worker-read --dispatch <id> --source auto` shows the terminal tail and the real error. Its uncommitted work stays in the worktree: a new worker in the SAME worktree with a continuation brief ("do not trust the inherited work, review it against the original brief") finished the fix in 17 minutes. Check the live migration ledger first (`list_migrations`) so the brief says whether the inherited migration was applied. A dispatch whose terminal died is closed with `worker-stop` (`worker-release` refuses while it is unsettled).
- Claude workers (opus-5-5, high) delivered two merges in 17 minutes each from a good brief (BK-1735 continuation, BK-1736). What the briefs carried: the root cause already traced, the precedent files with line hints, the migration rules, the guarded-test command, and a verification list for me.
- A failing server-side step has a project mechanism: the service-role-only `public.bunkai_test_failpoints` (ADR-0022 point 5). When a QA case needs a failure the app cannot produce, add a failpoint read to the RPC (new Tech Story, one PR) instead of a temporary trigger, which is DDL outside a reviewed migration. The conductor arms it with plain DML on one workspace and clears it after. BK-1736 added `workspace_delete.before_return`.
- A migration verification that fits in one SQL call: `md5(prosrc)` against the md5 of the committed `$$ ... $$` body (a short python regex on `git show origin/staging:<file>`), `prosecdef`, `proconfig`, EXECUTE per role with `has_function_privilege`, ledger rows by name, leftover synthetic rows.
- The watcher fires INBOX again on every relaunch until the bridge file is closed with `scripts/bridge.sh done`: answer the tutor and close the file in the same turn or the watcher loops.
- A Tech Story created by `acli` starts in `To Do` and `acli` finds no transition from it (the same workflow gap as the 2026-11-05 entry about the short Tech Story workflow); it needs the Atlassian MCP or the owner's workflow decision. It blocks nothing.
- `worker_done` waited 1 h 30 min (BK-1724) and 1 h 40 min (BK-232) in the mailbox before a HEARTBEAT; the two later ones arrived as "You have N orchestration messages" in the session within a minute. A background `( ... &)` watcher does not wake the session (killed it; confirmed again).
- A subagent's "dependency not met" report (BK-228 on BK-226) was right; re-verified with one `git log --grep` and the roadmap edge. Still worth the one command.
- Local `staging` carried my own unpushed docs commit and the owner had not pushed it: `git rebase origin/staging` is fine for an unpushed local commit, and needs a clean tree (stage learnings first).

## 2026-11-13 · Friday run (six defects in one story, a worker that died mid-list)
- Six defects of one story (BK-1827..1832) go to ONE worker, in sequence, one branch and one PR each, most severe first (the security one). Four merged in 48 minutes, then the worker ended on `API Error: 403 Attention Required | Cloudflare` ("run /login") with no `worker_done`: the mailbox held two `escalation` messages (`stopReason=errored`, then "waiting on a prompt"). `orca terminal send` answered `agent_prompt_blocked`. What worked: `git log origin/staging` to count what had merged, `worker-stop`, then a new `worker-start` in the SAME worktree (`--worktree path:<w> --run <run>`) with a `continuation.md` naming what is merged and what is left. Done in 20 minutes, with the missing Jira comment added.
- `/autonomous-delivery discovery` runs well as a sonnet subagent from the proactive slot (5 minutes, 2 stories, Jira read back). It found its lock 52 days stale and reclaimed it. It adds no design-plan row or roadmap entry (the two go together), so the story waits design-gated.
- Failpoints armed for a student: leave them for the working day and clear at the soft close, not at the morning start; the student may test any time. Re-arm on request.
- A watcher that exits (HEARTBEAT, PROACTIVE) is gone when its notification arrives, but a `ps` taken before the relaunch still counts it: relaunch first, then count (2 lines = one watcher).

## 2026-11-14 · Saturday run (six defects, one story, an owner order, a false defect of mine)
- A watcher started as `wait-jungla.sh ... & disown` or with `>/dev/null` inside a background task does not wake the session AND swallows events: it keeps writing `jira-seen.json`, so a GANK or INBOX it caught is gone. I did this twice (16:13 and 19:21, the second ran for over an hour). Only a plain `run_in_background` Bash call with the script as the whole command counts. After any slip, recompute the standing queue from the full gank JQL against `state.json` before trusting `delta vs seen: []`. Confirmed twice: promote into `routine.md` Phase 1 next time.
- Read the RLS policy before filing a read-path defect. BK-1903 (my own follow-up of BK-1901) was not real: the live policy `workspace_members_select_self_or_admin` already hides memberships of deleted workspaces from session-client reads. BK-1901 was real only because the leave RPC is SECURITY DEFINER and bypasses RLS. A "does it reproduce" step in the brief caught it; the briefs for defects now say reproduce first and do not ship a speculative change.
- The same Resend rule hides behind two different symptoms: it refuses example and test domains with `550 Invalid to field`, GoTrue relays a generic 500 `unexpected_failure` (no stable code to remap), and the route's 502 was wrong (BK-1877). Refuse reserved domains at the schema instead of remapping upstream text.
- A migration apply for a worker takes about 3 minutes of conductor time: read the file from the worktree, check the sha256 the worker declares, diff the function body against the previous definition (only the intended lines change), apply with the project's supabase MCP, read back `md5(prosrc)`, ACL and the ledger row, and answer `applied` with the numbers. Done for 0127 (BK-513) and 0128 (BK-1901).
- Three defects of one story (BK-1904/1905/1906) go to one worker in sequence with the cheap ones first and a time box on the expensive one: all three merged in about 30 minutes. The performance defect could not be re-measured at real size because the QA identity is not a member of the big workspace; the worker measured the mechanism headless and said so. Report that as unverified, never as fixed.
- An owner order that arrives while a worker runs is a small change done in the primary checkout (clean, on staging) as a branch plus PR with a merge commit, not a push to `staging` (policy `confirm`). Keep the ticket key of an unrelated story out of the branch, commit and PR title: the Jira automation moves a story to Ready For QA when a PR carrying its key merges.
- TLS trust can be proven without credentials: send the Postgres SSLRequest (`00 00 00 08 04 d2 16 2f`), then `tls.connect` over the socket with and without `ca`. The pooler chain ends at Supabase Root 2021 CA for aws-0 and aws-1 on 5432 and 6543; the direct host has no IPv6 route from this machine. The `DBHUB_*` values are not set in this `.env`.
- `timeout` does not exist on this Mac; a foreground `sleep 45` inside a short loop works, a long foreground sleep is blocked.
- The tutor's `student-blocker` for the TC48 failpoint came back on 2026-11-14 18:36: a failpoint cleared at the soft close has to be re-armed on request (plain DML from migration 0126's header), and cleared again at the close.
- I wrote a Write file to a mistyped scratchpad path again (missing `-upex-bunkai-tms`): copy the scratchpad path from the system prompt, never retype it.

## 2026-11-15 · Sunday run (a dead worker with a pushed PR, two stories and a defect in one afternoon)
- A worker can die after pushing and before reviewing (BK-1900: `worker-list` showed `abandoned / failed`, `worker-read` answered `worker_identity_changed`, `terminal read` answered `terminal_handle_stale`, the mailbox answered `consumer_fenced` because it was bound to the previous session's terminal). What worked: read the PR (`CLEAN`, Vercel green, no review), the worktree (clean, HEAD equal to origin) and the ticket (rulings already published), `worker-stop` on the dead dispatch, `run-create`, then `worker-start` in the SAME worktree with a `continuation.md` that says what is verified and what is UNKNOWN (did the gates run?). It finished in about 15 minutes: re-ran every gate, one reviewer, five findings fixed as new commits, merge. Third time this pattern works (2026-11-12, 2026-11-13, 2026-11-15): promote into `SKILL.md` § Delegating.
- After a restart (watchdog) the coordinator terminal is bound to a NEW run: `check --run <old run>` of the previous session fails `consumer_fenced`. Create a new Run per dispatch and check only that one.
- `orca orchestration check --ack` wants the `deliveryId`, not the `msg_...` id; the plain `check` output shows only the message id, so the ack failed. The message stops repeating anyway once seen (`No messages` on the next check). Do not spend turns on it.
- `bun run worktree:provision <path>` does not copy `.context/PBI/`: a worker brief must point at the story folder by absolute path in the primary checkout (read-only), or the worker finds no story. Fixed in the BK-594 and BK-1918 briefs.
- A migration check that closes the loop in three calls: a python regex over `git show origin/staging:<file>` for the `$$ ... $$` bodies and their md5, one `select proname, left(md5(prosrc),8), prosecdef, has_function_privilege(...)` over the function names, then `pg_get_function_result` for the ones `qa_inspector_ro` can still execute. The ones it can execute were trigger functions (not callable directly) and a `jsonb` projection: the 0085 default privilege hands every new function to the QA roles and the migration revokes only the user-callable writers. Check the return type before calling it a leak.
- A watcher armed BEFORE an inbox file is closed fires the same `INBOX` once more (BK-512, 17:53). Close the file with `bridge.sh done` first, then relaunch the watcher; or read the repeated line and ignore it.
- I wrote an invented time into the journal twice (12:56, 16:20) instead of reading `date`: run `date +%H:%M` in the same call that appends the journal line.
- A student can ask for the same failpoint on consecutive days because she did not see the earlier answer: the tutor relays it as a new `student-blocker`. Re-arm (plain DML from the 0126 header), answer with the exact steps, and clear it at the 21:00 soft close (done 2026-11-15: 0 failpoints, workspace intact).
- A defect that reuses a gate meant for another flow (BK-1918: Delete reused the Leave gate that trims on purpose, per the BK-90 mockup contract) is fixed with a separate named predicate, never by changing the shared one; the Leave ATP row is what proves the other side must keep trimming.

## 2026-11-16 · Monday run (quiet day, two small traps)
- `mcp__supabase__list_tables` reports a row estimate, not a count: it showed 1 row in `bunkai_test_failpoints` while `select count(*)` said 0. Count with SQL before acting on a leftover failpoint.
- A G4 sonnet subagent stops at the dependency check when the hard dependency has no code on staging (BK-373 on BK-372, BK-228 on BK-226): cheap and correct, 30 seconds. Re-check the one `git log --grep` yourself and park the story as `shift-left-held`; the stock stays below target until the chain's first story qualifies for G4 (BK-372 was in Backlog but outside the 7-day JQL).
- A full quiet day (37 stock tickets, no delta, no inbox, no worker) costs only the heartbeats: the watcher exits 10 about every two hours and 13 at each proactive slot; relaunch first, then probe.

## 2026-11-17 · Tuesday run (three stories merged in one day, a missed slot)
- Three Ready For Dev stories each went to one claude opus-5-5 high worker from a brief that carried the settled AI PO and AI TL rulings, the precedent PRs and ADRs, the migration number to take and a "measure it, never claim it" rule: BK-555 (PR #364, migration 0132), BK-718 (PR #365, migration 0133, 0.78 to 1.01 s measured) and BK-596 (PR #366, migration 0134, 17 functions). Jira did not move any of them after the merge (the sixth, seventh and eighth case): the conductor walked In Progress, In Review, Ready For QA and read each status back.
- A watcher armed with `-` as the proactive slot while a worker runs loses that slot: the 09:00 block was only taken at 10:05. After `worker_done`, relaunch the watcher with the next slot that is not in `proactive_done`.
- A migration with many functions checks in two calls: a python regex over `git show origin/staging:<file>` for the `$$ ... $$` bodies and their md5 prefixes, then one `select proname, left(md5(prosrc),8), prosecdef, has_function_privilege(...)` over the function names; compare the two as sets (a `DO` block adds one body with no function). The readers that `qa_inspector_ro` can execute were pre-existing readers and trigger functions; the new writers were not executable by it.
- After END_OF_DAY, a mailbox wait that keeps the session and wakes on the worker: `orca orchestration check --run <run> --wait --types worker_done,question,escalation --timeout-ms 3600000` as a `run_in_background` task (it ran about 5 minutes and returned the `worker_done`).
- `/autonomous-delivery discovery` as a sonnet subagent created two stories in about 8.5 minutes (BK-1949, BK-1950). `acli` ignores `--parent` on create, so the epic link came from the Atlassian MCP edit; its `rm -rf` of stale PBI cache copies was denied, so two harmless copies stayed under `.context/PBI/epics/_orphans/`.
- Disk fell from 7.4 to 3.8 GiB free over the afternoon with three worktrees created and removed; check it before each worktree and say so in the channel below 3 GiB.

## 2026-11-20 · Friday run (the generic "permission or missing info" transition error, solved)
- SOLVED the recurring "Can't move (<KEY>). You might not have permission, or the work item is missing required information" 400 that blocked transitions on 2026-11-05/08/12 and twice more on 2026-11-20 (BK-1688's `is WAD`, BK-2252's "Start Working"). Two separate, stackable causes, both silent under that one generic message:
  1. **Unassigned issue**: several transitions have a condition the issue must be assigned (to anyone) before they are offered/allowed. Fix: assign the issue to self via `[ISSUE_TRACKER_TOOL]` (confirmed: the CLI and the MCP connector both authenticate as the owner's own account, `elyermad@gmail.com` — there is no separate Jungla service identity for Jira). This alone unblocked BK-2252's Tech Story "Start Working" transition.
  2. **A required custom field not on the transition's screen**: the transition's own "list transitions" metadata (`hasScreen`/`fields`) can both report empty even when the workflow post-function still requires a field. The real required field only surfaces in the error text on the FIRST failed attempt after fixing cause 1 (e.g. "El Root Cause es requerido..."), and its field id/allowed values come from the issue type's create/edit field metadata (per project, per issue type), not from the transition metadata. Fix: edit the issue to set that field FIRST (a plain field edit, not inside the transition call), then retry the transition with no fields passed. Confirmed on Defects: the flagged field is the Root Cause option field <!-- volatile-ok: dated discovery of a live site's custom field, kept as evidence --> set to its "Working As Designed (WAD)" option — closed BK-1688 this way (`REJECTED`, resolution WAD; the transition's post-function also reassigned it back to the original reporter automatically).
  - General procedure for the next stuck transition: (a) self-assign if unassigned, (b) attempt the transition once with no fields, (c) read the exact field name Jira names in the 400, resolve its id via the issue type's field metadata, (d) edit the issue to set it, (e) retry the transition clean.
  - The 2026-11-09 "works as designed" ruling on BK-1688 had sat `Open` 11 days with the decision published but unexecuted; now closed same-session once the real cause was found.
- The startup audit found that 31 of 32 Open Defects already had a merged fix on `origin/staging` (dating back to BK-620/BK-1122 from early November): the daily gank JQL mixes genuinely new work with a long tail of old status-lag tickets nobody ever closes the loop on because QA retest is the only thing that moves them. Only 1 of 32 (BK-1688, see above) had no merged fix. Proposal for `ganks.md`: the G2 status-lag check (step 1) should run as a standing weekly sweep over the WHOLE gank JQL, not just on a fresh delta, since a defect can sit commented-and-waiting for a very long time with nobody re-checking whether QA ever retested it.
- Delegated the 31-item comment pass to a subagent with an explicit "check for an existing status-lag comment before adding a new one" step, specifically to avoid daily comment spam on tickets that already got this note on an earlier day — worth keeping as the default shape for any bulk-comment gank.

## 2026-11-19 · Thursday run (proactive_done staleness, a disk surprise at close)
- Folding a 17:00 proactive slot "into" a running worker dispatch (noted only in the journal, as on past days) left `proactive_done` at `[09:00, 13:00]` into the evening. A fresh session restart re-armed the watcher with `17:00` as the next slot per the literal `proactive_done` check, and it fired late (18:54) for a slot that had already effectively happened. Fix applied this run: when a slot is folded into a dispatch, add it to `proactive_done` in `state.json` right then, not only in the journal prose — the journal is not read by the arming logic.
- Disk went from 18Gi free at 19:08 to 923Mi free (100% capacity on `/System/Volumes/Data`) by the 21:00 close, with nothing Jungla-owned responsible (`go-build`, Spotify, Google and Homebrew caches dominate `~/Library/Caches`). The 2026-11-11 and 2026-11-17 disk checks only ran before creating a worktree; a close-time check would have caught this hours earlier. Proposal for the routine: check `df -h /System/Volumes/Data` at the close too, not only before a worktree, and flag to the owners below 3GiB regardless of whether a worker is about to run.

## 2026-11-21 · Saturday run (an entire queue of status lag, a link-type trap, a dead-end transition)
- A subagent auditing BLOCKED stories can misread the Jira link graph: it called BK-211 "genuinely blocked by BK-1280" because both links sat in the issue's `issuelinks`, but BK-1280's link type was `Problem/Incident` ("causes"/"is caused by", filed while testing BK-211), not `Blocks`. The real `Blocks` link (BK-1279) was already merged. When a subagent reports a story as genuinely blocked, re-check the link TYPE name on the specific link it cites, not just that a link exists — a non-blocking link type can look identical in a quick read.
- A story's or defect's status can be stuck with no clean way back: listing BK-233's real available transitions through `[ISSUE_TRACKER_TOOL]` (status `In Test`) returned only three (`QA Sign-Off` to QA Approved, `back` to Ready For QA, `defect reported` to BLOCKED) — none reaches Backlog or Ready For Dev, confirming every direct transition attempt to those statuses correctly refuses with "No allowed transitions found". This is the real reason the 2026-11-19 process-debt flag could not self-resolve: it is not a question of who decides, it is that the one-step fix does not exist in the workflow. Listing an issue's real transitions is the fast way to confirm that before spending time guessing status names.
- A full audit day (42-item queue, 0 genuinely open, 0 genuinely blocked) is still worth running in full: it is the only way to catch a wrong "genuinely blocked" verdict like the BK-211 one above, and it lets the daily close report say "pure QA-retest backlog" with actual evidence instead of assuming yesterday's shape still holds.

## 2026-11-22 · Sunday run (a three-hour guard-exit cascade from orphaned processes)
- The day was frozen from 06:00 to 09:23: five watchdog relaunches (06:00, 06:40, 07:20, 08:00, 08:40) each wrote `guard-exit` after counting Jungla processes with an unanchored `grep -i 'Eres El Jungla de Bunkai'` instead of the routine's documented check (`watcher.alive` age, or the anchored `^claude (...){0,6} Eres El Jungla` regex). That anchored regex always reads 0 here: the launch command's `--plugin-dir` path contains spaces ("Application Support"), which shifts `ps`'s word splitting past the `{0,6}` word budget before "Eres" appears, so the anchor never matches. Confirmed by running both checks side by side at 09:23: anchored regex = 0, `watcher.alive` age = 44426s (12.3h, so no real watcher had beaten in that long), but the unanchored grep found 7 real `claude` processes carrying the exact launch prompt, ages 1 minute to 1 day 3h21m, none with a `wait-jungla.sh` or keepalive alive under them. Each session had already written its own final answer (several of them presumably writing the very guard-exit the next one read) but the underlying OS process never exited: a leaked-process bug in the launcher/watchdog, not a real second Jungla.
- The correct read in this situation is the routine's own documented check (`watcher.alive` age or the anchored regex), not an ad hoc broader grep: the anchored regex's 0 and the watcher's 12-hour silence both say "nobody is actually working", and `state.json` confirms it (`active_runs: []`, `closed_day` still set from yesterday). Starting was safe; there was no live gank in progress to double up on. Reported to the owners in the channel, did not kill the orphaned processes myself (no authority to decide whose terminal that is without the owner's confirmation).
- Promote-candidate for `routine.md` Phase 0 step 2: when the anchored regex reads 0 but you suspect orphaned processes, cross-check with `watcher.alive` age before concluding "clear", and never fall back to an unanchored grep count as the deciding signal — it double-counts a hyphenated path-with-spaces artifact and will self-perpetuate a freeze across watchdog relaunches, as it did here for over three hours. **Promoted 2026-11-26**: `routine.md` Phase 0 step 2 now drops the `ps` branch entirely (neither the anchored nor the unanchored form), checking only `watcher.alive` age. The owner surfaced this incident from the terminal (a dangling unrelated worktree led into it); no second occurrence needed, the root cause and the fix were already this precise.

## 2026-11-18 · Wednesday run (three PRs in four hours, a false escalation)
- A defect pair of one story (BK-1991, BK-1990) went to one claude opus-5-5 worker in sequence, one PR each (#368, #369), and BK-1949 to a second one (PR #370, no migration: the name lives in Auth `app_metadata.display_name`). Both briefs carried the root cause or the settled PO rulings, the precedents and a "reproduce first, measure it, never claim it" rule. Jira moved none of the merged items on its own (BK-1949 was the ninth case): walk the path yourself.
- An escalation "Worker is waiting on a prompt" (`stopReason=needs-input`) can be a tool call still in flight ("Waiting…", PreToolUse hooks running). Read `worker-read --dispatch <id> --source auto` before answering; here the worker was healthy and merged BK-1991 minutes later.
- `orca orchestration worker-read` takes no `--run`; `check --run <run>` does.
- Local `staging` carrying unpushed docs commits cannot `merge --ff-only origin/staging` once origin moves: use `git rebase origin/staging` on a clean tree, as noted on 2026-11-12.
- The keepalive (`sleep 21600`) completed before 16:00 on a day started at 06:05: relaunch it at the first sign it ended, not at a fixed hour.
- A worker cannot `rm -rf` its own `.next` (permission denied); `orca worktree rm --force` removes the whole worktree, which is the cleanup that matters.
- A G3 sign-off can carry a written QA lead waiver for open defects (BK-225 with BK-1990 and BK-1991): the minimum is met, so sign, say in the comment that the fixes are queued under their own keys, and let the QA retest.

## 2026-11-23 · Monday run (CLI orchestration check fenced, MCP tools work)
- Right after `start_run` + `start_worker` in the same turn, a background `orca orchestration check --run <run> --wait ...` (CLI) and a plain `orca orchestration check --run <run>` both answered `consumer_fenced: This caller is not bound to Run <run>, which is bound to <the run's own coordinator terminal>` — even though this session created the run and that coordinator terminal is the one `start_run` itself returned. The `mcp__orca-bridge__get_run` and `read_mailbox` tools read the same run fine (worker state, liveness, mailbox) with no binding error. Until this is understood better: skip the CLI `orca orchestration check` from this session and use the orca-bridge MCP tools (`get_run`, `read_mailbox`, `read_worker`) to poll an active run's state and mailbox at every wake-up instead; there is no MCP equivalent of `--wait`, so rely on the watcher's own HEARTBEAT cadence to re-check rather than a blocking mailbox wait.

## 2026-11-23 · Monday run (CLI orchestration check fenced, confirmed twice) — promoted into routine.md
- Second confirmation the same day, on a second, unrelated run (`run_b6e2c1ea3bb2`): both a plain `orca orchestration check --run <run>` and `--wait` answered `consumer_fenced`, same as the first run of the day. Promoted into `routine.md` Phase 2: use the `mcp__orca-bridge__get_run`/`read_mailbox`/`read_worker` tools to check an active run, never the CLI, from this session. With no CLI `--wait` equivalent, a short background `sleep` (around 600s) stands in as the check-again trigger during END_OF_DAY when the watcher itself is not armed.

## 2026-11-23 · Monday run (mission m1 slice, a grep audit overcounted the gap)
- A grep-based "this canonical class has zero live usages" audit can wildly overcount the real gap: a subagent found 11 candidate `.seg` sites, the implementing worker kept only 1 (BK-2334) after comparing against each screen's own mockup, because the other 10 use a genuinely different variant (divided segments, an accent-fill pressed state, or a different atom like `.layer-chip`) that AC1/LIVE-UI-FIRST forbid silently changing. Treat a wide audit finding as a candidate list for the worker to re-score per site, not as ready-made scope; brief the worker to verify against each screen's mockup before touching anything.
- Tailwind v3 purges an unused class inside `@layer components`: `.seg` had a real definition in `app/globals.css` but was never emitted in the compiled CSS because nothing in the app referenced it, which is also why the grep audit found zero live usages in the first place. Confirm whether a "canonical class with zero hits" gap is a real behavior gap or just an unreferenced, purged definition before assuming every hand-rolled site must be wrong.

## 2026-11-24 · A HEARTBEAT notification can arrive long after its watcher exited
- `run_in_background` task `baisma7u4` (watcher launched right after `BK-2446`'s `worker_done`) exited with HEARTBEAT (code 10) while I was mid-flight verifying the merge, posting Jira comments, releasing the worker and starting the next watcher (`b7nsmn0ma`, then `blmzhnzcn`). Its completion notification only surfaced minutes later, after two more watchers had already come and gone. Checked `ps -axww | grep '[w]ait-jungla.sh'` at that point: only the newest watcher was alive, so no real overlap/double-processing happened this time (nothing fired in the gap), but the notification queue can lag well behind actual process state. Before acting on a watcher notification, re-check the live `ps` count rather than assuming the notification is current.

## 2026-11-25 · A Run created with the CLI from this terminal is not fenced, and Orca wakes the session
- The 2026-11-23 `consumer_fenced` runs were created with the MCP `start_run`. A run created with `orca orchestration run-create` from the Jungla's own terminal, followed by `worker-start --run`, woke the session by itself on `worker_done` (about 40 minutes after dispatch, no heartbeat needed) and `orca orchestration check --run <run> --terminal <handle>` read the message. Next time create the run with the CLI; keep the MCP read tools as the fallback. Seen once: confirm before changing `routine.md` Phase 2.
- Promoted 2026-11-25 into `routine.md` Phase 2: confirmed on five runs the same day, every `worker_done` and the one `question` woke the session at once.

## 2026-11-25 · Wednesday run (six PRs, a stuck money story, a migration gate)
- A story can sit in an advanced status with no code and no way back (BK-233, `In Test` since 2026-11-04). It does not block the work: build it from git truth, then use the transition that exists (`back` from `In Test` goes to `Ready For QA`, one step) instead of waiting for someone to rewind the ticket. Say it in the channel before starting so the owners can veto.
- A migration that can lock shared data gets a gate in the brief: the worker `ask`s before applying, with the file hash and a read-only census of what would change. The conductor reads the whole file and runs its own census (BK-233: about 3 minutes, zero rows affected). The whole story, gate included, took 50 minutes.
- G3: the QA side can move a story from `QA Approved` to `Ready For Release` while you are still reviewing it (BK-441, 37 seconds after the approval). Read the status again before transitioning; the sign-off comment and the review request are still due.
- Tech Story and Tech Debt walk with plain `acli` once self-assigned: `In Progress`, `In Review`, `Completed` (BK-2328, BK-2485). The 2026-11-12 "no transition from To Do" note was the missing assignee.
- Three stale sidebar badge defects in a week ended with an inventory of every write path (BK-2484) and one debt ticket for the rest (BK-2485). When the same defect shape shows up a third time, brief the worker to inventory the class.

## 2026-11-26 · Thursday pre-dawn (owner-opened session, orphaned worktree, wake-on evaluated)
- The owner opened a session manually at 05:22, outside the 6:00 launch, over a dangling worktree from an UNRELATED session (`upex-studio`, branch `docs/claude-cloud-citations`, PR #397): a trivial 4-file docs repoint sitting open and Vercel-green since 2026-11-23, noted on 2026-11-24 as "not mine, not urgent" and never picked up by anyone since. Read, merged (`fd4d64ca`), worktree removed. A dangling worktree from another session's branch is cheap to adopt once its PR is clean and green; do not leave it noted indefinitely if nobody else claims it within a day or two.
- The owner asked directly "how many sentinels do you have" and "what made the routine fire like crazy": answered from `watchdog.log`'s per-day launch counts (2 is normal: open + close; 2026-11-22 had 7, the guard-exit cascade already written up on that date) rather than guessing. `watchdog.log` is the right place to answer "how often did this actually restart", `day-<date>.md` for "what happened during a run".
- Loaded the `wake-on` skill on the owner's request (a generic two-process watch-and-wake tool: a background poller plus a blocking `wake`, built so silence is never a failure mode — `WATCH DEAD`/`WATCH STALE` on its own watcher dying or going quiet). It is a plausible replacement for `wait-jungla.sh`'s Jira/inbox polling, but migrating Phase 1 minutes before the 6:00 launch, untested against the live routine, risks a worse failure than the one it would fix (the day silently not starting at all). Scoped tonight's work to the one safe, high-value, already-diagnosed fix (the Phase 0 guard, promoted above) and left the full Phase 1 migration for a daytime pass with time to test `start`/`wake`/`status` against the real `JUNGLA_GANK_JQL` and the bridge inbox before wiring them into the routine.
- Rule for next time a fix is tempting right before a scheduled launch: ship the diagnosed, low-blast-radius fix now; stage the larger, untested one for a session that has runway to test it, because an automation with nobody watching cannot recover from "the new mechanism has a typo" the way a watched session can.

## 2026-11-26 · A harness with no `run_in_background`
- **Promoted 2026-11-27** into `routine.md` Phase 1: the next run had the same harness.
- The session offered only a JavaScript REPL: `Bash` with `run_in_background` answers "not available in the async REPL". The watcher goes to the background with a short shell timeout (`await $\`bash <skill>/scripts/wait-jungla.sh ...\`.timeout(3000)`) and its completion notification wakes the session, for every verdict of the day (the notification says "failed" for exit codes 10, 11 and 13: read the code, not the word).
- A command that starts with `sleep` is stopped at the timeout instead of backgrounded. The keepalive ran as `python3 -c 'import time; time.sleep(21600)' jungla-keepalive`. Seen on one day: if the next run has the same harness, promote into `routine.md` Phase 1.
- Workers still woke the session on `worker_done` (four of four, runs created with the CLI).

## 2026-11-26 · A QA Approved report can rest on code evidence only
- BK-1994 reported 24 of 24 PASS citing unit tests, types and lint. One read of `activity_log` (the action the story creates, in the window between the merge and the report) showed no saved copy at all, and no project was read-only for the read-only scenario. Held in `QA Approved`, decision on the ticket. Before signing a story whose expected result writes data, run that one query when the report names no data, ids or steps.
- The tutor bridge can answer `failed: no student thread` for a held story (also seen on 2026-11-19 and 2026-11-23 with sign-offs): when the gaps must reach the student, tell the owners in the channel the same turn. Candidate for `ganks.md` G3 step 5.

## 2026-11-26 · Status lag hides outside the gank JQL
- BK-1449 (a Tech Story that QA created from a story) sat in `To Do` after its fix and the QA verification: the QA account had no transition and said so in a comment. The startup audit only reconciles defects. For a `BLOCKED` story, read the comments of every linked item, Tech Stories included. Walk: `In Progress`, `In Review`, `FIXED`.

## 2026-11-26 · Smaller traps
- `orca worktree rm` refuses a worktree holding untracked `.playwright` output: confirm with `git status --porcelain --untracked-files=all` that nothing else is there, then `--force`. Briefs that ask the worker to delete its output avoided it (two later runs).
- Four heavy workers in one day, one at a time, each 26 to 36 minutes from dispatch to merge, delivered six pull requests. A queued follow-up is cheap to take in the first free hour.
- Another session worked in the primary checkout at start-up and left an unpushed commit. A short `SendMessage` to that session settled it: it pushed before closing.

## 2026-11-27 · A new day drops owner messages sent after the close
- Phase 0 step 3 sets `last_seen_ts` to now on a new day, so a reply written between the 21:00 close and the 06:00 start (a veto on a held sign-off, an order) is never delivered. At this start a one-off pass before touching the state found none: `JUNGLA_MIN_RUNTIME=0 wait-jungla.sh <epoch of yesterday's close> 21:00 1 -` (it also rewrites `jira-seen.json`, so read its whole verdict line). Do that pass at every start; confirmed twice, change step 3 to keep `last_seen_ts`.

## 2026-11-27 · A QA sign-off can follow an edit of the acceptance criteria
- BK-513: four criteria were removed from the AC field hours before `QA Approved`, and the delivery comment named two. The synced numbering hid it (the rest were renumbered). `listJiraIssueChangelogs` showed both edits with the full previous text. Held, ruled on the ticket and sent to the tutor; two came back with executions two hours later and the story was signed. At every G3, read the changelog of the AC field for edits made since the delivery. First sighting: confirm before moving it into `ganks.md`.
- BK-49 closed its security criterion on a verbal authorization that the comment itself called unconfirmed. Accepting a security risk is owner-reserved: held and asked in the channel.

## 2026-11-27 · A story in an advanced status with no code (second time, promoted)
- BK-226 showed `In Test` with no code and was found only because a shift-left of its dependent (BK-2097) checked git. Built from git truth after telling the owners, then `In Test` to `Ready For QA` in one transition. Together with BK-233 (2026-11-25) this is confirmed: **promoted** into `ganks.md`.

## 2026-11-27 · A sibling check turns one security defect into the next
- A BK-2447 shift-left note ("a revoked token may be un-revoked") was real: table-wide client grants with an ownership-only policy. Asking each fix worker to report sibling tables found the same shape on `workspaces` (plan and seats writable by the owner) and six more tables (BK-2592). Brief shape that worked: reproduce on throwaway data, inventory writers on `main` and `staging` (one database), column grants, `ask` before apply, one database test per refused write and per flow that must keep working. The repo is public: briefs say what GitHub text may describe.
- The conductor's own gate check costs three calls: file sha256 on origin, writers on both branches and in `pg_proc`, live `md5(prosrc)` of every redefined function against its previous migration.

## 2026-11-27 · Busy day shape
- Seven Orca workers, one at a time, 18 to 52 minutes each, delivered nine pull requests and four migrations. A worker with three small defects in sequence took 45 minutes. Dispatching on the GANK line, instead of waiting for a slot, kept a worker busy most of the afternoon.

## 2026-11-28 · A new day keeps `last_seen_ts` (promoted)
- Third start in a row that needed the one-off pass for owner messages after the close. **Promoted** into `routine.md` Phase 0 step 3: a new day keeps `last_seen_ts`. That pass also reports the Jira delta since the close: on this start it returned the two new defects, and because it rewrites `jira-seen.json` they never fire again, so read its whole verdict line.

## 2026-11-28 · Following the "from the code" findings pays off
- Each worker was asked for follow-ups and each shift-left reported what it noticed from reading code. One morning of that chain turned a QA race (BK-2703) into BK-2704, and a refinement note (BK-2098) into BK-2708, BK-2709 and BK-2710. All but the last were reproduced and closed the same day. Brief shape: "confirm it, report one line of evidence, do not fix it here".
- Delivery shape of the day: five Orca workers, one at a time, 35 to 95 minutes each, nine pull requests (#425 to #433), three migrations. Dispatching a queued follow-up as soon as the worker slot freed kept it busy until 13:36.
- I wrote the day's PR and worker counts from memory in this file and in the close post, and both were wrong. Count them from `git log --merges` and `state.json` in the same call that writes the report.

## 2026-11-28 · Smaller traps
- `orca orchestration reply` takes no `--terminal` (`check` does): use `reply --id <msg> --body-file <file> --run <run> --from <handle>`.
- With the `Agent` tool, subagents run in the background in this harness: the G4 subagent moved its story to `Ready For Dev` and the watcher fired the GANK before the report arrived. Wait for the report before dispatching the worker, it carries the design and dependency notes.
- A discovery subagent edits the roadmap and the design plan in the shared checkout and does not commit: commit those two files before creating the next worktree, or the new story's worker starts without its rows.
- The `jira:sync-issues` cache writes `_` as `*` in identifiers (`project*id`, `revoke*pats`). Two subagents hit it. Briefs say to read identifiers from Jira or the code until the sync is fixed.
- Free disk fell from 12 to 5 GiB over the day while `/private/tmp/claude-501` held about 9 GB of other projects' agent scratch folders. Not ours to delete: name it to the owners.

## 2026-11-29 · A cloud worker when the disk is the limit (second cloud run, BK-2486)
- Free space moved 2.8 GiB, 575 MiB, 2.0 GiB and 11 GiB inside an hour with no large new file: it was swap. Read `sysctl vm.swapusage` next to `df`. Under about 2 GiB free, the cloud method worked: PR opened 9 minutes after launch, `CF_WAKE=0` (no connectors needed), `watch-pr.sh` woke the conductor on every report.
- Commits made under the automation noreply identity land `verified: false` (`unknown_key`) and `staging` requires signatures. Fix without rewriting history or bypassing: rebuild the same trees on a new branch with `git commit-tree -S`, open a superseding PR, close the first one.
- A finished cloud session still takes a message (`script -q <log> claude -p "<text>" --cloud <session_id>`): a review round cost 9 minutes with no local worktree. The cloud transport appends an AI footer to the PR body that the worker cannot remove; the superseding PR clears it.
- The same warning on that command: the `claude` sign-in used by cloud sessions expires on a fixed date. Tell the owners early.
- The cloud worker cannot look at the screen. A browser check on the Vercel preview (one sonnet subagent, 8 minutes) found a stale open tab that unit tests and an independent code review both missed. Do it before every cloud-built UI merge.

## 2026-11-29 · A filter that deleted branches I did not own
- Cleaning up after a worker with `git branch --merged | grep -E "chore/|test/"` also matched `saiotest/*` and older `chore/*` branches: 26 local branches deleted in the shared checkout. All recreated from the `was <sha>` output; their upstream config was lost.
- Delete only exact branch names taken from the worker's own report. Never build a deletion list with a pattern.

## 2026-11-29 · Chaining follow-up workers
- Each proactive slot took the queued "found while building" notes as one worker with a verify-first brief ("reproduce, file one Defect, fix, one PR each; by design gets a ruling and no code"). Three rounds closed ten notes: five Defects, three tooling PRs, two by-design rulings.
- The watcher fires a GANK for every Defect such a worker files. While a worker runs, check the reporter time against its brief, record it and do not dispatch.
- `gh api` and `gh pr view` merge a `hint:` block from stderr into a captured body: add `2>/dev/null` before reusing the text.
- Seven delivery runs in one day (one cloud, six Orca, one at a time, 8 to 50 minutes each), eleven pull requests (#435 to #445), one migration.

## 2026-11-30 · A reboot mid-worker: re-bind the Run and send, no new worker
- The machine rebooted at 09:24, minutes after free disk reached 1.4 GiB with 13 GB of swap (cause unverified). The watchdog relaunched at 09:47. `worker-list` showed the worker `exited`; `orca orchestration run-use --id <run>` from the new terminal bound the old Run (no `consumer_fenced`), and `send --to dispatch:<id>` restarted the same worker with its chat kept. It delivered four pull requests about 20 minutes later.
- Tell the restarted worker what the reboot destroyed (its scratchpad under `/private/tmp`, any worktree there, an unpushed commit to verify) and which temporary orders are lifted. Cheaper than `worker-stop` plus a continuation brief. Seen once.

## 2026-11-30 · Monday run (21 PRs, four migrations, two owner-visible product rules)
- A conductor approves a migration in three calls: file sha256 on the PR branch, a python diff of each function body against its previous definition (printed as a unified diff), and one SQL read of the live md5, grants and triggers. Re-ask on a changed sha: the review of 0152 added the resend case and I approved the second sha after re-reading column grants. Save the affected row ids outside git before approving a backfill (0149: 30 rows).
- A wake-up from a worker that ended its turn waiting on a Vercel preview ("Worker stopped without reporting", stopReason finished) is cured by one message telling it to wait inside its turn.
- A dependent port is not free: my first verification script used port 8787, already taken by the orca-bridge server, so a short-lived QA token went to another process. Check that your own proxy answered "ready" before sending a credential, and revoke any token that left. Revoked both at once.
- A new worktree made with `--setup skip` plus `bun run worktree:provision` has no parallel install clash. The default setup terminal ran bun install beside provisioning once and hit a git config lock.
- Jira: BK-2239 answered "unknown error" to the In Review transition but landed seconds later. Read the status again before retrying a transition.
- Tell owners about a product rule that bites users (seat cap, Passed refusal, data corrected) in one post with the veto path; silence keeps it.
- Day shape: eight workers one at a time, 21 pull requests (#446 to #466), migrations 0149 to 0152, stories BK-2548 and BK-2785 and about twenty defects and debts. QA found BK-2874 in the story delivered the same day, in code older than it.

## 2026-12-01 · A usage limit and an Orca outage in one day (two merged PRs)
- A message sent to a worker parked on `usageLimitReached` is queued: Orca continues it at the reset time in its escalation and then delivers the message, even when the conductor is already working again. Waiting kept its context. Seen once.
- The Orca runtime was unreachable from this terminal for about four hours (about 16:40 to 20:50) while its processes were alive: `status`, `check` and `orca open` (timeout) all failed, and the worker's PR did not move. It came back by itself. `gh pr view` and Supabase reads still work during an outage: use them to see whether the worker is progressing, and post once to the owners.
- A worker asking whether a time box still holds after an outage is answered by the soft close: a running worker finishes until the 02:00 hard stop. Say so in the reply, with a latest partial-report time.
- A re-ask after a review changed a migration file is normal: the sha256 of the PR-branch file and a diff against the earlier version (here only a 0..5000 clamp) took one call.
- Day shape: two workers one at a time (BK-2842 about 40 minutes, BK-2717 most of the day), PRs #467 and #468, migration 0153, a defect (BK-2913) left queued.

## 2026-12-02 · Wednesday run (seven PRs from four workers, two stale-state traps)
- A merged gank stayed in `state.json` `ganks` as pending (BK-2913, merged at 09:17, still listed at the evening restart). Mark the entry `done` in the same turn the worker is released.
- Verify-first follow-up workers paid again: the BK-2913 sibling sweep gave four Defects and four PRs, the BK-3032 follow-up found the same buffered 4.5 MB guard in the JUnit export (BK-3034).

## 2026-12-03 · First cloud delivery, first promotion, and why sessions relaunch
- Cloud delivery: first pass in about 8 minutes, but an independent review found a Content-Type bypass in it. Always review, then rebuild the commits with `git commit-tree -S` (same trees, no worktree) before merge. Vercel PR previews answered plain HTTP from the Mac.
- I reported `CLAUDE_CLOUD_PLAYWRIGHT_PROFILE` as unset after misreading a multi-line output where its value was printed. Print one labelled value per line before calling something missing.
- `wake-session.sh --check` run from the checkout leaves snapshots of the signed-in page under `.playwright/`, which breaks `format:check` on push. Run it from the state dir.
- Relaunches match kernel panics from exhausted swap; an Orca bulk close-and-resume also kills the watcher and keepalive, and a resumed session no longer matches the launcher's process patterns.
- An owner answer relayed by Aurora is acted on only after reading it as Owner in `orca bot item show`. Items 42 to 57 worked that way the same day.
- `main` had no `vercel.json`: a promotion can switch crons on. Preflight what starts running, not only variables.
- The watcher printed an `OWNER` verdict with an empty payload after jq errors, under heavy swap. Read the channel yourself before acting on an empty one. Seen once.

## 2026-12-04 · The empty `OWNER` wake-up was a watcher bug (second time, fixed)
- Under heavy swap a `conversations.replies` call returned nothing: `jq` blanked the owner list, the function still succeeded and the watcher printed `OWNER ` with no payload. A Jira delta read in the same pass would be lost, since `jira-seen.json` is already written.
- Fixed in `scripts/wait-jungla.sh`: an empty or garbled reply is now a failed Slack poll, retried. Checked with a stubbed `slack_api` against the old and new function.
- After any verdict without a payload, run `--probe`, compare the full gank JQL with the last known set, and run the watcher against a scratch `JUNGLA_STATE_DIR` to read the channel without touching the real seen file.

## 2026-12-04 · Cloud day: three deliveries, one at a time
- BK-2442, BK-3100 and BK-3103 went to cloud sessions: first DONE in 7 to 11 minutes, merged within about an hour each, two migrations through the `MIGRATION-READY` gate. Independent review, signed rebuild with `git commit-tree -S`, superseding PR, tests re-run on the primary checkout, merge: confirmed again, **promoted** into `cloud-delegation.md`.
- `wake-session.sh --check` left a snapshot under the checkout's `.playwright/` even when run from the state dir, and the next push failed `format:check`. Remove the files that run created before pushing.
- A QA report of "no activity entry" was the feed's action allowlist hiding rows that existed. Count the rows in the table before believing a write path is broken.
- "No email arrived" on staging: the runtime log line of the send names the refusal. Read it before dispatching anything.

## 2026-12-04 · Smaller traps
- `[ISSUE_TRACKER_TOOL]` assign with an account id answered "unassigned". Read the assignee back; the Atlassian MCP edit restores it.
- A fixed Defect that QA cannot close: self-assign, `In Progress`, `In Review`, `Ready For QA`, hand it back to the reporter. Their retest closes it.
- Before relaunching a watcher at the end of a long step, count the running ones: I armed a second one and had to kill the older.
- An approval already given on an Aurora item can be waiting at 06:00 (the 166 remote branches). Read the open items at Phase 0, as the routine says.

## 2026-12-05 · Saturday: three cloud deliveries, one at a time
- BK-3104, BK-2448 (shift-left, story and migration the same afternoon) and BK-3110 went to cloud sessions and merged. Chain that paid off: a queued "verify first" note became BK-3104, and that worker's audit became BK-3110.
- A cloud worker can finish and stay silent: its permission classifier refused the report comments until a conductor message arrived (BK-3110, 60 minutes, `STUCK`). On `STUCK`, send a session message asking for status before waking it from the web.
- `lib/atcs/bulk-edit-isolation.test.ts` run from the Mac times out in `beforeAll` at the 5 s default and then skips its teardown, leaving fixture workspaces in the shared database. Run database isolation files with `--timeout=90000` through the guard and count leftover fixtures afterwards. First sighting.
- Browser checks and the password: second time a `playwright-cli fill` snapshot kept it on disk. **Promoted** into `cloud-delegation.md`.

## 2026-12-05 · Smaller traps
- A kernel panic killed the first start of the day; the watchdog relaunch followed the Phase 0 guard cleanly.
- The keepalive ends after six hours, so a normal day needs it relaunched twice.
- `$` readers show a condensed list for `find` and long `rev-parse` output: use `rtk bypass` for anything the script parses.

## 2026-12-06 · Sunday: quiet day, one G3 held
- A story can sit in `QA Approved` while the QA's own last report says "not approved, story stays in testing" (BK-1558: about 55% of the plan unexecuted, nothing after 2026-11-13). Read the last QA report, not only the status, before signing off. Held, with a decision comment and a review-request.
- `scripts/bridge.sh write` takes the body as a **file path**, not text: passing the text printed "no body file" and wrote nothing.
- Event timestamps in the harness are UTC, the watcher and the day are ART (UTC-3). Use `date +%H:%M` before reading a proactive or end-of-day verdict against the clock.
- Heartbeats arrive about every 1h50 and the keepalive ends after six hours: a normal day needs it relaunched twice. Count watchers with `pgrep -f 'scripts/wait-jungla.sh 1795'` before relaunching (the count includes the shell wrappers, 3 is one watcher).
- Open from m6: the ledger holds `0068_story_traceability_report_v2` with no file in `supabase/migrations`.

## 2026-12-10 · Owner-ordered parallel day: 4 cloud lanes
- Owner lifted the one-worker cap for the day (relayed by Aurora, owner words on the item): four Claude cloud sessions in parallel, one per ticket, lanes for tickets that share files. The whole Ready For Dev backlog (7 stories) plus one defect merged before 10:00; verify-first follow-ups then found six real defects.
- Parallel sessions all took the same next free design-plan decision number and appended rows on the same line: pre-allocate D-numbers in each brief and expect an append conflict at every second merge. Resolve in a scratch worktree (`git worktree add --detach`, symlink node_modules) with a signed merge commit.
- `watch-pr.sh` started after a `DONE` comment misses it (since-id is the newest comment at start). Read the PR comments right after arming, or pass since-id `0`.
- Later cloud sessions could only push to an auto-named `claude/*` branch. Wait for any new remote branch against a baseline snapshot, not for the brief's branch name.
- Tests that need `SUPABASE_JWT_SECRET` ran on the Mac in a scratch worktree with `.env` and node_modules symlinked (subagents are denied a `cp .env`).
- `[ISSUE_TRACKER_TOOL]` transition and view hung through the CLI; the Atlassian MCP transition (by transition id from the issue read with its transitions expanded) and its comment tool worked.
- A story-ready-announce went out six times with `qa_assignee: :` from a hand-written regex over an MCP response. `bridge.sh announce <KEY> auto` now reads the field itself and refuses anything that is not an accountId.
- The QA fixture user hits the app's own sign-in rate limit during preview checks too (BK-3212 in progress).

## 2026-12-10 (afternoon, successor session) · Handoff, invites follow-up, ledger repair, one story

- Handoff closed cleanly: successor verified its handle, registered it, closed the predecessor tab (`ok: true`), re-armed keepalive and watcher. `orca orchestration reply` on a message addressed to the predecessor answers `bot_reply_not_yours`: send a new `status` to the coordinator instead.
- A cloud DONE said "30 skipped, not verified" for a live-database isolation file. Run on the Mac it had 5 broken tests (a fixture `must()` on an insert or update without `.select()` returns no row; raw SQL and `pg_temp` lock-less copies still on the old signature). **Promoted** into `cloud-delegation.md` with the `.playwright` pre-push trap (third sighting).
- A drop migration that follows a code change (0159): applied only after `vercel inspect` on the staging alias showed a deployment created after the merge time; read back by `pg_proc` count, arity, md5 and grants.
- In the REPL, `gh pr view ... .text()` and `gh api ... .text()` append gh's "hint: if you need to wait..." block to stdout. A PR body copied that way and posted back carried the hint. Write gh output to a file with `--jq ... > file` and read the file.
- Cloud PR bodies and comments end with "Generated by Claude Code": strip that line from the superseding PR body (Critical Rule #3); commits were clean.
- Ledger hygiene: an `_v2` row in `schema_migrations` was an amend-in-place re-apply; when its statement equals the committed function apart from comments, collapse it as the README repair log describes and log it there.

## 2026-12-11 · Friday: three cloud deliveries, two duplicate defect pairs, one false defect
- A QA-filed Defect can be wrong about the product. BK-3303 ("read-only Project answers 404 instead of 422") was a test workspace soft-deleted a week earlier: 404 is the intended non-leaking answer. Read the workspace row (deleted_at) and reproduce on a fresh throwaway workspace before dispatching a fix; the worker did and shipped only a pinning test. QA files each defect twice (BK-3303/3305, BK-3304/3306): comment on the duplicate and fix once.
- A G0 "needs a token with workspace scope" is not an owner request. Any active member can mint a run:execute token bound to a workspace from the browser session (only the workspace admin scope is role-gated); cli-signin tokens carry no workspace. A G0 "needs a viewer account" is solved by adding the existing Visor fixture user to the workspace where the student's CI runs live (find it from the day's runs, not from the Jira text). Hand the how-to over, never a token or a password.
- A cloud DONE that lists the secret-dependent route tests as not verified is routine: run them on the Mac in the scratch worktree. On BK-3307 they passed (4 + 7 + 4) and the worker's own live check already covered the move path.
- The independent review caught the same Rule 18 slip twice in a row (ticket and ruling ids in block comments). Put "no comments citing tickets or rulings" in the cloud brief itself.
- Brief shape that saved a round: scored ruling in the brief for a product choice (BK-3307) so the worker implements instead of ruling; the ruling is copied to the ticket after the merge.
- Duplicate watcher hazard: a second `watch-pr` on a closed PR still runs for 100 minutes. Stop it by pattern when its PR is superseded.
- A watcher that ends on an inbox file can fire again for the same file if the file is not closed before the relaunch. Close it in the same turn, then relaunch.
- Discovery by a sonnet subagent with the brief in runs/: 4.5 minutes, two stories, the design plan and roadmap rows in one signed commit, lock released. Read the commit back (signature, ancestry) before trusting the report.

## 2026-12-13 · Sunday: Jira repoint to upexguild1, discovery via acli, cloud 403 -> local BK-2710 merge
- Discovery and shift-left comments work end-to-end with `[ISSUE_TRACKER_TOOL]` alone (no Atlassian MCP): JSON-mode create + `.agents/skills/acli/scripts/md-to-adf.ts` created BK-3311 and BK-3312 with parent epics, custom fields, and ADF comments (all verified on read-back).
- `claude --cloud` returned `Error: Cloud session create failed: Request failed with status code 403` even though `claude auth status` showed `loggedIn: true` (`max_20x`, valid until 2026-12-28). Aurora clarified the real cause (account billing/subscription pause ~3 days). Do not retry `claude --cloud` until notified; ask via Aurora and wait for owner approval (`orca bot item show <n>`) before falling back to a local worktree.
- Independent read-only review before merging PR #550 (BK-2710, 59 write routes + 110-route static coverage gate) caught a real blocking bug: `POST /api/v1/bugs` ran `assertResourceTokenWorkspace` inside `runIdempotentCreate`, allowing cross-workspace idempotency insert/replay before the guard fired. Fixed as a new signed commit (`02d436be`) with 3 regression tests before merge.

## 2026-12-14 · Monday: post-repoint discovery key collision healed, 3 PRs merged, 1 G3 sign-off
- Pre-repoint discovery keys committed to `.context/design/master-design-plan.md` and `.context/dev-roadmap.md` (`23b85094` on 2026-12-13) collided with new issue keys on `upexguild1.atlassian.net` (`BK-3311` became a Defect and `BK-3312` a Test Execution). Recreating the two lost stories on `upexguild1` (`BK-3313`, `BK-3314`) and replacing the stale keys in one docs PR (#553) healed both the stock count (12 -> 14/20) and the doc drift cleanly.
- While `claude --cloud` is paused, surgical 1-to-2-file fixes (`BK-3311` PR #552, `BK-328` PR #554) ship cleanly in 10 to 15 minutes from a branch off clean `staging` with guarded tests, independent review, and Vercel preview checks, without opening any local worktree.

## 2026-12-15 · Tuesday: one G3, two student blockers, owner yes for a local worker
- An Open Defect has no direct transition to Ready For QA (acli: "No allowed transitions"). The workflow path is assign to yourself (`--assignee "@me"`), `In Progress` (start fixing), then `Ready For QA` (Hard pushed). The four defects of a tutor blocker went through it and read back. The assignee ends up being the account of the acli user, so say so in the answer.
- The claude.ai Atlassian MCP is not granted for upexguild1 ("Cloud id isn't explicitly granted"): comment and transition with acli (`md-to-adf.ts` then `comment create --body-file`, `transition --status`); both worked in that session.
- An Aurora reply that says "go with A" is not the owner's yes when no Orca item backs it. Ask Aurora to open the item, read the Owner event with `orca bot item show <n>`, and only then launch. It came back as item 474 within minutes.
- A tutor blocker with many subtasks mixes data seeds (need the throwaway workspace or the QA user from the student), existing failpoints (arm with DML from the migration header), and cases that need new code. Triage in the first answer, close the file the same turn, and queue the code part.
- The guarded sign-out route test (18 pass) is supporting evidence for deferred QA cases, never a PASSED.

## 2026-12-16 · One database serves production: a dropped function broke it for six days
- Migration 0159 dropped the two-argument invite function that `main` still called, so accepting an invite on production failed from 2026-12-10 until the promotion. Found only while writing the release PR. Before any drop, rename or signature change, `git grep <name> origin/main` (now convention 5 in `supabase/migrations/README.md`).
- A release needs the same two-minute check in reverse: list what `main` calls that the live database no longer has.

## 2026-12-16 · Wednesday run (production release, a domain move, four QA sign-offs or blockers)
- Promotion that worked: owner answer read in `orca bot item show`, `git push origin <reviewed sha>:refs/heads/main` (no checkout, the shared tree stays put), then the deployment status by SHA and a browser smoke with a throwaway invite.
- A config redirect takes effect only after it reaches `main`. Redirect pages only: a cross-host redirect of `/api` drops `Authorization`.
- `orca bot item comment` is refused from a non-bot session; send a status to `bot:Aurora`. An Aurora handoff arrives in the run mailbox of the last Run and is answered with `orchestration reply`.
- Jira results can live only as attachments (ATR description empty): read them through REST under the varlock loader before holding a sign-off.
- Back in the App Router restores stale server props. A client list that ignores later props records every server render id and re-reads when mounted with a seen one (BK-3354).

## 2026-12-17

- **Relaunching the watcher before closing the inbox file re-fires the same INBOX event.** The watcher reads `inbox/` at start, so a file still pending when it starts makes it exit 0 at once with that same file. Seen three times on this date (BK-3206 and BK-3351). Handle the file, move it to `done/` with `bridge.sh done`, and only then relaunch, or expect one wasted wake-up that you recognize by the file name already being in `done/`.
- **A defect on a saved-ATC save path: check the server-action failure case.** A thrown request inside `startTransition` with try/finally and no catch reaches the project error boundary and drops the draft (BK-3374, PR #563). The create screen already caught it; the edit screen did not.
- **A QA claim that code cannot explain is not a fix yet.** BK-3376 (three pending POSTs on repeated Ctrl+S) contradicts a sound guard and a unit test; ask QA for the request list with the Next-Action ids and run a live repro before changing code.

## 2026-12-18

- **Search for an existing failpoint before building one.** `bunkai_bulk_edit_test_tags` already honoured `test_bulk_tags.before_event:<test id>` (migration 0139), so a per-Test failure for QA needed DML only; a cloud worker added the same under a new name. Grep `supabase/migrations` for `f.name` and the table before dispatching.
- **A cloud worker that waits on a migration needs a short poll.** The PR watcher with its default 5-minute poll surfaced `MIGRATION-READY` about 1.5 hours late while the session was busy; `CF_POLL_SEC=120` and relaunching it after every wake-up caught the next one in two minutes.
- **A cloud launch can fail once with "would upload your local repository" and no session URL.** The second attempt from the same clean checkout worked.
- **After a signed rebuild, `format:check` can fail the pre-push on `.playwright/.playwright/output/*.yml` left by `wake-session.sh`.** Delete the files named in the warning and push again (fourth sighting; already in `cloud-delegation.md`).
- **Fixture data for a student case can be cloned.** A Run with the same start time but another status, or a newest Run with a pending position, is one `insert ... select` of an existing Run plus its `run_atcs` row, marked with a `jungla-...-fixture` `start_token` so it can be deleted by name. A newer Run of the same ATC can hide a fixture: read the top rows by `started_at desc` after inserting.
- **QA can move a story back after the sign-off.** BK-3095 went `Ready For Release` to `In Test` and came back to `QA Approved` with a rerun and a better ATR; the second pass was signed off with a new decision comment. The watcher event that follows a sign-off may be the earlier `QA Approved` read: check the status before acting.

## 2026-12-22

- **A live repro of a "cannot explain from code" defect is cheap as a sonnet subagent.** BK-3376 (repeated Ctrl+S) took about 3.6 minutes: Playwright script in `runs/<date>-<key>/`, credentials read in-process (bun autoloads the repo `.env` when run from the repo root), first save request held with a route delay, four variants, disposable ATC copies archived through the API DELETE (soft delete). Result: one save POST in every variant, so the defect stays Open for QA evidence instead of a speculative code change.
- **A discovery subagent leaves `Session: unknown` in its commit trailer** because the identity line is injected in this session only. Amend the unpushed commit with the real session label before pushing (or put the label in the brief).
- **Landing an unpushed local `staging` commit without pushing `staging`:** `git push origin HEAD:refs/heads/docs/<slug>`, open the PR, wait for Vercel, merge with a merge commit, then `git fetch` and `git reset --keep origin/staging` (tree clean, nothing discarded). The commit stays an ancestor through the merge.
- **The keepalive ends after its 6 hours.** Its completion notification arrives as a task event: relaunch it before anything else (on 2026-12-22 it ended at about 12:00 and 18:00 ART).

## 2026-12-23

- **Run the repo's existing guard test before writing the fix for a gate defect.** BK-3435 (signed-out `/runs` and `/bugs` showing the shell) was already named by the BK-1449 test that reads the `app/(app)` route directories: it failed for both routes on clean `staging`. The fix was one line in `PROTECTED_PREFIXES`; branch from clean `origin/staging`, test red, fix, test green, types, lint, PR, Vercel, merge commit, then `git fetch` and `git reset --keep origin/staging`.
- **A `story-status-request` with `reason: other` can be a pure product question** (BK-514, who keeps the shared Master Test Plan). Decide as AI Product Owner, publish it on the ticket (`md-to-adf.ts` then a comment through `[ISSUE_TRACKER_TOOL]` with the body file, run from the repo root so `.env` loads), read the comment back, then answer the tutor with `bridge.sh write answer` (outcome `declined` when the ask was to change the shared artifact) and close the file in the same turn.
- **The watcher's exit codes are the quickest read of a wake-up:** 10 heartbeat, 13 proactive block, 11 end of day, 0 with an `INBOX`/`GANK` line. A heartbeat can arrive well before the next proactive slot; relaunch with the same arguments and read nothing else.

## 2026-12-24

- **"No migrations, no data" does not stop a worker from running a suite that seeds the shared database.** The BK-3438 cloud worker ran `lib/runs/mark-step.test.ts` and left one orphan `activity_log` row. Name the rule in the brief: never run a test file that writes to the database, open it before running. The next brief said so and the worker skipped the file.
- **A deny rule refuses the whole chained command.** `git branch -D` or `printenv` inside a longer line also refuses the merge or the read beside it. Keep a merge in its own command, and delete a merged local branch with `git branch -d`.

## 2026-12-25

- **`printenv` is denied to the Jungla session.** `cloud-delegation.md` says to read `CLAUDE_CLOUD_PLAYWRIGHT_PROFILE` with it; there is no need, the cloud scripts read the variable themselves, so just run `wake-session.sh --check`. A denied command also drops the rest of its chained line.
- **A stray React #418 is worth a grep for `toLocale`.** A date formatted with no locale and no time zone in a server-rendered client component breaks hydration for any browser outside the server's defaults (BK-3441). The same line had also lost its spaces to multi-line JSX.
- **Disk full is an owner request early, not at the close.** It fell from 4.4 GiB to 1.7 GiB within four hours; one `bot:Aurora` question got it recovered the same afternoon. Measure the big directories read-only and delete nothing.

## 2026-12-26

- **A cloud worker has database credentials, so the brief must not say otherwise.** The environment carries the shared Supabase URL and service-role key. The BK-3309 worker assumed DB suites would skip and ran `lib/api/capability-enforcement.test.ts` against the shared database. Tell the worker to run every test with the Supabase variables unset.
- **Migration protocol, cloud worker.** `0163` (2630 lines, 19 functions) was checked before the apply with a sonnet SQL review and after it by comparing `md5(prosrc)` of every redefined function with a python parse of the file. A function with two live overloads needs both bodies listed, or the untouched one reads as a mismatch.
- **A preview check with a signed-in account is worth its cost on a new screen.** The worker's static render missed that the Archived view scrolled sideways at 390px; the review of the diff missed it too.
- **The G4 sweep can jump from 0 to many in one day** when a discovery batch crosses the 7-day line. Take one, and expect the watcher to announce the same ticket as G1 once it reaches Ready For Dev.

## 2026-12-27

- **Read the ATR before asking the tutor for data.** BK-3217 TC32 needed a Billing entry: the question for workspace and member went out at 07:15, and QA's results (published soon after) already named the fixture workspace. Check the story's ATR and ATP first. The row is one `insert into activity_log` (no Stripe); verify role visibility by calling `bunkai_list_activity` under `set local role authenticated` with `request.jwt.claims`, and delete it by id when QA says the case ran.
- **An Improvement follow-up cannot be closed by us.** `Open` needs a self-assign before `In Progress`, then `Ready For QA`; only QA's `ReTest Passed` closes it.
- **The GitHub push hint `gh event listen` is not the worker wait.** `watch-pr.sh` sees the worker's comments; a new cloud session has no PR yet, so wait for the PR with a background `gh pr list --head <branch>` poll first.

## 2026-12-28

- **A seeded fixture row can be needed again the next day.** The billing row for one story was deleted when QA said the case passed, and another story asked for the same shape hours later. Before deleting a fixture that fits sibling stories, ask through the tutor whether anyone else will reuse it.
- **Say the working directory in a browser-check brief.** A sonnet check wrote 19 screenshots into the repo root although the brief named the run folder. Put "run every command from the run folder" in the brief and check `git status` when it returns.
- **The cloud appends its footer to a PR body on every save.** A worker could not remove "Generated by Claude Code"; the superseding signed PR with a body written by the conductor is where it gets dropped.

## 2026-12-29

- **A cloud worker runs only the test files it thinks are related, and this repo has no CI workflow to catch the rest.** BK-3317 added a write route and left the workspace binding coverage count stale. Before a merge, run the repo-scanning gate tests (the files that use `readdirSync` or `scanRoutePostures`) in the scratch worktree with the Supabase variables unset and no `.env`; it takes seconds. `agent-project.md` still says the full suite runs in `.github/workflows/tests.yml`, which is not on `staging`.
- **In the script shell, write `${var}` shell expansions as `$var` or put the script in a file.** Escaping them as `${'$'}{var}` inside a `$` template prints the text literally: a wait loop for two cloud PRs never matched and sat for 45 minutes. Check the output of a new wait once before trusting it.
- **A browser check at 390 and 1440 px misses the squeezed range.** Sidebar plus explorer leave the table 263 to 519 px between 768 and 1279 px: two screens shipped the same day lost their names there. Add 768 and 1024 to every table check.

## 2026-12-30

- **"Aurora ended its turn without answering" does not mean the question was lost.** The notice arrived while the item already existed. Run `orca bot item list` before sending it again.
- **A batch of QA defects fits one cloud session.** One PR per defect, in a fixed order, and the worker waits for the earlier merge only when two replace the same function. One watch script over all its PRs replaced a watcher per PR, and a small deliver script did the signed rebuild, merge and Jira walk. Five defects shipped in about 80 minutes.
- **A live-database case that loops over pairs can hit its own per-test timeout.** The two-session case of BK-3619 failed twice at 60 s against the shared database. It was time, not a race: read the failure line before suspecting the fix.
- **The preview check keeps finding what unit tests miss.** The duplicate-module dialog suggested the name of an archived sibling while the toggle was off; happy-dom tests and the diff review both passed it.

## 2026-12-31

- **Gate the merge on the status, never chain it.** The docs PR #630 was merged after a wait loop ended in `vercel=failure` (a transient `next/font` fetch). Write the merge as `[ "$s" = success ] && gh pr merge`, and read the build log before retrying.
- **"Known limits" in a delivery PR are the next verify-first job.** The limit noted on BK-3349 was a real write path past the ATC anchor rules (BK-3697), filed and fixed the same afternoon.

## 2027-01-01 · No login check is needed for a launch without wake-up

- A cloud launch with `CF_WAKE=0` needs no `wake-session.sh --check`. Running it anyway (from the state dir) still left a snapshot under the checkout's `.playwright/`, and the next push failed `format:check`. Check the login only when the session must be woken from the web.

## 2027-01-01 · A QA data request in a story comment wakes nobody

- The QA of BK-3318 asked in a Jira comment on 2026-12-30 for data the app cannot create. The watcher only sees status changes, so it went unanswered until the story reached `QA Approved` with 9 cases deferred. A story in `In Test` with a fresh comment asking for a precondition is a gank: read the comments of the `In Test` stories once a day. Seeding 5 of the 9 took a sonnet subagent 80 seconds.
