-- Migration: 0164 - saved views on the Project Test Runs report (BK-3314)
-- Authored: 2026-12-28
--
-- Widens the surfaces a saved view can belong to with `test_runs`. Additive:
-- the four existing values stay valid, so every stored row still passes and
-- none is changed. The policies, the unique name index and the 25-view cap of
-- 0093 already work per `view_kind`. Safe to re-run.
--
-- Never replay 0093 after this file: its step 0 deletes every row whose
-- `view_kind` is not one of the original four.

alter table public.user_view_state
  drop constraint if exists user_view_state_view_kind_check;
alter table public.user_view_state
  add constraint user_view_state_view_kind_check
  check (view_kind in ('traceability', 'run_history', 'bugs', 'workbench', 'test_runs'));
