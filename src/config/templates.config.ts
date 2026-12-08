/**
 * Automatic family messages whose wording a school may change. Defaults reproduce the built-in text
 * exactly, so a school that never edits a template sends what it always sent. SMS isn't connected:
 * an "SMS" template is short text used for the in-app notification and the email body.
 */

export const TEMPLATE_VARIABLES = {
  school: { label: "School", sample: "Lakeside School" },
  student_name: { label: "Student", sample: "Asha Rai" },
  class: { label: "Class", sample: "Class 5 – A" },
  guardian_name: { label: "Guardian", sample: "Maya Rai" },
  date: { label: "Date", sample: "2026-12-04" },
  amount: { label: "Amount", sample: "Rs 16,000.00" },
  invoice: { label: "Invoice no.", sample: "INV-2026-000042" },
  invoice_title: { label: "Invoice", sample: "Term 1 fees" },
  due_date: { label: "Due date", sample: "2026-12-15" },
  exam: { label: "Exam", sample: "First terminal exam" },
} as const;
export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;

type TemplateDef = {
  key: string;
  name: string;
  channel: "SMS" | "EMAIL";
  /** Placeholders this message's event can fill; anything else is refused on save. */
  variables: readonly TemplateVariable[];
  subject: string | null;
  body: string;
};

export const TEMPLATES = [
  {
    key: "absence",
    name: "Absence alert",
    channel: "SMS",
    variables: ["school", "student_name", "class", "guardian_name", "date"],
    subject: null,
    body: "{student_name} was marked absent at {school} on {date}. Please contact the school if this is unexpected.",
  },
  {
    key: "fee",
    name: "Fee reminder",
    channel: "SMS",
    variables: ["school", "student_name", "guardian_name", "amount", "invoice", "invoice_title", "due_date"],
    subject: null,
    body: "{school}: {amount} is outstanding for {student_name} on invoice {invoice} ({invoice_title}), due {due_date}. Please ignore this if you have already paid.",
  },
  {
    key: "results",
    name: "Results published",
    channel: "EMAIL",
    variables: ["school", "student_name", "guardian_name", "exam"],
    subject: "{exam} results are out",
    body: "{school} has published {exam} results for {student_name}. Sign in to see the report card.",
  },
] as const satisfies readonly TemplateDef[];

export type TemplateKey = (typeof TEMPLATES)[number]["key"];
export const TEMPLATE_KEYS = TEMPLATES.map((t) => t.key) as [TemplateKey, ...TemplateKey[]];
export const templateDef = (key: TemplateKey): TemplateDef => TEMPLATES.find((t) => t.key === key)!;

/** Fill {placeholders}; one with no value stays visible rather than vanishing. */
export const fillTemplate = (text: string, values: Partial<Record<TemplateVariable, string>>) =>
  text.replace(/\{(\w+)\}/g, (m, k: string) => values[k as TemplateVariable] ?? m);

/** Placeholders in `text` that this template's event can't fill. */
export const unknownPlaceholders = (text: string, key: TemplateKey) => {
  const allowed: readonly string[] = templateDef(key).variables;
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).filter((k) => !allowed.includes(k)))];
};
