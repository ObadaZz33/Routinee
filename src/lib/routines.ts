export type RoutineTask = {
  title: string;
  end_time: string;
  notes?: string | null;
  reminder?: number | null;
};

export type RoutineDayDraft = { day: string; tasks: RoutineTask[] };

export type RoutineTaskChoice = RoutineTask & { id: string; date: string; ends_at: string };
export type RoutineTaskChoices = { tasks: RoutineTaskChoice[]; has_more: boolean };

export type RoutineTemplate = {
  id: string;
  name: string;
  tasks: RoutineTask[];
  archived: boolean;
  updated_at: string;
};

export type RoutineApplyResult = {
  count: number;
  created_ids: string[];
  already_applied: boolean;
};

// Keep the request UUID and this exact reviewed payload until a definitive
// response. Retrying an ambiguous response returns the original created IDs.
export type RoutineApplyInput = {
  p_request: string;
  p_template: string;
  p_day: string;
  p_timezone: string;
  p_tasks: RoutineTask[];
  p_expected_user: string;
};
