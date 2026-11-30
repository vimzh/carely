import { createHmac, timingSafeEqual } from "node:crypto";

export function isExotelCallId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,90}$/.test(value);
}

function httpsOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

export function exotelReminderConfig() {
  const account = process.env.EXOTEL_ACCOUNT_SID?.trim();
  const key = process.env.EXOTEL_API_KEY?.trim();
  const token = process.env.EXOTEL_API_TOKEN?.trim();
  const number = process.env.EXOTEL_FROM_NUMBER?.trim();
  const streamSecret = process.env.EXOTEL_STREAM_SECRET;
  const web = httpsOrigin(process.env.CARELY_PUBLIC_URL);
  const api = httpsOrigin(process.env.CARELY_API_PUBLIC_URL);
  return account && key && token && number && streamSecret && web && api
    ? { account, key, token, number, streamSecret, web, api }
    : null;
}

function callbackProof(deliveryId: string, secret: string) {
  return createHmac("sha256", secret).update(`exotel-reminder:${deliveryId}`).digest("hex");
}

export function validExotelCallback(deliveryId: string, supplied: string | null) {
  const secret = process.env.EXOTEL_STREAM_SECRET;
  if (!secret || !supplied || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(callbackProof(deliveryId, secret)));
}

export async function placeExotelReminderCall(phone: string, deliveryId: string, config: NonNullable<ReturnType<typeof exotelReminderConfig>>) {
  const stream = new URL(`/telephony/exotel/media/${deliveryId}`, config.api);
  stream.protocol = "wss:";
  stream.username = "carely";
  stream.password = config.streamSecret;
  stream.searchParams.set("sample-rate", "24000");

  const callback = new URL("/api/reminders/status", config.web);
  callback.searchParams.set("deliveryId", deliveryId);
  callback.searchParams.set("proof", callbackProof(deliveryId, config.streamSecret));

  const form = new FormData();
  form.set("From", phone);
  form.set("CallerId", config.number);
  form.set("StreamUrl", stream.href);
  form.set("StreamType", "bidirectional");
  form.set("Record", "false");
  form.set("StatusCallback", callback.href);
  form.append("StatusCallbackEvents[]", "answered");
  form.append("StatusCallbackEvents[]", "terminal");

  const response = await fetch(`https://api.in.exotel.com/v1/Accounts/${encodeURIComponent(config.account)}/Calls/connect`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${config.key}:${config.token}`).toString("base64")}` },
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Exotel could not start the reminder call (${response.status}).`);
  const body = await response.json() as { Call?: { Sid?: unknown; Status?: unknown } };
  const id = body.Call?.Sid;
  if (!isExotelCallId(id)) throw new Error("Exotel did not return a call ID.");
  const status = body.Call?.Status;
  return { id, status: status === "failed" || status === "busy" || status === "no-answer" ? status : "queued" } as const;
}
