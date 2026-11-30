// Runs daily reminder calls from the Next.js server when Exotel is configured.
import "@/lib/contacts-db";

import { normalizePhoneForCalls } from "@/lib/contact";
import { exotelReminderConfig, placeExotelReminderCall } from "@/lib/exotel-reminder";
import { isGuestAccount } from "@/lib/guest-account";
import {
  claimReminderCall,
  listRemindersForScheduling,
  updateExotelReminderStatus,
} from "@/lib/reminders-db";
import { isReminderDue, localDateForReminder } from "@/lib/reminder-scheduler-utils";

const CHECK_INTERVAL_MS = 30_000;
const schedulerState = globalThis as typeof globalThis & {
  carelyReminderScheduler?: ReturnType<typeof setInterval>;
};

export function isReminderCallingConfigured(ownerEmail: string) {
  return process.env.CARELY_REMINDER_SCHEDULER_ENABLED === "true" &&
    !isGuestAccount(ownerEmail) && Boolean(exotelReminderConfig());
}

export async function dispatchDueReminders(now = new Date()) {
  if (process.env.CARELY_REMINDER_SCHEDULER_ENABLED !== "true") return;
  const config = exotelReminderConfig();
  if (!config) return;

  for (const reminder of listRemindersForScheduling()) {
    const phone = normalizePhoneForCalls(reminder.phone);
    if (!phone || isGuestAccount(reminder.ownerEmail) || !isReminderDue(reminder, now)) continue;
    const localDate = localDateForReminder(reminder, now);
    const deliveryId = claimReminderCall(reminder.ownerEmail, reminder.id, localDate);
    if (!deliveryId) continue;

    try {
      const { id, status } = await placeExotelReminderCall(phone, deliveryId, config);
      updateExotelReminderStatus(deliveryId, status, id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown reminder call error.";
      updateExotelReminderStatus(deliveryId, "failed", null, message);
      console.error(`Reminder call failed for ${reminder.id}: ${message}`);
    }
  }
}

export function startReminderScheduler() {
  if (schedulerState.carelyReminderScheduler) return;
  if (process.env.CARELY_REMINDER_SCHEDULER_ENABLED !== "true") return;

  if (!exotelReminderConfig()) {
    console.error("Reminder scheduler is enabled but Exotel credentials or public URLs are missing.");
    return;
  }

  const tick = () => {
    void dispatchDueReminders().catch((error) => console.error("Reminder scheduler failed", error));
  };
  tick();
  schedulerState.carelyReminderScheduler = setInterval(tick, CHECK_INTERVAL_MS);
}
