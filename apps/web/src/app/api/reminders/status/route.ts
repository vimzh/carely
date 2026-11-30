import { revalidatePath } from "next/cache";

import { isExotelCallId, validExotelCallback } from "@/lib/exotel-reminder";
import { isReminderDeliveryId, updateExotelReminderStatus } from "@/lib/reminders-db";

export async function POST(request: Request) {
  const params = new URL(request.url).searchParams;
  const deliveryId = params.get("deliveryId");
  if (!isReminderDeliveryId(deliveryId) || !validExotelCallback(deliveryId, params.get("proof"))) {
    return new Response("Unauthorized.", { status: 401 });
  }

  const type = request.headers.get("content-type") ?? "";
  const data = type.includes("application/json")
    ? await request.json().catch(() => null) as Record<string, unknown> | null
    : await request.formData().then((form) => Object.fromEntries(form)).catch(() => null);
  const id = data?.CallSid;
  if (!isExotelCallId(id)) {
    return new Response("A valid Exotel call ID is required.", { status: 400 });
  }

  const status = data?.EventType === "answered" ? "answered" : data?.Status;
  if (status === "answered" || status === "completed" || status === "failed" || status === "busy" || status === "no-answer") {
    if (updateExotelReminderStatus(deliveryId, status, id)) revalidatePath("/reminders");
  }
  return new Response(null, { status: 204 });
}
