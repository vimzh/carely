// Scheduling helpers kept independent from the SQLite runtime.
import type { ScheduledReminder } from "@/lib/reminders-db";

function localDateTime(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    hour: Number(values.hour),
    minute: Number(values.minute),
  };
}

function reminderTime(time: string) {
  const match = time.match(/^(\d{1,2}):(\d{2}) (AM|PM)$/);
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3] === "PM" && hour !== 12) hour += 12;
  if (match[3] === "AM" && hour === 12) hour = 0;
  return { hour, minute: Number(match[2]) };
}

export function localDateForReminder(reminder: Pick<ScheduledReminder, "timeZone">, now: Date) {
  return localDateTime(now, reminder.timeZone).date;
}

export function isReminderDue(reminder: Pick<ScheduledReminder, "time" | "timeZone">, now: Date) {
  const scheduled = reminderTime(reminder.time);
  if (!scheduled) return false;
  const current = localDateTime(now, reminder.timeZone);
  return current.hour === scheduled.hour && current.minute === scheduled.minute;
}
