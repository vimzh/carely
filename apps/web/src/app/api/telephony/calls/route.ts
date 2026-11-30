// Starts and finishes authenticated carrier call activity for a resolved care recipient.
import { isAgentAuthorized } from "@/lib/agent-secret";
import { claimVoiceCallRecord, finishVoiceCallRecord, isPhoneCallId, startVoiceCallRecord } from "@/lib/calls-db";
import { normalizePhoneForCalls } from "@/lib/contact";
import { findCareRecipientByPhone } from "@/lib/contacts-db";
import { isGuestAccount } from "@/lib/guest-account";
import { getReminderCall, isReminderDeliveryId, saveReminderCallResponse, updateExotelReminderStatus } from "@/lib/reminders-db";

function authorize(request: Request) {
  try {
    return isAgentAuthorized(request.headers.get("authorization"));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Agent actions are not configured.");
    return null;
  }
}

export async function POST(request: Request) {
  const authorized = authorize(request);
  if (authorized === null) return Response.json({ error: "Agent actions are not configured." }, { status: 503 });
  if (!authorized) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (typeof body?.phone !== "string" || !isPhoneCallId(body.callSid)) {
    return Response.json({ error: "A valid caller phone number and call SID are required." }, { status: 400 });
  }

  try {
    if (body.deliveryId !== undefined) {
      if (!isReminderDeliveryId(body.deliveryId) || !body.callSid.startsWith("exotel-")) {
        return Response.json({ error: "A valid reminder delivery is required." }, { status: 400 });
      }
      const delivery = getReminderCall(body.deliveryId);
      const phone = delivery && normalizePhoneForCalls(delivery.phone);
      const calledPhone = typeof body.calledPhone === "string" ? normalizePhoneForCalls(body.calledPhone) : null;
      if (!delivery || isGuestAccount(delivery.owner_email) || !phone ||
          (phone !== normalizePhoneForCalls(body.phone) && phone !== calledPhone) ||
          Date.now() - Date.parse(delivery.created_at) > 10 * 60_000) {
        return Response.json({ error: "No active reminder for this number." }, { status: 404 });
      }
      if (!updateExotelReminderStatus(delivery.id, "answered", body.callSid.slice("exotel-".length)) ||
          !claimVoiceCallRecord(delivery.owner_email, body.callSid)) {
        return Response.json({ error: "This reminder call is no longer available." }, { status: 409 });
      }
      return Response.json({ ownerEmail: delivery.owner_email, reminder: { title: delivery.title, context: delivery.context } });
    }
    const match = findCareRecipientByPhone(body.phone);
    if (!match) return Response.json({ error: "This caller is not linked to a care recipient." }, { status: 404 });
    if (body.callSid.startsWith("exotel-")) {
      if (!claimVoiceCallRecord(match.ownerEmail, body.callSid)) {
        return Response.json({ error: "This call was already opened." }, { status: 409 });
      }
    } else startVoiceCallRecord(match.ownerEmail, body.callSid);
    return Response.json({
      ownerEmail: match.ownerEmail,
      recipientId: match.recipient.id,
      recipientName: match.recipient.name,
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not resolve this caller." },
      { status: 409 },
    );
  }
}

export async function PATCH(request: Request) {
  const authorized = authorize(request);
  if (authorized === null) return Response.json({ error: "Agent actions are not configured." }, { status: 503 });
  if (!authorized) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const ownerEmail = typeof body?.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
  if (!ownerEmail || ownerEmail.length > 320 || !isPhoneCallId(body?.callSid)) {
    return Response.json({ error: "A valid family owner and call SID are required." }, { status: 400 });
  }

  finishVoiceCallRecord(ownerEmail, body.callSid);
  if (isReminderDeliveryId(body.deliveryId) && typeof body.response === "string" && body.response.trim()) {
    const delivery = getReminderCall(body.deliveryId);
    if (delivery?.owner_email === ownerEmail && body.callSid === `exotel-${delivery.provider_call_id}`) {
      saveReminderCallResponse(delivery.id, body.response.trim().slice(0, 4000));
    }
  }
  return new Response(null, { status: 204 });
}
