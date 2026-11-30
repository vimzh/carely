import { describe, expect, spyOn, test } from "bun:test";

import { validateReminder } from "@/lib/reminder";
import { isReminderDue } from "@/lib/reminder-scheduler-utils";

describe("reminder validation", () => {
  test("trims a valid reminder and rejects invalid times", () => {
    expect(validateReminder({
      title: "  Morning medicine  ",
      time: "9:15 am",
      context: "  Take the blue medicine.  ",
      contactId: "",
      recipientId: "grandfather",
      timeZone: "Asia/Kolkata",
    })).toEqual({
      title: "Morning medicine",
      time: "9:15 AM",
      context: "Take the blue medicine.",
      contactId: "",
      recipientId: "grandfather",
      timeZone: "Asia/Kolkata",
    });

    expect(() => validateReminder({
      title: "Medicine",
      time: "21:00",
      context: "Take the medicine.",
      contactId: "mom",
      recipientId: "",
      timeZone: "Asia/Kolkata",
    })).toThrow("valid reminder time");
  });

  test("matches a daily reminder in its saved time zone", () => {
    expect(isReminderDue(
      { time: "9:00 PM", timeZone: "Asia/Kolkata" },
      new Date("2026-08-24T15:30:00.000Z"),
    )).toBe(true);
  });

  test("requests a two-way Exotel call and authenticates its status callback", async () => {
    const { placeExotelReminderCall, validExotelCallback } = await import("@/lib/exotel-reminder");
    const config = {
      account: "test-account", key: "test-key", token: "test-token", number: "08000000000",
      streamSecret: "test-stream-secret", web: "https://web.example.test", api: "https://api.example.test",
    };
    const previous = process.env.EXOTEL_STREAM_SECRET;
    process.env.EXOTEL_STREAM_SECRET = config.streamSecret;
    const deliveryId = crypto.randomUUID();
    const fakeFetch = async (request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(String(request)).toBe("https://api.in.exotel.com/v1/Accounts/test-account/Calls/connect");
      const form = init?.body as FormData;
      expect(form.get("From")).toBe("+919876543210");
      expect(form.get("Record")).toBe("false");
      expect(form.get("StreamType")).toBe("bidirectional");
      expect(form.has("CustomField")).toBe(false);
      const callback = new URL(String(form.get("StatusCallback")));
      const proof = callback.searchParams.get("proof");
      expect(callback.searchParams.get("deliveryId")).toBe(deliveryId);
      expect(validExotelCallback(deliveryId, proof)).toBe(true);
      expect(validExotelCallback(crypto.randomUUID(), proof)).toBe(false);
      const stream = new URL(String(form.get("StreamUrl")));
      expect([stream.protocol, stream.pathname, stream.searchParams.get("sample-rate")])
        .toEqual(["wss:", `/telephony/exotel/media/${deliveryId}`, "24000"]);
      return Response.json({ Call: { Sid: "provider-call", Status: "in-progress" } });
    };
    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(Object.assign(fakeFetch, { preconnect: fetch.preconnect }));
    try {
      expect(await placeExotelReminderCall("+919876543210", deliveryId, config))
        .toEqual({ id: "provider-call", status: "queued" });
    } finally {
      fetchMock.mockRestore();
      if (previous === undefined) delete process.env.EXOTEL_STREAM_SECRET;
      else process.env.EXOTEL_STREAM_SECRET = previous;
    }
  });
});
