import { fetchChapter, fetchToc, type TocChapter } from "./api";
import {
  cacheChapter,
  getCachedChapter,
  normalizeKey,
  saveBookChapters,
  type BookRecord,
} from "./storage";

export interface DownloadProgress {
  done: number;
  total: number | null;
}

// Walking every chapter of a book one network round trip at a time is
// slow by nature (each one is a real page load through a headless
// WebView, same as reading normally -- see ChapterExtractor.kt), so
// this always fetches the *next* not-yet-cached chapter one at a time
// rather than firing them all off in parallel: parallel requests would
// finish sooner but would also make "how many are done" a much less
// honest progress number, and would hit whatever source site this is
// harder than just reading it normally ever would.
//
// Resuming after being interrupted (app backgrounded, user cancelled,
// a chapter failed) is just calling this again -- already-cached
// chapters are detected and skipped near-instantly, so progress only
// repeats work for whichever chapter was actually in flight when it
// stopped.
async function resolveChapterList(book: BookRecord): Promise<TocChapter[] | null> {
  if (book.chapters && book.chapters.length > 0) return book.chapters;
  if (book.tocUrl) {
    try {
      const toc = await fetchToc(book.tocUrl);
      if (toc.chapters.length > 0) {
        await saveBookChapters(book.id, toc.chapters);
        return toc.chapters;
      }
    } catch {
      // Fall through to the forward-walk below.
    }
  }
  return null;
}

export type DownloadResult = "done" | "paused" | "error";

// Downloads every chapter of `book` from the one being read onward, for offline reading, reporting
// progress as it goes. `shouldStop` is polled between chapters (not
// during one, since a single extraction can't be interrupted mid-flight
// anyway) -- return true from it to pause after whichever chapter is
// currently in flight finishes.
export async function downloadBook(
  book: BookRecord,
  opts: { onProgress: (progress: DownloadProgress) => void; shouldStop: () => boolean },
): Promise<DownloadResult> {
  const list = await resolveChapterList(book);

  if (list) {
    // Start at the chapter being read, not chapter 1: chapters behind it
    // are deliberately cleared as reading moves on (see
    // pruneCachedChaptersBehind), so fetching them again would only undo
    // that.
    const current = normalizeKey(book.currentUrl);
    const start = Math.max(0, list.findIndex((c) => normalizeKey(c.url) === current));
    const remaining = list.slice(start);
    const total = remaining.length;
    let done = 0;
    opts.onProgress({ done, total });
    for (const { url } of remaining) {
      if (opts.shouldStop()) return "paused";
      const cached = await getCachedChapter(url);
      if (!cached) {
        try {
          const data = await fetchChapter(url);
          await cacheChapter(book.id, data);
        } catch {
          return "error";
        }
      }
      done += 1;
      opts.onProgress({ done, total });
    }
    return "done";
  }

  // No table of contents could be found for this book -- best-effort
  // fallback: just follow each chapter's own "next" link forward from
  // wherever it currently is. There's no way to know the total ahead of
  // time, and no way to reach anything *before* the current chapter
  // either, since nothing here knows this book's actual first chapter.
  let url: string | null = book.currentUrl;
  const seen = new Set<string>();
  let done = 0;
  opts.onProgress({ done, total: null });
  while (url && !seen.has(url)) {
    if (opts.shouldStop()) return "paused";
    seen.add(url);
    let data = await getCachedChapter(url);
    if (!data) {
      try {
        data = await fetchChapter(url);
        await cacheChapter(book.id, data);
      } catch {
        return "error";
      }
    }
    done += 1;
    opts.onProgress({ done, total: null });
    url = data.nextUrl;
  }
  return "done";
}
