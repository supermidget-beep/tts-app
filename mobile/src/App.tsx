import { useEffect } from "react";
import { HashRouter, Route, Routes, useNavigate } from "react-router-dom";
import { Library } from "./pages/Library";
import { Reader } from "./pages/Reader";
import { Settings } from "./pages/Settings";
import { NightLight } from "./components/NightLight";
import { consumePendingShare, onLiveShare, type IncomingLink } from "./lib/shareListener";
import { resolveDeepLink } from "./lib/deepLink";
import { getMostRecentlyReadBook } from "./lib/storage";

// Bridges native Android share intents and wuxiareader:// links into
// in-app navigation, and resumes the last book being read when there's
// neither to handle. Rendered inside the router (needs useNavigate) but
// renders nothing itself.
function ShareBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;

    // `t` makes each link a fresh request, so tapping a link for the
    // chapter that's already open still reloads it (and starts playing,
    // if asked) instead of being ignored as "same URL".
    const openReader = (url: string, autoplay: boolean) =>
      navigate(
        `/reader?url=${encodeURIComponent(url)}${autoplay ? "&autoplay=1" : ""}&t=${Date.now()}`,
      );

    const handle = async (incoming: IncomingLink) => {
      if (incoming.type === "share") {
        openReader(incoming.url, true);
        return;
      }
      const result = await resolveDeepLink(incoming.link);
      if (cancelled) return;
      if (result.kind === "reader") openReader(result.url, result.autoplay);
      else navigate(result.notice ? `/?notice=${encodeURIComponent(result.notice)}` : "/");
    };

    consumePendingShare().then(async (incoming) => {
      if (cancelled) return;
      if (incoming) {
        await handle(incoming);
        return;
      }
      // No fresh share to open -- this runs once per app boot (same as
      // the share check above), so treat a cold launch like Audible or
      // Kindle do: go straight back to whatever was last being read
      // instead of leaving the user stranded on an empty-feeling
      // library screen every time. Not autoplaying: resuming audio
      // without being asked would be a worse surprise than landing on
      // the library.
      const book = await getMostRecentlyReadBook();
      if (!cancelled && book) {
        navigate(`/reader?url=${encodeURIComponent(book.currentUrl)}`);
      }
    });
    const unsubscribe = onLiveShare((incoming) => void handle(incoming));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [navigate]);

  return null;
}

export default function App() {
  return (
    <HashRouter>
      <ShareBridge />
      <NightLight />
      <Routes>
        <Route path="/" element={<Library />} />
        <Route path="/reader" element={<Reader />} />
        <Route path="/settings" element={<Settings />} />
      </Routes>
    </HashRouter>
  );
}
