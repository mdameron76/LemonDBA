/** Quick-fill questions for a new investigation. The user can edit them before starting. */
export const SUGGESTED_QUESTIONS: readonly string[] = [
  "Sessions appear to be stuck. Is anything blocking, and what is the root cause?",
  "Why are queries on this database slow right now?",
  "Is the database close to running out of connections?",
];

/** Limits from the API's InvestigationIn schema. */
export const QUESTION_MIN_LENGTH = 3;
export const QUESTION_MAX_LENGTH = 2000;
