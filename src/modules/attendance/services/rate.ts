/**
 * The one definition of an attendance rate, shared by attendance reports and analytics.
 * LATE and HALF_DAY count as attended; EXCUSED is neither present nor held against the student.
 */
export type StatusCounts = Partial<Record<"PRESENT" | "ABSENT" | "LATE" | "EXCUSED" | "HALF_DAY", number>>;

export const countBy = (statuses: string[]) =>
  statuses.reduce<Record<string, number>>((acc, s) => ((acc[s] = (acc[s] ?? 0) + 1), acc), {});

/** Percentage to one decimal, or null when nothing counts (no records, or only excused). */
export function attendanceRate(c: StatusCounts): number | null {
  const total = Object.values(c).reduce((a, b) => a + (b ?? 0), 0);
  const counted = total - (c.EXCUSED ?? 0);
  return counted ? Math.round((((c.PRESENT ?? 0) + (c.LATE ?? 0) + (c.HALF_DAY ?? 0)) / counted) * 1000) / 10 : null;
}
