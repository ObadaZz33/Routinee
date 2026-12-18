-- Preserve older direct goal inserts and test fixtures; save_goal supplies local dates explicitly.
alter table public.goals alter column milestone_started_on set default current_date;
alter table public.goals alter column milestone_start_value set default 0;
