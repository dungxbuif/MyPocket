import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused, browser-free contract tests for the daily reminder service helpers
 * (app/src/services/dailyReminder.ts): capability truth table, time conversion,
 * VAPID/subscription serialization, stable error copy and source guards. The
 * interactive enable/deny/unsupported/owner-switch and service-worker event
 * proof lives in daily-reminder-ui.test.mjs and
 * daily-reminder-service-worker.test.mjs.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
test.after(async () => { await server.close(); });

const reminder = await server.ssrLoadModule("/src/services/dailyReminder.ts");
const {
  detectBrowserPushAvailability,
  minuteToTimeValue,
  timeValueToMinute,
  urlBase64ToUint8Array,
  serializePushSubscription,
  dailyReminderErrorCode,
  dailyReminderErrorCopy,
  availabilityMessage,
  REMINDER_COPY,
} = reminder;

test("minute <-> time conversion is bounded and rejects malformed input", () => {
  assert.equal(minuteToTimeValue(0), "00:00");
  assert.equal(minuteToTimeValue(21 * 60), "21:00");
  assert.equal(minuteToTimeValue(1439), "23:59");
  assert.equal(minuteToTimeValue(-5), "00:00");
  assert.equal(minuteToTimeValue(99999), "23:59");
  assert.equal(timeValueToMinute("00:00"), 0);
  assert.equal(timeValueToMinute("21:00"), 1260);
  assert.equal(timeValueToMinute("23:59"), 1439);
  for (const invalid of ["", "24:00", "21:60", "9:00", "21:0", "abc"]) {
    assert.equal(timeValueToMinute(invalid), null, `rejects ${invalid}`);
  }
});

test("capability truth table covers iOS tab, denied, unsupported and ready", () => {
  const base = {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    platform: "MacIntel",
    maxTouchPoints: 0,
    standalone: false,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    isSecureContext: true,
    permission: "default",
  };
  assert.equal(detectBrowserPushAvailability(base).kind, "supported");

  const iosTab = detectBrowserPushAvailability({
    ...base,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
    platform: "iPhone",
    maxTouchPoints: 5,
  });
  assert.equal(iosTab.kind, "ios-not-installed");
  assert.equal(availabilityMessage(iosTab), REMINDER_COPY.iosHomeScreen);

  const iosHome = detectBrowserPushAvailability({
    ...base,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
    platform: "iPhone",
    maxTouchPoints: 5,
    standalone: true,
  });
  assert.equal(iosHome.kind, "supported");

  assert.equal(detectBrowserPushAvailability({ ...base, permission: "denied" }).kind, "denied");
  assert.equal(detectBrowserPushAvailability({ ...base, hasPushManager: false }).kind, "unsupported");
  assert.equal(detectBrowserPushAvailability({ ...base, hasServiceWorker: false }).kind, "unsupported");
  assert.equal(detectBrowserPushAvailability({ ...base, hasNotification: false }).kind, "unsupported");
  const insecure = detectBrowserPushAvailability({ ...base, isSecureContext: false });
  assert.equal(insecure.kind, "unsupported");
  assert.equal(availabilityMessage(insecure), REMINDER_COPY.insecure);
});

test("VAPID key decoding matches base64url bytes", () => {
  assert.deepEqual(Array.from(urlBase64ToUint8Array("AQID")), [1, 2, 3]);
  assert.deepEqual(Array.from(urlBase64ToUint8Array("-_8")), [0xfb, 0xff]);
});

test("PushSubscription serialization sends endpoint and keys only", () => {
  const subscription = {
    endpoint: "https://fcm.googleapis.com/wp/fixture",
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/wp/fixture", keys: { p256dh: "p256-fixture", auth: "auth-fixture" } }),
  };
  assert.deepEqual(serializePushSubscription(subscription), {
    endpoint: "https://fcm.googleapis.com/wp/fixture",
    keys: { p256dh: "p256-fixture", auth: "auth-fixture" },
    device_label: "Web browser",
  });
  assert.throws(() => serializePushSubscription({ endpoint: "", toJSON: () => ({}) }), /push-subscription-invalid/);
});

test("stable server errors map to truthful user copy", () => {
  const problem = (code) => ({ payload: { code } });
  assert.equal(dailyReminderErrorCode(problem("DAILY_REMINDER_DELIVERY_UNAVAILABLE")), "DAILY_REMINDER_DELIVERY_UNAVAILABLE");
  assert.equal(dailyReminderErrorCopy(problem("DAILY_REMINDER_SENDER_NOT_CONFIGURED")), REMINDER_COPY.serverUnavailable);
  assert.equal(dailyReminderErrorCopy(problem("DAILY_REMINDER_SUBSCRIPTION_REQUIRED")), REMINDER_COPY.registerFailed);
  assert.equal(dailyReminderErrorCopy(problem("WEB_PUSH_ENDPOINT_INVALID")), REMINDER_COPY.registerFailed);
  assert.equal(dailyReminderErrorCopy(problem("DAILY_REMINDER_INVALID")), REMINDER_COPY.timeInvalid);
  assert.equal(dailyReminderErrorCopy(new Error("network"), REMINDER_COPY.saveFailed), REMINDER_COPY.saveFailed);
});

test("services and panel keep secrets out of storage/logging and use shared bases", async () => {
  const serviceSource = await readFile(new URL("../src/services/dailyReminder.ts", import.meta.url), "utf8");
  const panelSource = await readFile(new URL("../src/atomic/organisms/SettingsPanel.tsx", import.meta.url), "utf8");
  assert.ok(!/localStorage|sessionStorage|console\./.test(serviceSource), "push endpoint/key material is never stored or logged");
  assert.ok(/rememberWebPushRegistration/.test(serviceSource), "only the opaque server id is remembered");
  assert.ok(/BaseSwitch/.test(panelSource), "the reminder switch uses the shared base");
  assert.ok(/BaseTextInput/.test(panelSource), "the time field uses the shared input base");
  assert.ok(!/<input/.test(panelSource), "no raw input in the panel");
  assert.ok(!/setInterval|setTimeout/.test(serviceSource), "no client-side scheduling promise");
});
