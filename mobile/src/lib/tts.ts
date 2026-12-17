import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { ChapterData } from "./api";

export interface SpeechSynthesisVoice {
  voiceURI: string;
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
}

export type PlaybackState = "idle" | "playing" | "paused" | "ended";

interface Chunk {
  text: string;
  paragraphIndex: number;
  words: number;
}

interface ChunkPayload {
  id: string;
  text: string;
}

interface NativeTtsPlugin {
  speakChunks(options: {
    chunks: ChunkPayload[];
    rate: number;
    pitch: number;
    voice?: number;
    // The chapter's own next-chapter URL and the current words-per-chunk
    // setting, so native code can keep going on its own -- including
    // fetching and speaking the *next* chapter -- without needing JS to
    // still be running once this batch's last chunk finishes. See
    // NativeTtsPlugin.kt's class comment for why that matters.
    nextUrl?: string;
    wordsPerChunk: number;
  }): Promise<void>;
  stop(): Promise<void>;
  getVoices(): Promise<{ voices: SpeechSynthesisVoice[] }>;
  openInstall(): Promise<void>;
  addListener(eventName: string, listenerFunc: (data: any) => void): Promise<PluginListenerHandle>;
}

// Backed by android/.../NativeTtsPlugin.kt. Every remaining chunk of the
// chapter is submitted to the engine's own QUEUE_ADD queue in a single
// batch (speakChunks below), tracking progress via events
// (utteranceStart/utteranceDone) instead of gating each speak() call on
// the previous one settling -- there's no JS round trip sitting inside
// any chunk boundary for the engine to trip over. What actually fixed a
// long-standing word-dropping bug wasn't this batching (tried and ruled
// out on its own) but chunking per word instead of per sentence -- see
// the comment on splitIntoChunks() below for the rest of that history.
const NativeTts = registerPlugin<NativeTtsPlugin>("NativeTts");

// Chunk granularity has been tested from sentence-sized (~220 chars) up
// to near Android's ~4000-char per-utterance ceiling (whole paragraphs
// as one speak() call) -- both lost words identically. Chunking one word
// per utterance was what actually fixed the clipping, confirmed by
// testing on-device, but it's slow and choppy: every word is its own
// speak() call, with none of the natural cross-word prosody a real
// sentence gets, and per-utterance overhead accumulates across a whole
// chapter's worth of individually-queued words. Grouping a handful of
// words per chunk is a middle ground: enough utterance boundaries close
// together that whatever fixed the one-word case should still apply, but
// far fewer of them than one-per-word, so both the per-utterance
// overhead and the choppiness should drop. The right group size for this
// trade-off isn't known yet, so it's a user-adjustable setting
// (TtsSettings.wordsPerChunk) rather than a fixed constant -- see
// setWordsPerChunk() below for changing it live, mid-chapter.
export const DEFAULT_WORDS_PER_CHUNK = 5;

function splitIntoChunks(paragraphs: string[], wordsPerChunk: number): Chunk[] {
  const chunks: Chunk[] = [];
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const words = paragraph.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += wordsPerChunk) {
      const slice = words.slice(i, i + wordsPerChunk);
      chunks.push({ text: slice.join(" "), paragraphIndex, words: slice.length });
    }
  });
  return chunks;
}

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `${Date.now()}-${idCounter}`;
}

let voicesCache: SpeechSynthesisVoice[] | null = null;

export async function getVoices(forceRefresh = false): Promise<SpeechSynthesisVoice[]> {
  if (!voicesCache || forceRefresh) {
    const { voices } = await NativeTts.getVoices();
    voicesCache = voices;
  }
  return voicesCache;
}

// Opens Android's system screen for installing/managing TTS voice data
// (Settings > Text-to-speech). This is how you get higher-quality voices
// (e.g. Google's "Wavenet"-style natural voices) beyond whatever shipped
// on the device by default -- it's a system-level install, not something
// this app can do on its own.
export function openVoiceInstall(): Promise<void> {
  return NativeTts.openInstall();
}

export interface TtsCallbacks {
  onStateChange?: (state: PlaybackState) => void;
  onParagraphChange?: (paragraphIndex: number) => void;
  // Fires once there's truly nothing left to play -- the last chapter in
  // the book finished and there was no next-chapter URL to advance to.
  // (Advancing to a next chapter that *does* exist is now handled
  // natively; see NativeTtsPlugin.kt and onChapterAdvanced below.)
  onChapterEnd?: () => void;
  // Fires when native code has already fetched and started speaking a
  // new chapter on its own -- see NativeTtsPlugin.kt's class comment for
  // why this happens natively instead of via a JS-driven fetch. By the
  // time this arrives, audio for the new chapter may already be
  // playing; this is purely for the caller to sync its own UI/history/
  // storage state (Reader.tsx) to match. Can fire more than once in a
  // row if the screen was off through several short chapters.
  onChapterAdvanced?: (chapter: ChapterData) => void;
  onError?: (message: string) => void;
}

export class TtsController {
  private paragraphs: string[] = [];
  private wordsPerChunk: number;
  private chunks: Chunk[] = [];
  private chunkIndex = 0;
  // The current chapter's own next-chapter URL, handed to native code
  // on every speakChunks() call so it can auto-advance on its own --
  // see NativeTtsPlugin.kt. Kept in sync with each chapterAdvanced event
  // too, so the chain keeps working across any number of chapters.
  private nextUrl: string | null = null;
  private rate: number;
  private pitch: number;
  private voiceIndex: number | null = null;
  private state: PlaybackState = "idle";
  private callbacks: TtsCallbacks;
  private lastReportedParagraph = -1;
  // Maps an utterance id from the current batch back to its index into
  // `chunks`, for live highlighting. Filled by submitBatch() for chunks
  // this controller queued, and from chapterAdvanced's chunkIds for a
  // chapter native code queued on its own. Replaced wholesale whenever
  // the batch changes, so an event from a superseded batch (pause/stop/
  // skip/setting change) isn't found here and is ignored.
  private idToChunkIndex = new Map<string, number>();
  // Highlighting has two sources. The engine's own utteranceStart/
  // utteranceDone events are the truth whenever they arrive. Some
  // engines skip them for chunks in the middle of a long batch, though,
  // so a timer, estimated from each chunk's word count and the
  // current rate, keeps the highlight moving through any gap. Each real
  // event re-anchors the timer and may pull back a guess that ran
  // ahead, and the gaps between real events calibrate the estimate to
  // this voice's actual pace.
  private chunkTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmedIndex = -1;
  private confirmedAt = 0;
  // ~170 words per minute at rate 1 until real events say otherwise.
  private msPerWordAtRate1 = 60000 / 170;

  constructor(rate: number, pitch: number, wordsPerChunk: number, callbacks: TtsCallbacks = {}) {
    this.rate = rate;
    this.pitch = pitch;
    this.wordsPerChunk = wordsPerChunk;
    this.callbacks = callbacks;
    void NativeTts.addListener("utteranceStart", ({ id }) => this.handleUtteranceStart(id));
    void NativeTts.addListener("utteranceDone", ({ id }) => this.handleUtteranceDone(id));
    void NativeTts.addListener("utteranceError", ({ id, message }) => this.handleUtteranceError(id, message));
    void NativeTts.addListener("chapterAdvanced", (data: ChapterData) => this.handleChapterAdvanced(data));
    void NativeTts.addListener("autoAdvanceError", ({ message }: { message?: string }) =>
      this.callbacks.onError?.(message ?? "Failed to load the next chapter"),
    );
    void NativeTts.addListener("playbackEnded", () => this.handlePlaybackEnded());
  }

  loadParagraphs(paragraphs: string[], nextUrl: string | null, startParagraphIndex = 0) {
    this.interrupt();
    this.paragraphs = paragraphs;
    this.nextUrl = nextUrl;
    this.chunks = splitIntoChunks(paragraphs, this.wordsPerChunk);
    this.chunkIndex = this.chunks.findIndex((c) => c.paragraphIndex >= startParagraphIndex);
    if (this.chunkIndex < 0) this.chunkIndex = 0;
    this.lastReportedParagraph = -1;
    this.setState("idle");
  }

  setVoice(voiceIndex: number | null) {
    this.voiceIndex = voiceIndex;
    if (this.state === "playing") this.restartCurrentChunk();
  }

  // Re-chunks the currently-loaded paragraphs at a new group size,
  // resuming from the same paragraph that was current before the change
  // (chunk-level position within that paragraph isn't preserved, same
  // trade-off as a rate/pitch/voice change mid-chunk).
  setWordsPerChunk(wordsPerChunk: number) {
    if (this.wordsPerChunk === wordsPerChunk) return;
    this.wordsPerChunk = wordsPerChunk;
    if (this.paragraphs.length === 0) return;
    const currentParagraph = this.chunks[this.chunkIndex]?.paragraphIndex ?? 0;
    const wasPlaying = this.state === "playing";
    this.interrupt();
    this.chunks = splitIntoChunks(this.paragraphs, this.wordsPerChunk);
    this.chunkIndex = this.chunks.findIndex((c) => c.paragraphIndex >= currentParagraph);
    if (this.chunkIndex < 0) this.chunkIndex = 0;
    if (wasPlaying) {
      this.setState("playing");
      this.submitBatch();
    } else {
      this.reportParagraph();
    }
  }

  setRate(rate: number) {
    this.rate = rate;
    if (this.state === "playing") this.restartCurrentChunk();
  }

  setPitch(pitch: number) {
    this.pitch = pitch;
    if (this.state === "playing") this.restartCurrentChunk();
  }

  play() {
    if (this.chunks.length === 0 || this.state === "playing") return;
    this.setState("playing");
    this.submitBatch();
  }

  pause() {
    if (this.state !== "playing") return;
    this.interrupt();
    this.setState("paused");
  }

  stop() {
    this.interrupt();
    this.setState("idle");
  }

  skipForward() {
    const paragraph = this.chunks[this.chunkIndex]?.paragraphIndex ?? 0;
    const nextIndex = this.chunks.findIndex((c) => c.paragraphIndex > paragraph);
    if (nextIndex >= 0) this.jumpToChunk(nextIndex);
  }

  skipBackward() {
    const paragraph = this.chunks[this.chunkIndex]?.paragraphIndex ?? 0;
    let target = -1;
    for (let i = this.chunkIndex - 1; i >= 0; i--) {
      if (this.chunks[i].paragraphIndex < paragraph) {
        target = this.chunks.findIndex((c) => c.paragraphIndex === this.chunks[i].paragraphIndex);
        break;
      }
    }
    if (target >= 0) this.jumpToChunk(target);
  }

  jumpToParagraph(paragraphIndex: number) {
    const idx = this.chunks.findIndex((c) => c.paragraphIndex >= paragraphIndex);
    if (idx >= 0) this.jumpToChunk(idx);
  }

  getState(): PlaybackState {
    return this.state;
  }

  private jumpToChunk(index: number) {
    const wasPlaying = this.state === "playing";
    this.interrupt();
    this.chunkIndex = index;
    if (wasPlaying) {
      this.setState("playing");
      this.submitBatch();
    } else {
      this.reportParagraph();
    }
  }

  private restartCurrentChunk() {
    this.interrupt();
    this.setState("playing");
    this.submitBatch();
  }

  private interrupt() {
    this.idToChunkIndex = new Map();
    this.clearChunkTimer();
    this.resetTracking();
    void NativeTts.stop();
  }

  private setState(state: PlaybackState) {
    this.state = state;
    this.callbacks.onStateChange?.(state);
  }

  private reportParagraph() {
    const p = this.chunks[this.chunkIndex]?.paragraphIndex;
    if (p !== undefined && p !== this.lastReportedParagraph) {
      this.lastReportedParagraph = p;
      this.callbacks.onParagraphChange?.(p);
    }
  }

  // Submits every remaining chunk (from chunkIndex onward) to the engine
  // in one batch and lets it own the pacing between them entirely, along
  // with nextUrl so it can auto-advance past this batch's end on its
  // own -- see NativeTtsPlugin.kt. This is a defensive guard against
  // being called with nothing left to submit at all (e.g. jumping past
  // the last chunk); it's not the normal "chapter ended" path -- that's
  // playbackEnded, fired natively once an actual queued batch's last
  // utterance finishes with no next chapter to go to.
  private submitBatch() {
    const remaining = this.chunks.slice(this.chunkIndex);
    if (remaining.length === 0) {
      this.setState("ended");
      this.callbacks.onChapterEnd?.();
      return;
    }
    const map = new Map<string, number>();
    const payload: ChunkPayload[] = remaining.map((chunk, i) => {
      const id = nextId();
      map.set(id, this.chunkIndex + i);
      return { id, text: chunk.text };
    });
    this.idToChunkIndex = map;
    this.resetTracking();
    this.reportParagraph();
    this.scheduleChunkTimer();
    NativeTts.speakChunks({
      chunks: payload,
      rate: this.rate,
      pitch: this.pitch,
      voice: this.voiceIndex ?? undefined,
      nextUrl: this.nextUrl ?? undefined,
      wordsPerChunk: this.wordsPerChunk,
    }).catch(() => {
      this.callbacks.onError?.("Speech error while reading this chapter.");
    });
  }

  private clearChunkTimer() {
    if (this.chunkTimer !== null) {
      clearTimeout(this.chunkTimer);
      this.chunkTimer = null;
    }
  }

  private resetTracking() {
    this.confirmedIndex = -1;
    this.confirmedAt = 0;
  }

  // Floored so a very high rate or a one-word chunk can't produce a
  // near-zero timer.
  private estimateChunkDurationMs(idx: number): number {
    const words = this.chunks[idx]?.words ?? 1;
    return Math.max(120, (words * this.msPerWordAtRate1) / this.rate);
  }

  // Counts from whichever chunk is current right now, so the guess never
  // drifts more than one chunk past the last thing that actually moved
  // it. While the engine is actively reporting progress it gets extra
  // slack before the timer steps in, which keeps a slightly-fast estimate
  // from visibly racing ahead and snapping back; once it has gone quiet
  // the timer runs at the plain estimate.
  private scheduleChunkTimer() {
    this.clearChunkTimer();
    if (this.state !== "playing" || this.chunkIndex >= this.chunks.length - 1) return;
    const estimate = this.estimateChunkDurationMs(this.chunkIndex);
    const engineActive = this.confirmedIndex >= 0 && Date.now() - this.confirmedAt < estimate * 3;
    this.chunkTimer = setTimeout(() => {
      this.chunkTimer = null;
      this.chunkIndex += 1;
      this.reportParagraph();
      this.scheduleChunkTimer();
    }, estimate * (engineActive ? 1.5 : 1));
  }

  // A real position from the engine. Events can arrive late or out of
  // order (start and done for neighbouring chunks race), so anything
  // behind the furthest real position already seen is ignored -- but a
  // real position does override the timer's guess in either direction.
  private confirmChunk(idx: number) {
    if (idx < this.confirmedIndex) return;
    const now = Date.now();
    if (this.confirmedIndex >= 0 && idx > this.confirmedIndex) {
      let words = 0;
      for (let i = this.confirmedIndex; i < idx; i++) words += this.chunks[i]?.words ?? 0;
      const elapsed = now - this.confirmedAt;
      if (words > 0 && elapsed > 100 && elapsed < 30000) {
        const sample = (elapsed / words) * this.rate;
        this.msPerWordAtRate1 = Math.min(1000, Math.max(150, this.msPerWordAtRate1 * 0.8 + sample * 0.2));
      }
    }
    if (idx > this.confirmedIndex) {
      this.confirmedIndex = idx;
      this.confirmedAt = now;
    }
    if (idx !== this.chunkIndex) {
      this.chunkIndex = idx;
      this.reportParagraph();
    }
    this.scheduleChunkTimer();
  }

  private handleUtteranceStart(id: string) {
    const idx = this.idToChunkIndex.get(id);
    if (idx === undefined) return;
    this.confirmChunk(idx);
  }

  private handleUtteranceDone(id: string) {
    const idx = this.idToChunkIndex.get(id);
    if (idx === undefined) return;
    this.confirmChunk(Math.min(idx + 1, this.chunks.length - 1));
  }

  private handleUtteranceError(id: string, message: string | undefined) {
    if (this.idToChunkIndex.get(id) === undefined) return;
    this.callbacks.onError?.(`Speech error: ${message ?? "unknown"}`);
  }

  // Native has already fetched this chapter and started speaking it
  // (queued right behind whatever was playing before, no gap) by the
  // time this fires -- this just syncs this controller's own
  // bookkeeping to match, plus notifies the caller (Reader.tsx) so it
  // can update UI/history/storage. chunkIds are the ids native gave this
  // chapter's chunks, in order; both sides chunk the text identically,
  // so they map one-to-one onto `chunks` and highlighting keeps tracking
  // the engine's events. If the counts ever disagree, the timer alone
  // carries the highlight for this chapter.
  private handleChapterAdvanced(data: ChapterData & { chunkIds?: string[] }) {
    const { chunkIds, ...chapter } = data;
    this.paragraphs = chapter.paragraphs;
    this.nextUrl = chapter.nextUrl;
    this.chunks = splitIntoChunks(chapter.paragraphs, this.wordsPerChunk);
    this.chunkIndex = 0;
    this.idToChunkIndex = new Map();
    if (chunkIds && chunkIds.length === this.chunks.length) {
      chunkIds.forEach((id, i) => this.idToChunkIndex.set(id, i));
    }
    this.resetTracking();
    this.lastReportedParagraph = -1;
    if (this.state !== "playing") this.setState("playing");
    this.reportParagraph();
    this.scheduleChunkTimer();
    this.callbacks.onChapterAdvanced?.(chapter);
  }

  // There's truly nothing left to play -- the chapter that just
  // finished had no next-chapter URL to advance to (fired natively; see
  // NativeTtsPlugin.kt's maybeAutoAdvance()).
  private handlePlaybackEnded() {
    this.clearChunkTimer();
    this.chunkIndex = this.chunks.length;
    this.setState("ended");
    this.callbacks.onChapterEnd?.();
  }
}
