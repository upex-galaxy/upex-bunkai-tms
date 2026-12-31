-- 0172_atc_client_grants_narrowed (BK-3697): anon and authenticated keep SELECT on the four ATC tables; writes go only through the SECURITY DEFINER functions and the service role. Additive, no row rewritten.

revoke insert, update, delete, truncate, references, trigger on public.atcs from public, anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.atc_steps from public, anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.atc_assertions from public, anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.atc_acceptance_criteria from public, anon, authenticated;

drop policy if exists atcs_insert_workspace_role_member_plus on public.atcs;
drop policy if exists atcs_update_workspace_role_member_plus on public.atcs;
drop policy if exists atcs_delete_workspace_role_member_plus on public.atcs;
drop policy if exists atc_steps_insert_workspace_role_member_plus on public.atc_steps;
drop policy if exists atc_steps_update_workspace_role_member_plus on public.atc_steps;
drop policy if exists atc_steps_delete_workspace_role_member_plus on public.atc_steps;
drop policy if exists atc_assertions_insert_workspace_role_member_plus on public.atc_assertions;
drop policy if exists atc_assertions_update_workspace_role_member_plus on public.atc_assertions;
drop policy if exists atc_assertions_delete_workspace_role_member_plus on public.atc_assertions;
drop policy if exists atc_acceptance_criteria_insert_workspace_role_member_plus on public.atc_acceptance_criteria;
drop policy if exists atc_acceptance_criteria_update_workspace_role_member_plus on public.atc_acceptance_criteria;
drop policy if exists atc_acceptance_criteria_delete_workspace_role_member_plus on public.atc_acceptance_criteria;

revoke execute on function public.bunkai_save_atc(uuid, text, text, text[], uuid, jsonb, jsonb, uuid[]) from public, anon, authenticated;
