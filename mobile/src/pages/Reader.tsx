import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { fetchChapter, fetchToc, type ChapterData, type TocChapter } from "../lib/api";
import { TtsController, getVoices, type PlaybackState, type SpeechSynthesisVoice } from "../lib/tts";
import {
  cacheChapter,
  getCachedChapter,
  pruneCachedChaptersBehind,
  saveBookChapters,
  updateBookPosition,
  upsertBookFromChapter,
  type HistoryEntry,
} from "../lib/storage";
import { startPlaybackService, stopPlaybackService, setKeepScreenOn } from "../lib/playbackService";
import { useTtsSettings } from "../lib/useTtsSettings";
import { PlayerBar } from "../components/PlayerBar";
import { BackIcon } from "../components/Icons";

export function Reader() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const initialUrl = searchParams.get("url");
  const autoplayParam = searchParams.get("autoplay") === "1";

  const [chapter, setChapter] = useState<ChapterData | null>(null);
  const [chapters, setChapters] = useState<TocChapter[] | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playbackState, setPlaybackState] = useState<PlaybackState>("idle");
  const [currentParagraph, setCurrentParagraph] = useState(0);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  // The wall-clock time the sleep timer should fire at, or null when
  // none is set. Kept as an absolute timestamp (not a remaining
  // duration) so it counts down in real time regardless of pausing and
  // resuming in between -- matching how "sleep timer" works in most
  // audio apps.
  const [sleepTimerEndsAt, setSleepTimerEndsAt] = useState<number | null>(null);
  const sleepTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { settings, update: updateSettings, loaded: settingsLoaded } = useTtsSettings();
  const controllerRef = useRef<TtsController | null>(null);
  const paragraphRefs = useRef<Array<HTMLParagraphElement | null>>([]);
  // Plain ref (not React state) so onChapterEnd reads the latest chapter
  // without going through a setState updater function.
  const chapterRef = useRef<ChapterData | null>(null);
  // Tracks which library entry this reading session belongs to. Kept as a
  // ref (not just derived fresh each load) so auto-advance/next/prev/TOC-
  // jump always update the SAME entry -- re-deriving a book id from each
  // chapter's own page (bookIdFromChapter, via its next/prev/toc link
  // detection) isn't perfectly consistent chapter to chapter, and doing
  // that on every load risked silently splitting one novel into two
  // library rows and dropping a favorite set on the first one.
  const bookIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!settingsLoaded || controllerRef.current) return;
    controllerRef.current = new TtsController(settings.rate, settings.pitch, settings.wordsPerChunk, {
      onStateChange: (state) => {
        setPlaybackState(state);
        // Keeps the app alive and un-throttled with the screen off (see
        // playbackService.ts/PlaybackService.kt) for as long as TTS is
        // actually going, and nothing in particular when it isn't --
        // "ended" briefly passes through here on the way to the next
        // chapter's "playing" during auto-advance, so this flickers the
        // notification off and immediately back on rather than leaving
        // it running across that gap, but the service/wake lock restart
        // is cheap and the gap itself is milliseconds.
        if (state === "playing") {
          void startPlaybackService(chapterRef.current?.title ?? "Wuxia Reader", "Reading aloud");
        } else {
          void stopPlaybackService();
        }
        // Keeping the screen on while playing (if the user has that
        // setting on) is handled by the effect below, which reacts to
        // playbackState directly -- it doesn't need to be set here too.
      },
      onParagraphChange: setCurrentParagraph,
      // Fires only once there's truly no next chapter to advance to --
      // advancing to one that exists is handled natively now (see
      // NativeTtsPlugin.kt and onChapterAdvanced below), so there's
      // nothing to fetch here; this chapter's own state already shows
      // the end correctly via playbackState.
      onChapterEnd: () => {},
      // Native has already fetched and started speaking this chapter on
      // its own (see NativeTtsPlugin.kt) -- this just syncs this
      // component's state/storage to match, via the same path a
      // JS-triggered loadChapter() uses after its own fetch.
      onChapterAdvanced: (data) => void applyChapterData(data, {}),
      onError: (message) => setError(message),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded, settings.rate, settings.pitch, settings.wordsPerChunk]);

  useEffect(() => {
    getVoices().then(setVoices);
  }, []);

  useEffect(() => {
    if (!settingsLoaded || !controllerRef.current) return;
    const idx = settings.voiceURI ? voices.findIndex((v) => v.voiceURI === settings.voiceURI) : -1;
    controllerRef.current.setVoice(idx >= 0 ? idx : null);
  }, [settings.voiceURI, voices, settingsLoaded]);

  // Suppresses the screen's auto-timeout while TTS is actually playing,
  // if the user has that setting on (player bar) -- see the
  // setKeepScreenOn() note in playbackService.ts for why. Keyed on both
  // so toggling the setting mid-playback applies immediately rather than
  // waiting for the next play/pause.
  useEffect(() => {
    if (!settingsLoaded) return;
    void setKeepScreenOn(settings.keepScreenOn && playbackState === "playing");
  }, [settings.keepScreenOn, playbackState, settingsLoaded]);

  // Starting a new timer always clears any previous one first, so
  // picking a different duration just replaces it rather than stacking.
  // Picking "Off" (minutes === null) cancels without scheduling a new
  // one.
  const setSleepTimer = useCallback((minutes: number | null) => {
    if (sleepTimeoutRef.current) {
      clearTimeout(sleepTimeoutRef.current);
      sleepTimeoutRef.current = null;
    }
    if (minutes === null) {
      setSleepTimerEndsAt(null);
      return;
    }
    const ms = minutes * 60 * 1000;
    setSleepTimerEndsAt(Date.now() + ms);
    sleepTimeoutRef.current = setTimeout(() => {
      sleepTimeoutRef.current = null;
      setSleepTimerEndsAt(null);
      controllerRef.current?.stop();
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (sleepTimeoutRef.current) clearTimeout(sleepTimeoutRef.current);
    };
  }, []);

  // Updates this component's own state/storage (React state, book
  // history/position, table-of-contents fetch) to match an
  // already-fetched chapter -- shared by loadChapter() (after its own
  // JS-triggered fetch) and the onChapterAdvanced callback above (after
  // native code fetches a chapter on its own; see NativeTtsPlugin.kt).
  // Deliberately doesn't touch controllerRef/TtsController -- loadChapter
  // still needs to call loadParagraphs()+play() itself since IT'S the
  // one starting playback from scratch, whereas a native auto-advance
  // has already started speaking the new chapter by the time its event
  // arrives, and TtsController already syncs its own bookkeeping to
  // match internally (handleChapterAdvanced in tts.ts).
  const applyChapterData = useCallback(async (data: ChapterData, opts: { isBack?: boolean }) => {
    chapterRef.current = data;
    setChapter(data);
    setCurrentParagraph(0);

    const knownBookId = bookIdRef.current;
    const book = knownBookId
      ? ((await updateBookPosition(knownBookId, data.sourceUrl, data.title, { isBack: opts.isBack })) ??
        (await upsertBookFromChapter(data)))
      : await upsertBookFromChapter(data);
    bookIdRef.current = book.id;
    setChapters(book.chapters);
    setHistory(book.history);
    // Opportunistically keeps every chapter actually read available
    // offline too, on top of whatever an explicit preload (lib/offline.ts,
    // Library.tsx) already cached -- covers both loadChapter()'s own
    // fetch and a native auto-advance's chapterAdvanced event, since
    // both funnel through here. Then frees this book's chapters that are
    // now well behind the reader (see pruneCachedChaptersBehind).
    void cacheChapter(book.id, data).then(() => pruneCachedChaptersBehind(book, data.sourceUrl));

    if (data.tocUrl && !book.chapters) {
      fetchToc(data.tocUrl)
        .then((toc) => {
          if (toc.chapters.length > 0) {
            setChapters(toc.chapters);
            void saveBookChapters(book.id, toc.chapters);
          }
        })
        .catch(() => {
          // Table of contents is a nice-to-have; ignore failures.
        });
    }
  }, []);

  const loadChapter = useCallback(async (url: string, opts: { autoplay: boolean; isBack?: boolean }) => {
    setLoading(true);
    setError(null);
    try {
      // A chapter preloaded for offline reading (or just previously
      // visited -- applyChapterData caches every chapter it sees) opens
      // straight from here with no network needed at all.
      const data = (await getCachedChapter(url)) ?? (await fetchChapter(url));
      await applyChapterData(data, { isBack: opts.isBack });
      controllerRef.current?.loadParagraphs(data.paragraphs, data.nextUrl, 0);
      if (opts.autoplay) controllerRef.current?.play();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [applyChapterData]);

  // A link from outside the app (share, wuxiareader://) carries a `t`
  // stamp, so it counts as a new request even when it names the chapter
  // that's already open.
  const requestKey = `${initialUrl ?? ""}|${searchParams.get("t") ?? ""}`;
  const loadedRequestRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialUrl || loadedRequestRef.current === requestKey) return;
    loadedRequestRef.current = requestKey;
    void loadChapter(initialUrl, { autoplay: autoplayParam });
    // Only runs for route changes; chapter changes from inside the
    // reader go through loadChapter() directly and don't touch the route.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  useEffect(() => {
    paragraphRefs.current[currentParagraph]?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [currentParagraph]);

  if (!initialUrl) {
    return (
      <div className="page">
        <p>No chapter URL given.</p>
      </div>
    );
  }

  return (
    <div className="page reader-page">
      <header className="reader-header">
        <button
          type="button"
          className="circle-btn"
          onClick={() => navigate("/")}
          aria-label="Back to library"
        >
          <BackIcon />
        </button>
        {history.length > 0 && (
          <button
            type="button"
            className="history-back"
            aria-label="Go back to previous chapter"
            onClick={() => {
              const target = history[history.length - 1];
              const wasPlaying = playbackState === "playing";
              void loadChapter(target.url, { autoplay: wasPlaying, isBack: true });
            }}
          >
            Previous
          </button>
        )}
        {chapters && chapters.length > 0 && (
          <select
            className="chapter-jump"
            value={chapter?.sourceUrl ?? ""}
            onChange={(e) => {
              const wasPlaying = playbackState === "playing";
              void loadChapter(e.target.value, { autoplay: wasPlaying });
            }}
          >
            {chapters.map((c) => (
              <option key={c.url} value={c.url}>
                {c.title}
              </option>
            ))}
          </select>
        )}
      </header>

      {loading && (
        <div className="skeleton" role="status" aria-label="Loading chapter">
          <i />
          <i />
          <i />
          <i />
        </div>
      )}
      {error && (
        <div className="status error">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => loadChapter(chapter?.sourceUrl ?? initialUrl, { autoplay: false })}
          >
            Retry
          </button>
        </div>
      )}

      {chapter && !loading && (
        <>
          <h1 className="rise" key={chapter.sourceUrl}>
            {chapter.title}
          </h1>
          <article
            className={playbackState === "playing" ? "chapter-text speaking" : "chapter-text"}
          >
            {chapter.paragraphs.map((p, i) => (
              <p
                key={i}
                ref={(el) => {
                  paragraphRefs.current[i] = el;
                }}
                className={i === currentParagraph ? "current" : undefined}
                onClick={() => controllerRef.current?.jumpToParagraph(i)}
              >
                {p}
              </p>
            ))}
          </article>
        </>
      )}

      {chapter && (
        <PlayerBar
          title={chapter.title}
          state={playbackState}
          progress={(currentParagraph + 1) / Math.max(1, chapter.paragraphs.length)}
          settings={settings}
          voices={voices}
          hasNext={Boolean(chapter.nextUrl)}
          hasPrev={Boolean(chapter.prevUrl)}
          onPlayPause={() => {
            if (playbackState === "playing") controllerRef.current?.pause();
            else controllerRef.current?.play();
          }}
          onSkipForward={() => controllerRef.current?.skipForward()}
          onSkipBackward={() => controllerRef.current?.skipBackward()}
          onNextChapter={() =>
            chapter.nextUrl && loadChapter(chapter.nextUrl, { autoplay: playbackState === "playing" })
          }
          onPrevChapter={() =>
            chapter.prevUrl && loadChapter(chapter.prevUrl, { autoplay: playbackState === "playing" })
          }
          onRateChange={(rate) => {
            updateSettings({ rate });
            controllerRef.current?.setRate(rate);
          }}
          onPitchChange={(pitch) => {
            updateSettings({ pitch });
            controllerRef.current?.setPitch(pitch);
          }}
          onVoiceChange={(voiceURI) => updateSettings({ voiceURI: voiceURI || null })}
          onWordsPerChunkChange={(wordsPerChunk) => {
            updateSettings({ wordsPerChunk });
            controllerRef.current?.setWordsPerChunk(wordsPerChunk);
          }}
          sleepTimerEndsAt={sleepTimerEndsAt}
          onSleepTimerChange={setSleepTimer}
          onKeepScreenOnChange={(keepScreenOn) => updateSettings({ keepScreenOn })}
        />
      )}
    </div>
  );
}
