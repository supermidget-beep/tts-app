import { fetchChapter } from "./api";
import { getCachedChapter, getMostRecentlyReadBook, listBooks, type BookRecord } from "./storage";

// Links of the form wuxiareader://<action>?..., opened from anywhere on the
// phone that can show a link -- a chat with an assistant, a note, a
// browser. Android routes them here via the VIEW intent filter in
// AndroidManifest.xml and MainActivity.handleIntent().
//
//   wuxiareader://open?book=<name>     that book, where you left off
//   wuxiareader://open?url=<chapter>   that exact chapter
//   wuxiareader://continue             the last book you read
//   wuxiareader://next[?book=<name>]   the chapter after the last one read
//   wuxiareader://library              the library
//
// Add play=1 to any of them to start reading aloud right away.
export const DEEP_LINK_SCHEME = "wuxiareader:";

export type DeepLinkResult =
  | { kind: "reader"; url: string; autoplay: boolean }
  | { kind: "library"; notice?: string };

export function isDeepLink(text: string | null | undefined): text is string {
  return !!text && text.trim().toLowerCase().startsWith(DEEP_LINK_SCHEME);
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Best match for a spoken/typed book name: exact, then prefix, then
// substring, then every word present in any order. Ties go to the book
// read most recently.
export function findBook(books: BookRecord[], query: string): BookRecord | null {
  const q = normalize(query);
  if (!q) return null;
  const words = q.split(" ");
  const byRecent = [...books].sort((a, b) => b.updatedAt - a.updatedAt);
  const tests: Array<(t: string) => boolean> = [
    (t) => t === q,
    (t) => t.startsWith(q),
    (t) => t.includes(q),
    (t) => words.every((w) => t.includes(w)),
  ];
  for (const test of tests) {
    const hit = byRecent.find((b) => test(normalize(b.title)));
    if (hit) return hit;
  }
  return null;
}

// Cheapest source first: the chapter cache (every chapter read is cached,
// so the current one almost always is), then the table of contents, and
// only then the network.
async function nextChapterUrl(book: BookRecord): Promise<string | null> {
  const cached = await getCachedChapter(book.currentUrl);
  if (cached?.nextUrl) return cached.nextUrl;
  const idx = book.chapters?.findIndex((c) => c.url === book.currentUrl) ?? -1;
  if (book.chapters && idx >= 0 && idx + 1 < book.chapters.length)
    return book.chapters[idx + 1].url;
  try {
    return (await fetchChapter(book.currentUrl)).nextUrl;
  } catch {
    return null;
  }
}

export async function resolveDeepLink(link: string): Promise<DeepLinkResult> {
  let parsed: URL;
  try {
    parsed = new URL(link.trim());
  } catch {
    return { kind: "library", notice: "That Wuxia Reader link couldn't be read." };
  }
  // For a custom scheme, "wuxiareader://next" puts the action in the host.
  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, "")).toLowerCase();
  const params = parsed.searchParams;
  const autoplay = params.get("play") === "1" || params.get("play") === "true";
  const bookQuery = params.get("book");
  const chapterUrl = params.get("url");

  if (action === "library") return { kind: "library" };

  if (action === "open" && chapterUrl && /^https?:\/\//i.test(chapterUrl)) {
    return { kind: "reader", url: chapterUrl, autoplay };
  }

  let book: BookRecord | null | undefined;
  if (bookQuery) {
    book = findBook(await listBooks(), bookQuery);
    if (!book) {
      return { kind: "library", notice: `No book in your library matches "${bookQuery}".` };
    }
  } else {
    book = await getMostRecentlyReadBook();
    if (!book)
      return { kind: "library", notice: "Your library is empty, so there's nothing to open yet." };
  }

  if (action === "next") {
    const next = await nextChapterUrl(book);
    if (!next) {
      return {
        kind: "library",
        notice: `Couldn't find a chapter after "${book.currentTitle}" in ${book.title}.`,
      };
    }
    return { kind: "reader", url: next, autoplay };
  }

  if (action === "open" || action === "continue") {
    return { kind: "reader", url: book.currentUrl, autoplay };
  }

  return { kind: "library", notice: `Wuxia Reader doesn't know the link action "${action}".` };
}
