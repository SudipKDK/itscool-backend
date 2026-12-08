/**
 * Pure result arithmetic (no database): percentages, grade bands, pass/fail and ranking.
 * Kept separate so the rules are unit-tested on their own.
 */

export type Band = { label: string; minPercent: number; remark: string | null };

/** marks: a number, null when the student was absent, undefined when not entered yet. */
export type SubjectScore = { maxMarks: number; passMarks: number; marks: number | null | undefined };

const round2 = (n: number) => Math.round(n * 100) / 100;

export const percentOf = (obtained: number, max: number): number | null => (max > 0 ? round2((obtained / max) * 100) : null);

/** The band with the highest minPercent the percentage reaches; null without a percentage or bands. */
export function bandFor(percent: number | null, bands: Band[]): Band | null {
  if (percent === null) return null;
  return [...bands].sort((a, b) => b.minPercent - a.minPercent).find((b) => percent >= b.minPercent) ?? null;
}

export const subjectPassed = (s: SubjectScore): boolean | null =>
  s.marks === undefined ? null : s.marks !== null && s.marks >= s.passMarks;

/**
 * Totals over all subjects. Absent counts as 0 and fails that subject. `complete` is false while
 * any mark is missing; then `passed` is null because the outcome isn't known yet.
 */
export function summarize(subjects: SubjectScore[]) {
  const complete = subjects.length > 0 && subjects.every((s) => s.marks !== undefined);
  const total = round2(subjects.reduce((sum, s) => sum + (s.marks ?? 0), 0));
  const max = round2(subjects.reduce((sum, s) => sum + s.maxMarks, 0));
  return {
    total,
    max,
    percent: complete ? percentOf(total, max) : null,
    passed: complete ? subjects.every((s) => subjectPassed(s)) : null,
    complete,
  };
}

/** Standard competition ranking (90, 90, 80 -> 1, 1, 3), highest first; null scores are unranked. */
export function rank(scores: (number | null)[]): (number | null)[] {
  const sorted = scores.filter((s): s is number => s !== null).sort((a, b) => b - a);
  return scores.map((s) => (s === null ? null : sorted.indexOf(s) + 1));
}
