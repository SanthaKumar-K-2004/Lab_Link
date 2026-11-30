export type SyncTopic =
  | "borrow_requests"
  | "return_requests"
  | "issued_items"
  | "items"
  | "notifications"
  | "damage_reports"
  | "maintenance_records";

const CHANNEL_NAME = "lablink-realtime-sync";
const EVENT_NAME = "lablink:sync";

let sharedChannel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

/**
 * Notify same-tab listeners and other browser tabs that a resource changed.
 */
export function emitSync(topics: SyncTopic | SyncTopic[], detail?: unknown): void {
  const topicList = Array.isArray(topics) ? topics : [topics];
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(EVENT_NAME, { detail: { topics: topicList, detail } }),
    );
  }
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage({ topics: topicList, detail });
    } catch {
      // Ignore BroadcastChannel errors
    }
  }
}

/**
 * Subscribe to same-tab and cross-tab sync events for any matching topic.
 */
export function subscribeSync(
  topics: SyncTopic[],
  callback: (detail?: unknown) => void,
): () => void {
  if (typeof window === "undefined") return () => {};

  const handleEvent = (e: Event) => {
    const customEvent = e as CustomEvent<{ topics?: SyncTopic[]; detail?: unknown }>;
    const eventTopics = customEvent.detail?.topics || [];
    if (eventTopics.some((t) => topics.includes(t))) {
      callback(customEvent.detail?.detail);
    }
  };

  window.addEventListener(EVENT_NAME, handleEvent);

  const ch = getChannel();
  const handleMessage = (e: MessageEvent<{ topics?: SyncTopic[]; detail?: unknown }>) => {
    const msgTopics = e.data?.topics || [];
    if (msgTopics.some((t) => topics.includes(t))) {
      callback(e.data?.detail);
    }
  };

  if (ch) {
    ch.addEventListener("message", handleMessage);
  }

  return () => {
    window.removeEventListener(EVENT_NAME, handleEvent);
    if (ch) {
      ch.removeEventListener("message", handleMessage);
    }
  };
}
