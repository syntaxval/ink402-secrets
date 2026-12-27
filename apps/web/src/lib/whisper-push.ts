import { signNotice } from "@ink402/whisper";
import {
  BACKGROUND_WALLET,
  type BackgroundWallet,
  TEST_ARRIVED,
  whisperStorage,
} from "./whisper-storage.js";

const SUBSCRIBE_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 20_000;

/** Private windows and some browsers can't receive pushes. */
export function canReceivePushes(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** True if this browser passes on this wallet's secrets while the page is closed. */
export async function isPushOn(address: string): Promise<boolean> {
  if (!canReceivePushes() || Notification.permission !== "granted") return false;
  const [subscription, saved] = await Promise.all([
    currentSubscription(),
    whisperStorage.read(BACKGROUND_WALLET),
  ]);
  if (!subscription || !saved) return false;
  const wallet = JSON.parse(saved) as BackgroundWallet;
  if (wallet.address !== address) return false;
  // The server may have lost it, so tell it again.
  await tellServer(wallet, subscription, await fetchServerKey());
  return true;
}

/**
 * Call this from a click, or the browser won't ask for permission. The server then sends a test
 * notification. Returns true if it arrived.
 */
export async function turnPushOn(
  { address, master }: BackgroundWallet,
  onTest: () => void,
): Promise<boolean> {
  if ((await Notification.requestPermission()) !== "granted") {
    throw new Error("Notifications are blocked for this site. Allow them in the browser settings.");
  }
  const { pushManager } = await startWorker();
  const serverKey = await fetchServerKey();
  // An old one may belong to another server key, and then the browser refuses a new one.
  await (await pushManager.getSubscription())?.unsubscribe();
  const subscription = await Promise.race([
    pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey }),
    // Some browsers never answer when they can't reach their push service. Google's can take over 20 seconds.
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("no answer")), SUBSCRIBE_TIMEOUT_MS),
    ),
  ]).catch((err: Error) => {
    throw new Error(
      "brave" in navigator
        ? 'Brave blocks notifications like these until you allow them. Go to brave://settings/privacy, turn on "Use Google services for push messaging", restart Brave and try again. Until then, keep this page open.'
        : `This browser refused push messages (${err.message}). Private windows can't receive them. Until it works, keep this page open.`,
    );
  });
  await whisperStorage.change(BACKGROUND_WALLET, () => JSON.stringify({ address, master }));
  const test = waitForTest();
  await tellServer({ address, master }, subscription, serverKey);
  onTest();
  return test;
}

/** Start the background worker, and wait until an older version of it is gone. */
async function startWorker(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register("/whisper-worker.js");
  await registration.update();
  const next = registration.installing ?? registration.waiting;
  if (next) {
    await new Promise<void>((resolve) => {
      const check = () => {
        if (next.state === "activated" || next.state === "redundant") resolve();
      };
      next.addEventListener("statechange", check);
      check();
    });
  }
  return navigator.serviceWorker.ready;
}

function waitForTest(): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (hasArrived: boolean) => {
      navigator.serviceWorker.removeEventListener("message", listen);
      clearTimeout(timer);
      resolve(hasArrived);
    };
    const listen = ({ data }: MessageEvent) => {
      if (data === TEST_ARRIVED) finish(true);
    };
    const timer = setTimeout(() => finish(false), TEST_TIMEOUT_MS);
    navigator.serviceWorker.addEventListener("message", listen);
  });
}

export async function turnPushOff() {
  await whisperStorage.remove(BACKGROUND_WALLET);
  if (!canReceivePushes()) return;
  const subscription = await currentSubscription();
  if (!subscription) return;
  await subscription.unsubscribe();
  await call("DELETE", "/api/whisper/pushes", { endpoint: subscription.endpoint });
}

async function currentSubscription() {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** The signature proves that this browser belongs to the wallet's owner. */
async function tellServer(
  { address, master }: BackgroundWallet,
  subscription: PushSubscription,
  serverKey: string,
) {
  const { endpoint = "", keys } = subscription.toJSON();
  const browser = { wallet: address, endpoint, p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" };
  const signature = await signNotice(master, { ...browser, serverKey });
  await call("POST", "/api/whisper/pushes", { ...browser, signature });
}

async function fetchServerKey(): Promise<string> {
  return (await call<{ publicKey: string }>("GET", "/api/whisper/push-key")).publicKey;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    ...(body
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const json = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(json.error ?? `The server didn't answer (${response.status})`);
  return json;
}
