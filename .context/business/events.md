# Domain Events

> Audit/event sink = `public.activity_log` (migration `0009_cross_cutting.sql`). There is **no** `event_log` table. Each event is one `activity_log` row: `entity_type`, `entity_id`, `action` (the event name), `actor_user_id`, `workspace_id`, `payload` (jsonb), `created_at`. Writes happen only via `service_role` / `SECURITY DEFINER` RPCs (the table has no client INSERT policy). Workspace members read their workspace's trail via the SELECT RLS policy.

## ATC events (BK-18)

Emitted inside the create/edit transaction (`bunkai_create_atc` / `bunkai_update_atc`) — committed atomically with the ATC write, so a logged event always corresponds to a persisted change.

### `atc.created`

| Field | Value |
|---|---|
| `entity_type` | `atc` |
| `entity_id` | the new ATC id |
| `action` | `atc.created` |
| `actor_user_id` | the resolved caller (PAT or cookie) |
| `workspace_id` | the ATC's project workspace |

`payload`:

```json
{
  "slug": "<module-slug>/atc-<8 hex>",
  "title": "Login with valid email",
  "version": 1,
  "affected_test_ids": []
}
```

### `atc.updated`

| Field | Value |
|---|---|
| `entity_type` | `atc` |
| `entity_id` | the edited ATC id |
| `action` | `atc.updated` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the ATC's project workspace |

`payload`:

```json
{
  "title": "Login with valid email",
  "version": 2,
  "affected_test_ids": ["<test uuid>", "..."]
}
```

> **BK-21**: `affected_test_ids` now carries the REAL set of Tests that chain the edited ATC — the DISTINCT `test_steps.atc_id` references, computed **inside the same transaction** as the edit (migration `0035`), so a logged event always matches the persisted change. A Test that chains the ATC at multiple positions appears **once**. The array is `[]` when no Test chains the ATC. An empty-body PATCH is a no-op — it emits **no** `atc.updated` event and does not bump `version`. (Pre-BK-21 the field was hard-coded `[]` because `test_steps` had not shipped; `test_steps` landed in `0024`.)

## Module events (BK-59)

Emitted inside the three SECURITY DEFINER module-mutation RPCs (`bunkai_update_module`, `bunkai_move_module`, `bunkai_archive_module_subtree` — migration `0023_module_activity_log.sql`), atomically with the mutation. Actor = `auth.uid()` (the RPCs run through a user-scoped client on both auth paths and role-gate on it). No-op early returns (same-parent move, already-archived subtree) emit nothing. Module **create** is intentionally not audited: it is a direct RLS table insert, not an RPC.

All module events share: `entity_type` = `module`, `entity_id` = the module id, `workspace_id` = the owning project's workspace.

### `module.renamed`

`payload`: `{ "name": "<new name>", "old_path": "a/b", "new_path": "a/c" }`

Emitted only when the name or the rebuilt path really changes (BK-1168, migration `0110`): the Rename module form re-sends the stored name on every save, and a same-name save logs nothing here. A case-only rename is a real change.

### `module.description_updated`

`payload`: `{}` (deliberately empty — no content leak into the audit trail).

Emitted only when the Description really changes (BK-1590, migration `0115`): the form re-sends the stored Description on every save, and an unchanged one writes nothing and logs nothing. A NULL and an empty string are the same "no Description".

### `module.moved`

`payload`: `{ "old_path": "a/b", "new_path": "c/b", "old_parent_id": "<uuid|null>", "new_parent_id": "<uuid|null>" }`

### `module.archived`

`payload`: the same per-table counts the RPC returns — `{ "modules": n, "user_stories": n, "acceptance_criteria": n, "atcs": n }`.

### `module.restored`

`payload`: what came back, in the same shape — `{ "modules": n, "user_stories": n, "acceptance_criteria": n, "atcs": n }`, with `modules` counting the restored Module itself (`bunkai_restore_module_subtree`, `0117_module_restore.sql`). One entry per real restore; an already active Module writes none.

### `module.duplicated`

`entity_id` = the new Module. `payload`: `{ "name": "<new name>", "source_module_id": "<uuid>", "source_name": "<name at that moment>", "modules": n, "user_stories": n, "acceptance_criteria": n, "atcs": n, "atcs_skipped": n }`, with `modules` counting the new Module itself and `atcs_skipped` the ATCs left out because they could not keep a valid User Story (`bunkai_duplicate_module`, `0166_module_duplicate.sql`). One entry per duplicate; the copied ATCs write no `atc.created` of their own.

### `user_story.restored`

`entity_type` = `user_story`, `entity_id` = the restored User Story. `payload`: `{ "user_stories": 1, "acceptance_criteria": n, "atcs": n }`, what came back (`bunkai_restore_user_story`, `0165_user_story_restore.sql`). The Activity Stream projects the two child counts and the story's title, read under the caller's RLS. One entry per real restore; an already active User Story writes none.

### `user_story.moved`

`entity_type` = `user_story`, `entity_id` = the moved User Story. `payload`: `{ "title": "<title at that moment>", "old_module_id": "<uuid>", "old_module": "Cart", "new_module_id": "<uuid>", "new_module": "Shop / Checkout", "atcs_moved": n, "atcs_archived": n }`, with the Module names from the top as they were at the move and `atcs_moved` counting every ATC that changed Module, archived ones included (`bunkai_move_user_story`, `0171_user_story_move.sql`). One entry per real move; choosing the current Module writes none. Each live ATC that changed Module also writes the `atc.updated` entry a bulk edit writes, with `changed_fields: ["module"]`.

## Run events (BK-34/36/37/39)

Covers the remaining write sites not already documented above: two `test.*` events (BK-27, BK-26, BK-30) and the three `run.*` events (BK-34/40, BK-36, BK-37). Grouped under one heading per the BK-49 Activity Stream refresh (item 4 of the 2026-07-31 canonical resolution) — the header name mirrors the module-events precedent's format even though it spans two entity types (`test`, `run`), since both are emitted by the Runs/Tests domain's RPCs.

### `test.created`

| Field | Value |
|---|---|
| `entity_type` | `test` |
| `entity_id` | the new Test id |
| `action` | `test.created` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Test's project workspace |

`payload`: `{ "title": "Login with valid email" }` (`bunkai_create_test`, `0024_tests.sql`).

### `test.reordered`

| Field | Value |
|---|---|
| `entity_type` | `test` |
| `entity_id` | the reordered Test id |
| `action` | `test.reordered` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Test's project workspace |

`payload`: the new ATC step order (`bunkai_reorder_test_steps`, `0026_tests_reorder.sql`).

### `test.tags_changed`

| Field | Value |
|---|---|
| `entity_type` | `test` |
| `entity_id` | the Test id |
| `action` | `test.tags_changed` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Test's project workspace |

`payload`: the new tag set (`bunkai_set_test_tags`, `0030_test_tags.sql`).

### `test.automation_status_changed`

| Field | Value |
|---|---|
| `entity_type` | `test` |
| `entity_id` | the Test id |
| `action` | `test.automation_status_changed` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Test's workspace |

`payload`: `{ "title": "...", "from_status": "candidate", "to_status": "automated" }` (`bunkai_set_test_automation_status`, `0151_test_automation_status_activity.sql`). One entry per real change; selecting the current status writes none. Shown in the Activity Stream (BK-2239).

### Billing events (`workspace.*`)

| Field | Value |
|---|---|
| `entity_type` | `workspace` |
| `entity_id` | the workspace id |
| `action` | `workspace.plan_upgraded`, `workspace.plan_downgraded`, `workspace.subscription_cancel_scheduled`, `workspace.subscription_resumed`, `workspace.payment_failed`, `workspace.payment_recovered`, `workspace.payment_method_updated` |
| `actor_user_id` | null (written by the Stripe webhook and checkout RPCs) |
| `workspace_id` | the workspace |

Written by `0077`, `0113` and `0140`. Shown in the Activity Stream (BK-3100, `0154_billing_activity_feed.sql`) to an active workspace owner only; the feed renders the missing actor as "Billing". Projected payload: `plan` and `seat_quantity` (upgrade), `plan` and `read_only_projects` (downgrade), `ends_at` (cancel scheduled), `grace_ends_at` (payment failed), empty for the other three.

### `run.started`

| Field | Value |
|---|---|
| `entity_type` | `run` |
| `entity_id` | the new Run id |
| `action` | `run.started` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Run's project workspace |

`payload`: Run start context (`bunkai_create_run`, `0031_runs.sql`; superseded by `0040_run_module_snapshot.sql`'s module-snapshot variant — same event name, same write site responsibility).

### `run.aborted`

| Field | Value |
|---|---|
| `entity_type` | `run` |
| `entity_id` | the aborted Run id |
| `action` | `run.aborted` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Run's project workspace |

`payload`: `{ "reason": "<free text, ≤500 chars>", "skipped_steps": n }` (`bunkai_abort_run`, `0036_run_abort.sql`). **`reason` is free-text, unredacted operator input** — BK-49's Activity Stream feed excludes it entirely from its projection (dropped outright, not role-gated — see BK-49 implementation-plan.md Decision 3); only `skipped_steps` is safe to surface there.

### `run.finished`

| Field | Value |
|---|---|
| `entity_type` | `run` |
| `entity_id` | the finished Run id |
| `action` | `run.finished` |
| `actor_user_id` | the resolved caller |
| `workspace_id` | the Run's project workspace |

`payload`: `{ "verdict": "passed"\|"failed", "skipped_steps": n }` (`bunkai_finish_run`, `0037_run_finish.sql`).

> **Footnote — `run_step.marked` (BK-35):** BK-35 ("mark run step", migration `0042_run_step_mark.sql`) merged into `staging` before BK-49's own DB migration was authored — `run_step.marked` is a confirmed, live write site, the 13th distinct `(entity_type, action)` pair, not an anticipated one. It is deliberately excluded from BK-49's MVP allowlist (`ACTIVITY_ALLOWED_ACTIONS` / `bunkai_list_activity`'s `p_actions` default) on a scope-volume basis, not a not-yet-merged one: it fires once per step per run and would drown every other event type in the feed within a day of use (ratified 2026-07-31, see the story's `comments.md`). Not documented in the table above for the same reason — it is out of MVP scope, not undiscovered.

## Milestone events (BK-205)

Emitted inside the two SECURITY DEFINER milestone RPCs (`bunkai_create_milestone`, `bunkai_update_milestone` — migration `0064_milestones.sql`), atomically with the mutation. Actor = `auth.uid()` (no explicit actor parameter — same shape as the Module events above). These rows exist to make the milestone's `created_by` resolvable via `bunkai_resolve_activity_actors` (ADR-0011); no notification fires on them — `bunkai_notify_bug_event` is guarded to `entity_type = 'bug'` — and neither action is in `ACTIVITY_ALLOWED_ACTIONS`, so neither surfaces in the `/activity` feed. Milestone **delete** does not exist — there is no delete RPC in this story.

All milestone events share: `entity_type` = `milestone`, `entity_id` = the milestone id, `workspace_id` = the project's workspace.

### `milestone.created`

`payload`: `{ "name": "<normalized name>", "target_date": "<iso date>" }`

### `milestone.updated`

`payload`: only the fields that actually changed, positive-projected (never a blanket copy) — any of `name`, `target_date`, `description`.

## Consumers

- **BK-20** (ATC search) — reindex on `atc.created` / `atc.updated`.
- **BK-21** (ATC propagation) — fan out edits to chained Tests on `atc.updated` (once `test_steps` exists).
