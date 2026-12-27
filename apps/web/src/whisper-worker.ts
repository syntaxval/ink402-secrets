import { type Ask, Person } from "@ink402/whisper";
import { Buffer } from "buffer";
import {
  ANSWER_LOCK,
  BACKGROUND_WALLET,
  type BackgroundWallet,
  TEST_ARRIVED,
  whisperStorage,
} from "./lib/whisper-storage.js";

/**
 * Runs in the background when a push arrives, also when the page is closed. It checks on Stellar
 * that the buyer paid, and passes the key on.
 */
globalThis.Buffer = Buffer;

/** Safari stops a worker after about 30 seconds, and it wants to see a notification before that. */
const GIVE_UP_AFTER_MS = 20_000;
const RETRY_AFTER_MS = 2_000;

type SoldSecret = Ask & { title: string };
/** Sent once, when someone turns notifications on. */
type Message = SoldSecret | { isTest: true };
type Outcome = "passed on" | "someone was faster" | "needs the page";

// The page and this file share one TypeScript setup, which only knows the page's types.
interface WorkerEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface PushEvent extends WorkerEvent {
  data: { json(): Message } | null;
}
interface ClickEvent extends WorkerEvent {
  notification: Notification;
}
interface Tab {
  url: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}
const worker = globalThis as unknown as {
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<Tab[]>;
    openWindow(url: string): Promise<unknown>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install", listener: (event: WorkerEvent) => void): void;
  addEventListener(type: "push", listener: (event: PushEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: ClickEvent) => void): void;
};

worker.addEventListener("install", (event) => event.waitUntil(worker.skipWaiting()));

worker.addEventListener("push", (event) => {
  const message = event.data?.json();
  if (message) event.waitUntil("isTest" in message ? showTest() : handle(message));
});

worker.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openPage());
});

async function showTest() {
  await worker.registration.showNotification("Notifications work", {
    body: "You get one like this when someone buys a secret you know.",
    icon: "/apple-touch-icon.png",
    tag: "test",
  });
  for (const tab of await openTabs()) tab.postMessage(TEST_ARRIVED);
}

async function handle(sold: SoldSecret) {
  const giveUpAt = Date.now() + GIVE_UP_AFTER_MS;
  const outcome = await Promise.race([
    passOn(sold, giveUpAt),
    sleep(GIVE_UP_AFTER_MS).then((): Outcome => "needs the page"),
  ]);
  const { title, body } = describe(outcome, sold.title);
  await worker.registration.showNotification(title, {
    body,
    icon: "/apple-touch-icon.png",
    tag: `${sold.id}-${sold.buyer}`,
  });
}

async function passOn(sold: SoldSecret, giveUpAt: number): Promise<Outcome> {
  while (Date.now() < giveUpAt) {
    try {
      const person = await loadPerson();
      const isMine = await navigator.locks.request(ANSWER_LOCK, () => person.answerFor(sold));
      return isMine ? "passed on" : "someone was faster";
    } catch (err) {
      // Stellar may not show the payment everywhere yet.
      console.warn("[whisper] Didn't pass a secret on:", err);
      await sleep(RETRY_AFTER_MS);
    }
  }
  return "needs the page";
}

async function loadPerson(): Promise<Person> {
  const saved = await whisperStorage.read(BACKGROUND_WALLET);
  if (!saved) throw new Error("There is no wallet here");
  const { address, master } = JSON.parse(saved) as BackgroundWallet;
  const sign = () => Promise.reject(new Error("The background can't sign payments"));
  return new Person({ address, master, sign }, whisperStorage);
}

function describe(outcome: Outcome, secret: string) {
  switch (outcome) {
    case "passed on":
      return {
        title: "You passed on a secret",
        body: `Someone paid for "${secret}", and this browser gave them the key.`,
      };
    case "someone was faster":
      return {
        title: "A secret was passed on",
        body: `Someone paid for "${secret}" and already has the key. You don't have to do anything.`,
      };
    case "needs the page":
      return {
        title: "Open the page to pass on a secret",
        body: `Someone paid for "${secret}" and is waiting for the key.`,
      };
  }
}

async function openPage() {
  const open = (await openTabs()).find((tab) => new URL(tab.url).pathname === "/");
  await (open ? open.focus() : worker.clients.openWindow("/#/opened"));
}

function openTabs() {
  return worker.clients.matchAll({ type: "window", includeUncontrolled: true });
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
