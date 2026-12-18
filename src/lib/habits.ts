export type HabitUnit = "checkoff" | "pages" | "min";

export type HabitInput = {
  title: string;
  target: number;
  unit: HabitUnit;
  // Empty means every day. Selected days use ISO Monday=1 ... Sunday=7.
  weekdays: number[];
  // Saved on creation. Later edits keep the same local-day boundaries.
  timezone: string;
};

export type HabitDay = {
  day: string;
  value: number;
  target: number;
  unit: HabitUnit;
  scheduled: boolean;
  complete: boolean;
};

export type Habit = HabitInput & {
  id: string;
  archived: boolean;
  today: HabitDay;
  streak: number;
  // 28 days, ascending, including today. Past definitions remain effective.
  history: HabitDay[];
};

export type HabitsOverview = {
  server_now: string;
  habits: Habit[];
};
