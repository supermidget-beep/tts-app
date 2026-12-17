import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { ChapterData, TocChapter } from "./api";

export interface HistoryEntry {
  url: string;
  title: string;
}

// How a book's offline download (see lib/offline.ts) is currently
// doing. "total" is null when no table-of-contents could be found, so
// the downloader is just walking nextUrl links forward with no known
// end -- the UI shows a running count instead of a fraction in that
// case.
export interface OfflineState {
  status: "downloading" | "paused" | "done" | "error";
  done: number;
  total: number | null;
  updatedAt: number;
  error?: string;
}

export interface BookRecord {
  id: string;
  title: string;
  siteName: string | null;
  tocUrl: string | null;
  chapters: TocChapter[] | null;
  currentUrl: string;
  currentTitle: string;
  favorite: boolean;
  addedAt: number;
  updatedAt: number;
  // Previously-visited chapters for this book, oldest first, capped at
  // MAX_HISTORY entries -- lets "Back" return to where you actually came
  // from (auto-advance, a TOC jump, a fresh shared link) rather than
  // wherever the site's own "previous chapter" link happens to point,
  // and lets the library show a few recent chapters to jump back into
  // directly. Titles are kept alongside the URL purely so the library
  // can display something readable without re-fetching each one.
  history: HistoryEntry[];
  offline?: OfflineState;
}

const MAX_HISTORY = 5;

// Records saved before `history` held {url,title} objects just have
// plain strings in it -- fill in the URL itself as a placeholder title
// rather than crashing or silently dropping them.
function normalizeHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => (typeof entry === "string" ? { url: entry, title: entry } : entry));
}

export interface TtsSettings {
  rate: number;
  pitch: number;
  voiceURI: string | null;
  wordsPerChunk: number;
  // Whether to suppress the screen's auto-timeout while TTS is actively
  // playing (see setKeepScreenOn() in playbackService.ts). Defaults to on
  // since that's the behavior this app shipped with before it became a
  // user-facing toggle.
  keepScreenOn: boolean;
  // Warm tint over the whole app to cut blue light at night. "auto" is
  // on from 8pm to 7am local time.
  nightLight: NightLightMode;
  // Tint opacity, 0.1 (subtle) to 0.6 (very warm).
  nightLightStrength: number;
}

export type NightLightMode = "off" | "on" | "auto";

// A chapter fetched either by explicitly preloading a book (lib/offline.ts)
// or just by reading it normally -- either way it's cached here, keyed by
// its own normalized URL, so loadChapter() can serve it without the
// network (and so a preload can resume after being interrupted without
// re-fetching what it already has).
export interface CachedChapter {
  url: string;
  bookId: string;
  data: ChapterData;
  cachedAt: number;
}

interface ReaderDB extends DBSchema {
  books: {
    key: string;
    value: BookRecord;
    indexes: { updatedAt: number };
  };
  settings: {
    key: string;
    value: unknown;
  };
  chapterCache: {
    key: string;
    value: CachedChapter;
    indexes: { bookId: string };
  };
}

const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<ReaderDB>> | null = null;

function getDb(): Promise<IDBPDatabase<ReaderDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ReaderDB>("wuxia-tts-reader", DB_VERSION, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          const books = db.createObjectStore("books", { keyPath: "id" });
          books.createIndex("updatedAt", "updatedAt");
          db.createObjectStore("settings");
        }
        if (oldVersion < 2) {
          const cache = db.createObjectStore("chapterCache", { keyPath: "url" });
          cache.createIndex("bookId", "bookId");
        }
      },
    });
  }
  return dbPromise;
}

export function normalizeKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/$/, "")}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

// Best-effort grouping of chapters into a "book": prefer the table-of-
// contents URL (stable per novel); otherwise assume chapter pages live
// under a shared parent path and use that.
export function bookIdFromChapter(chapter: ChapterData): string {
  if (chapter.tocUrl) return normalizeKey(chapter.tocUrl);
  try {
    const u = new URL(chapter.sourceUrl);
    const segments = u.pathname.split("/").filter(Boolean);
    segments.pop();
    return normalizeKey(`${u.origin}/${segments.join("/")}`);
  } catch {
    return normalizeKey(chapter.sourceUrl);
  }
}

// Chapter titles come in two common shapes: "Chapter 5: Trial by Fire"
// (prefix) or "Novel Name - Chapter 5" (suffix). Strip whichever is
// present to get something closer to just the novel's name for grouping
// chapters into one library entry.
function bookTitleFromChapter(chapter: ChapterData): string {
  const suffixStripped = chapter.title.replace(
    /\s*[-–—|:]\s*chapter\s+\d+([:.\-–].*)?$/i,
    "",
  );
  if (suffixStripped.trim() && suffixStripped !== chapter.title) {
    return suffixStripped.trim();
  }
  const prefixStripped = chapter.title.replace(/^\s*chapter\s+\d+[:.\-–]?\s*/i, "");
  return prefixStripped.trim() || chapter.title;
}

export async function upsertBookFromChapter(chapter: ChapterData): Promise<BookRecord> {
  const db = await getDb();
  const id = bookIdFromChapter(chapter);
  const existing = await db.get("books", id);
  const now = Date.now();
  const record: BookRecord = {
    id,
    title: existing?.title ?? bookTitleFromChapter(chapter),
    siteName: chapter.siteName ?? existing?.siteName ?? null,
    tocUrl: chapter.tocUrl ?? existing?.tocUrl ?? null,
    chapters: existing?.chapters ?? null,
    currentUrl: chapter.sourceUrl,
    currentTitle: chapter.title,
    favorite: existing?.favorite ?? false,
    addedAt: existing?.addedAt ?? now,
    updatedAt: now,
    history: normalizeHistory(existing?.history),
    offline: existing?.offline,
  };
  await db.put("books", record);
  return record;
}

export async function setFavorite(id: string, favorite: boolean): Promise<BookRecord | undefined> {
  const db = await getDb();
  const existing = await db.get("books", id);
  if (!existing) return undefined;
  const record: BookRecord = { ...existing, favorite };
  await db.put("books", record);
  return record;
}

export async function saveBookChapters(bookId: string, chapters: TocChapter[]): Promise<void> {
  const db = await getDb();
  const existing = await db.get("books", bookId);
  if (!existing) return;
  await db.put("books", { ...existing, chapters, updatedAt: Date.now() });
}

export async function updateBookPosition(
  bookId: string,
  chapterUrl: string,
  chapterTitle: string,
  opts: { isBack?: boolean } = {},
): Promise<BookRecord | undefined> {
  const db = await getDb();
  const existing = await db.get("books", bookId);
  if (!existing) return undefined;
  const history = normalizeHistory(existing.history);
  let nextHistory = history;
  if (opts.isBack) {
    // The last entry is where we're stepping back TO -- drop it instead
    // of recording this move as a new step. No separate forward/redo
    // stack is kept, so going back once and then forward again just
    // re-adds this chapter to history like any other navigation would.
    nextHistory = history.slice(0, -1);
  } else if (existing.currentUrl && existing.currentUrl !== chapterUrl) {
    nextHistory = [...history, { url: existing.currentUrl, title: existing.currentTitle }].slice(
      -MAX_HISTORY,
    );
  }
  const record: BookRecord = {
    ...existing,
    currentUrl: chapterUrl,
    currentTitle: chapterTitle,
    history: nextHistory,
    updatedAt: Date.now(),
  };
  await db.put("books", record);
  return record;
}

// normalizeHistory() above only runs on the *write* paths -- a record
// written before `history` held {url,title} objects and never written
// again since (no chapter read, no position update) would otherwise come
// back from a plain read with raw strings still in it. Applied here so
// every read sees the same shape regardless of when the record last got
// written.
function normalizeBook(book: BookRecord): BookRecord {
  return { ...book, history: normalizeHistory(book.history) };
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  const db = await getDb();
  const book = await db.get("books", id);
  return book && normalizeBook(book);
}

export async function listBooks(): Promise<BookRecord[]> {
  const db = await getDb();
  const all = (await db.getAllFromIndex("books", "updatedAt")).map(normalizeBook);
  all.reverse(); // most recently read first
  // Favorites float to the top (still most-recent-first within each group).
  // Records saved before the favorite field existed won't have it at all.
  all.sort((a, b) => Number(b.favorite ?? false) - Number(a.favorite ?? false));
  return all;
}

// Unlike listBooks(), doesn't let favorites float to the top -- this is
// specifically "what was actually last read" (for resuming on a cold
// launch), not "what to show first in the library".
export async function getMostRecentlyReadBook(): Promise<BookRecord | undefined> {
  const db = await getDb();
  const all = await db.getAllFromIndex("books", "updatedAt");
  const book = all[all.length - 1];
  return book && normalizeBook(book);
}

export async function deleteBook(id: string): Promise<void> {
  const db = await getDb();
  await db.delete("books", id);
  await clearCachedChapters(id);
}

// Saves a chapter's full extracted data for offline reading, whether it
// got there via an explicit preload (lib/offline.ts) or just by being
// read normally -- loadChapter() always checks here before going to the
// network. Overwrites any previous cache entry for the same URL.
export async function cacheChapter(bookId: string, data: ChapterData): Promise<void> {
  const db = await getDb();
  await db.put("chapterCache", {
    url: normalizeKey(data.sourceUrl),
    bookId,
    data,
    cachedAt: Date.now(),
  });
}

export async function getCachedChapter(url: string): Promise<ChapterData | undefined> {
  const db = await getDb();
  const entry = await db.get("chapterCache", normalizeKey(url));
  return entry?.data;
}

export async function countCachedChapters(bookId: string): Promise<number> {
  const db = await getDb();
  return db.countFromIndex("chapterCache", "bookId", bookId);
}

export async function clearCachedChapters(bookId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction("chapterCache", "readwrite");
  let cursor = await tx.store.index("bookId").openCursor(bookId);
  while (cursor) {
    await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.done;
}

// How many already-read chapters to keep cached behind the current one;
// anything further back is deleted as reading moves forward, so a long
// novel doesn't keep piling up storage. Chapters ahead are never touched.
export const CHAPTERS_KEPT_BEHIND = 10;

// Deletes this one book's cached chapters that sit more than
// CHAPTERS_KEPT_BEHIND chapters before `currentUrl`. Other books are
// untouched. Chapter order comes from the book's table of contents when
// it has one; otherwise from walking each cached chapter's own "previous
// chapter" link back from the current one, which only ever reaches
// chapters that really come before it.
export async function pruneCachedChaptersBehind(book: BookRecord, currentUrl: string): Promise<number> {
  const db = await getDb();
  const currentKey = normalizeKey(currentUrl);
  const toc = book.chapters?.map((c) => normalizeKey(c.url)) ?? [];
  const tocIndex = toc.indexOf(currentKey);
  let removed = 0;

  if (tocIndex >= 0) {
    const stale = new Set(toc.slice(0, Math.max(0, tocIndex - CHAPTERS_KEPT_BEHIND)));
    if (stale.size === 0) return 0;
    const tx = db.transaction("chapterCache", "readwrite");
    let cursor = await tx.store.index("bookId").openCursor(book.id);
    while (cursor) {
      if (stale.has(cursor.value.url)) {
        await cursor.delete();
        removed += 1;
      }
      cursor = await cursor.continue();
    }
    await tx.done;
    return removed;
  }

  const seen = new Set([currentKey]);
  let prev = (await db.get("chapterCache", currentKey))?.data.prevUrl ?? null;
  for (let steps = 1; prev; steps++) {
    const key = normalizeKey(prev);
    if (seen.has(key)) break;
    seen.add(key);
    const entry = await db.get("chapterCache", key);
    if (!entry || entry.bookId !== book.id) break;
    if (steps > CHAPTERS_KEPT_BEHIND) {
      await db.delete("chapterCache", key);
      removed += 1;
    }
    prev = entry.data.prevUrl;
  }
  return removed;
}

export async function setBookOfflineState(
  bookId: string,
  offline: OfflineState | undefined,
): Promise<BookRecord | undefined> {
  const db = await getDb();
  const existing = await db.get("books", bookId);
  if (!existing) return undefined;
  const record: BookRecord = { ...existing, offline };
  await db.put("books", record);
  return record;
}

const DEFAULT_TTS_SETTINGS: TtsSettings = {
  rate: 1,
  pitch: 1,
  voiceURI: null,
  wordsPerChunk: 5,
  keepScreenOn: true,
  nightLight: "auto",
  nightLightStrength: 0.3,
};

export function defaultTtsSettings(): TtsSettings {
  return { ...DEFAULT_TTS_SETTINGS };
}

export async function loadTtsSettings(): Promise<TtsSettings> {
  const db = await getDb();
  const value = (await db.get("settings", "tts")) as TtsSettings | undefined;
  // Spread over the defaults (not just a top-level "??") so settings saved
  // before a new TtsSettings field existed -- wordsPerChunk, previously --
  // still come back with a valid value for it instead of undefined.
  return { ...DEFAULT_TTS_SETTINGS, ...value };
}

export async function saveTtsSettings(settings: TtsSettings): Promise<void> {
  const db = await getDb();
  await db.put("settings", settings, "tts");
}
