import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  clearCachedChapters,
  countCachedChapters,
  deleteBook,
  listBooks,
  setBookOfflineState,
  setFavorite,
  type BookRecord,
  type OfflineState,
} from "../lib/storage";
import { downloadBook, type DownloadProgress } from "../lib/offline";
import { setKeepScreenOn } from "../lib/playbackService";
import { relativeTime } from "../lib/relativeTime";
import {
  ChevronDownIcon,
  CloseIcon,
  DownloadIcon,
  SettingsIcon,
  PlayIcon,
  StarIcon,
} from "../components/Icons";

// A stand-in for cover art (there isn't any -- these are scraped chapter
// pages, not a catalog with real artwork): a gradient tile with the
// book's first letter, colored consistently per book so the library
// still reads as a shelf of distinct titles at a glance.
const COVER_GRADIENTS = [
  ["#ff7a45", "#a83a12"],
  ["#f2b84b", "#9a6510"],
  ["#e0457b", "#86163f"],
  ["#4e9bd1", "#1f4f75"],
  ["#3fbf9a", "#17644f"],
  ["#9b7bea", "#4b2f9e"],
];
function coverStyle(id: string): CSSProperties {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  const [from, to] = COVER_GRADIENTS[hash % COVER_GRADIENTS.length];
  return { background: `linear-gradient(150deg, ${from}, ${to})` };
}

function Cover({ book, large }: { book: BookRecord; large?: boolean }) {
  return (
    <span className={large ? "book-tile large" : "book-tile"} style={coverStyle(book.id)}>
      {book.title.charAt(0).toUpperCase() || "?"}
    </span>
  );
}

function chapterCountLabel(book: BookRecord): string | null {
  if (book.chapters) return `${book.chapters.length} chapters`;
  return null;
}

export function Library() {
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [offlineCounts, setOfflineCounts] = useState<Record<string, number>>({});
  const [manualUrl, setManualUrl] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const navigate = useNavigate();
  // Set when a wuxiareader:// link couldn't be resolved (see
  // lib/deepLink.ts), e.g. no book matched the name it asked for.
  const notice = useSearchParams()[0].get("notice");

  // One stop-flag per book currently downloading, so a pause (tapped by
  // the user, or the app going to the background) can tell an
  // in-progress downloadBook() loop to stop after its current chapter
  // instead of racing a second loop for the same book.
  const stopFlags = useRef<Map<string, { stop: boolean }>>(new Map());
  const activeDownloads = useRef(0);

  const refresh = () => {
    listBooks().then((all) => {
      setBooks(all);
      Promise.all(all.map((b) => countCachedChapters(b.id))).then((counts) => {
        setOfflineCounts(Object.fromEntries(all.map((b, i) => [b.id, counts[i]])));
      });
    });
  };

  useEffect(refresh, []);

  // Preloading has to run in the foreground (see lib/offline.ts) -- if
  // the screen turns off or the app gets backgrounded mid-download,
  // stop cleanly rather than leave a request hanging indefinitely. The
  // user can just tap "Resume" next time they're back; already-cached
  // chapters make that pick up right where it left off.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        for (const flag of stopFlags.current.values()) flag.stop = true;
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  const openUrl = (url: string) => {
    navigate(`/reader?url=${encodeURIComponent(url)}`);
  };

  const handleRemove = async (id: string) => {
    const flag = stopFlags.current.get(id);
    if (flag) flag.stop = true;
    await deleteBook(id);
    setBooks((prev) => prev.filter((b) => b.id !== id));
  };

  const handleToggleFavorite = async (book: BookRecord) => {
    const wasFavorite = book.favorite ?? false;
    setBooks((prev) =>
      prev
        .map((b) => (b.id === book.id ? { ...b, favorite: !wasFavorite } : b))
        .sort((a, b) => Number(b.favorite ?? false) - Number(a.favorite ?? false)),
    );
    await setFavorite(book.id, !wasFavorite);
  };

  const updateBookState = (id: string, patch: Partial<BookRecord>) => {
    setBooks((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const startDownload = async (book: BookRecord) => {
    const flag = { stop: false };
    stopFlags.current.set(book.id, flag);
    if (activeDownloads.current === 0) void setKeepScreenOn(true);
    activeDownloads.current += 1;

    // Tracked locally rather than read back out of React state, since
    // setState is async and batched -- this is always the exact progress
    // the last onProgress call reported, no matter how React's own
    // update to `books` has or hasn't landed yet.
    let last: DownloadProgress = { done: 0, total: book.chapters?.length ?? null };
    const setOffline = (status: OfflineState["status"]) => {
      const offline: OfflineState = { status, done: last.done, total: last.total, updatedAt: Date.now() };
      updateBookState(book.id, { offline });
      void setBookOfflineState(book.id, offline);
    };
    setOffline("downloading");

    try {
      const result = await downloadBook(book, {
        shouldStop: () => flag.stop,
        onProgress: (progress) => {
          last = progress;
          setOffline("downloading");
        },
      });
      setOffline(result);
      const n = await countCachedChapters(book.id);
      setOfflineCounts((prev) => ({ ...prev, [book.id]: n }));
    } finally {
      stopFlags.current.delete(book.id);
      activeDownloads.current -= 1;
      if (activeDownloads.current === 0) void setKeepScreenOn(false);
    }
  };

  const handleDownloadClick = (book: BookRecord) => {
    if (book.offline?.status === "downloading") {
      const flag = stopFlags.current.get(book.id);
      if (flag) flag.stop = true;
      return;
    }
    void startDownload(book);
  };

  const handleRemoveDownload = async (book: BookRecord) => {
    await clearCachedChapters(book.id);
    await setBookOfflineState(book.id, undefined);
    updateBookState(book.id, { offline: undefined });
    setOfflineCounts((prev) => ({ ...prev, [book.id]: 0 }));
  };

  const lastRead = books.reduce<BookRecord | null>(
    (latest, b) => (!latest || b.updatedAt > latest.updatedAt ? b : latest),
    null,
  );

  return (
    <div className="page">
      <header className="library-header">
        <h1>Library</h1>
        <button
          type="button"
          className="circle-btn"
          onClick={() => navigate("/settings")}
          aria-label="Settings"
        >
          <SettingsIcon />
        </button>
      </header>

      {notice && (
        <p className="notice rise" role="status">
          {notice}
        </p>
      )}

      {lastRead && (
        <section className="hero rise" aria-label="Continue listening">
          <button type="button" className="hero-main" onClick={() => openUrl(lastRead.currentUrl)}>
            <Cover book={lastRead} large />
            <span className="book-info">
              <span className="eyebrow">Continue listening</span>
              <span className="hero-title">{lastRead.title}</span>
              <span className="book-sub">{lastRead.currentTitle}</span>
            </span>
          </button>
          <button
            type="button"
            className="play-fab"
            onClick={() =>
              navigate(`/reader?url=${encodeURIComponent(lastRead.currentUrl)}&autoplay=1`)
            }
            aria-label={`Play ${lastRead.title}`}
          >
            <PlayIcon />
          </button>
        </section>
      )}

      <form
        className="manual-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (manualUrl.trim()) openUrl(manualUrl.trim());
        }}
      >
        <input
          id="manual-url"
          type="url"
          placeholder="Paste a chapter link…"
          value={manualUrl}
          onChange={(e) => setManualUrl(e.target.value)}
        />
        <button type="submit" className="primary">
          Open
        </button>
      </form>

      {books.length === 0 ? (
        <p className="status">
          Nothing here yet. Share a chapter link from Chrome using "Wuxia Reader" in the share
          sheet, or paste a link above.
        </p>
      ) : (
        <>
          <h2 className="section-label">Your books</h2>
          <ul className="book-list">
            {books.map((book, index) => {
              const offline = book.offline;
              const downloadedCount = offlineCounts[book.id] ?? 0;
              const isExpanded = expandedId === book.id;
              const history = book.history ?? [];
              const recent = [
                { url: book.currentUrl, title: book.currentTitle, isCurrent: true },
                ...[...history].reverse().map((h) => ({ ...h, isCurrent: false })),
              ].slice(0, 5);

              return (
                <li
                  key={book.id}
                  className="book-card rise"
                  style={{ "--i": Math.min(index + 1, 8) } as CSSProperties}
                >
                  <button
                    type="button"
                    className="book-main"
                    onClick={() => openUrl(book.currentUrl)}
                  >
                    <Cover book={book} />
                    <span className="book-info">
                      <span className="book-title">{book.title}</span>
                      <span className="book-sub">{book.currentTitle}</span>
                      <span className="book-meta">
                        {relativeTime(book.updatedAt)}
                        {chapterCountLabel(book) ? ` · ${chapterCountLabel(book)}` : ""}
                      </span>
                      {downloadedCount > 0 && (
                        <span className="badge">
                          <DownloadIcon /> {downloadedCount} offline
                        </span>
                      )}
                    </span>
                  </button>

                  <div className="book-actions">
                    <button
                      type="button"
                      className={
                        book.favorite ? "icon-btn book-favorite on" : "icon-btn book-favorite"
                      }
                      onClick={() => handleToggleFavorite(book)}
                      aria-label={
                        book.favorite ? `Unfavorite ${book.title}` : `Favorite ${book.title}`
                      }
                      aria-pressed={book.favorite ?? false}
                    >
                      <StarIcon filled={book.favorite ?? false} />
                    </button>
                    <button
                      type="button"
                      className={isExpanded ? "icon-btn chevron open" : "icon-btn chevron"}
                      onClick={() => setExpandedId(isExpanded ? null : book.id)}
                      aria-label={isExpanded ? "Hide recent chapters" : "Show recent chapters"}
                      aria-expanded={isExpanded}
                    >
                      <ChevronDownIcon />
                    </button>
                    <button
                      type="button"
                      className="icon-btn book-remove"
                      onClick={() => handleRemove(book.id)}
                      aria-label={`Remove ${book.title}`}
                    >
                      <CloseIcon />
                    </button>
                  </div>

                  <div className={isExpanded ? "collapse open" : "collapse"} inert={!isExpanded}>
                    <div className="collapse-inner">
                      <div className="book-expanded">
                        <div className="recent-chapters">
                          <span className="recent-chapters-label">Recent chapters</span>
                          <ul>
                            {recent.map((entry) => (
                              <li key={entry.url}>
                                <button
                                  type="button"
                                  className={entry.isCurrent ? "current" : undefined}
                                  onClick={() => openUrl(entry.url)}
                                >
                                  {entry.title}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>

                        <div className="offline-controls">
                          {offline?.status === "downloading" ? (
                            <>
                              <div className="offline-progress-bar">
                                <div
                                  className="offline-progress-fill"
                                  style={{
                                    width: offline.total
                                      ? `${Math.min(100, (offline.done / offline.total) * 100)}%`
                                      : "100%",
                                  }}
                                />
                              </div>
                              <span className="offline-status">
                                Downloading… {offline.done}
                                {offline.total ? ` / ${offline.total}` : ""} chapters
                              </span>
                              <button type="button" onClick={() => handleDownloadClick(book)}>
                                Pause
                              </button>
                            </>
                          ) : offline?.status === "paused" ? (
                            <>
                              <span className="offline-status">
                                Paused — {offline.done}
                                {offline.total ? ` / ${offline.total}` : ""} downloaded
                              </span>
                              <button type="button" onClick={() => handleDownloadClick(book)}>
                                Resume download
                              </button>
                            </>
                          ) : offline?.status === "error" ? (
                            <>
                              <span className="offline-status error">
                                Download stopped — {offline.done} saved so far
                              </span>
                              <button type="button" onClick={() => handleDownloadClick(book)}>
                                Retry
                              </button>
                            </>
                          ) : downloadedCount > 0 ? (
                            <>
                              <span className="offline-status">
                                Available offline ({downloadedCount} chapters)
                              </span>
                              <div className="settings-actions">
                                <button type="button" onClick={() => handleDownloadClick(book)}>
                                  Download more
                                </button>
                                <button type="button" onClick={() => handleRemoveDownload(book)}>
                                  Remove download
                                </button>
                              </div>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="with-icon"
                              onClick={() => handleDownloadClick(book)}
                            >
                              <DownloadIcon /> Download for offline
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
