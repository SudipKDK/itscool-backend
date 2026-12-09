import { env } from "../config/env.js";

// en-CA formats as YYYY-MM-DD.
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: env.SCHOOL_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** The school's calendar date ("YYYY-MM-DD") at an instant; UTC would put 00:00–05:45 in Nepal on yesterday. */
export const localDay = (at: Date = new Date()): string => fmt.format(at);

/** Today in the school's timezone as a calendar date at UTC midnight, the way date columns are stored. */
export const localToday = (): Date => new Date(`${localDay()}T00:00:00.000Z`);
