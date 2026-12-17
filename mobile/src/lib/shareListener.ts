import { registerPlugin } from "@capacitor/core";
import { extractSharedUrl } from "./urlExtract";
import { isDeepLink } from "./deepLink";

interface ShareReceiverPlugin {
  consumePending(): Promise<{ text?: string }>;
}

// Backed by android/.../ShareReceiverPlugin.kt + MainActivity.kt's
// ACTION_SEND (share sheet) and ACTION_VIEW (wuxiareader:// link) intent
// handling -- both arrive as plain text through the same channel.
const ShareReceiver = registerPlugin<ShareReceiverPlugin>("ShareReceiver");

export type IncomingLink = { type: "share"; url: string } | { type: "deepLink"; link: string };

function interpret(text: string | null | undefined): IncomingLink | null {
  if (isDeepLink(text)) return { type: "deepLink", link: text.trim() };
  const url = extractSharedUrl({ text });
  return url ? { type: "share", url } : null;
}

// Call once on app boot: was this launch triggered by a share or a link?
// A pull rather than a push, so there's no race with this JS listener not
// being registered yet.
export async function consumePendingShare(): Promise<IncomingLink | null> {
  const { text } = await ShareReceiver.consumePending();
  return interpret(text);
}

// One that arrives while the app is already open is pushed live as a
// window event instead (no boot-time race in that case).
export function onLiveShare(handler: (incoming: IncomingLink) => void): () => void {
  const listener = (event: Event) => {
    const incoming = interpret((event as CustomEvent<string>).detail);
    if (incoming) handler(incoming);
  };
  window.addEventListener("wuxiaShare", listener);
  return () => window.removeEventListener("wuxiaShare", listener);
}
