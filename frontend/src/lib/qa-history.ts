// S3-007, S3-008: helpers for a target's saved questions and answers. The requests are
// the generated useListQuestions and useClearQuestions (src/lib/generated/api.ts).
import type { QuestionResponse } from "@/lib/generated/api";

// One question and the reply ReviewLens gave, as saved. The reply is in the same shape
// the ask endpoint returns, so a restored answer looks exactly like a new one.
export type SavedQaExchange = QuestionResponse;

// "1 question", "2 questions"
export function questionCount(n: number): string {
  return `${n} ${n === 1 ? "question" : "questions"}`;
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// The heading above the questions asked on one day, in the user's time zone:
// "Today", "Yesterday · Nov 19", or "Nov 18, 2026".
export function dayLabel(iso: string, now: Date = new Date()): string {
  const day = new Date(iso);
  if (sameDay(day, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(day, yesterday)) {
    return `Yesterday · ${day.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  }
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// When a question was asked, e.g. "2:31 PM".
export function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// The day heading to show above each question: only the first question of each day gets
// one. Keyed by the question's id; questions without a heading are left out.
export function dayHeadings(
  questions: { id: string; askedAt: string }[],
  now: Date = new Date(),
): Map<string, string> {
  const headings = new Map<string, string>();
  let previous: string | null = null;
  for (const { id, askedAt } of questions) {
    const label = dayLabel(askedAt, now);
    if (label !== previous) headings.set(id, label);
    previous = label;
  }
  return headings;
}
