import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { isPushAddress } from "./push.js";

const keys = {
  p256dh: randomBytes(65).toString("base64url"),
  auth: randomBytes(16).toString("base64url"),
};

it("only sends to real push services", () => {
  for (const endpoint of [
    "https://web.push.apple.com/abc",
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
  ]) {
    expect(isPushAddress({ endpoint, ...keys })).toBe(true);
  }
  for (const endpoint of [
    "http://web.push.apple.com/abc",
    "https://web.push.apple.com:8443/abc",
    "https://localhost/abc",
    "https://169.254.169.254/latest",
    "https://evilpush.apple.com.example.org/abc",
    "https://notpush.apple.com/abc",
    "https://fcm.googleapis.com@example.org/abc",
    "nonsense",
  ]) {
    expect(isPushAddress({ endpoint, ...keys })).toBe(false);
  }
  expect(
    isPushAddress({ endpoint: "https://web.push.apple.com/a", p256dh: "a", auth: keys.auth }),
  ).toBe(false);
});
