import { useEffect, useRef } from "react";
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
  // useNavigate() hands back a new function every time the route's
  // pathname changes, so depending on it directly re-ran the boot logic
  // below (including "resume the last book") on every page change --
  // which is why tapping Library bounced straight back into a chapter.
  // Read it through a ref instead so the effect runs once per launch.
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  useEffect(() => {
    let cancelled = false;
    const navigate = (to: string) => navigateRef.current(to);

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
      // Only if the user is still on the library screen the app opened
      // on -- never yank them out of somewhere they've already gone.
      const onLanding = window.location.hash.replace(/^#/, "").split("?")[0] || "/";
      if (!cancelled && book && onLanding === "/") {
        navigate(`/reader?url=${encodeURIComponent(book.currentUrl)}`);
      }
    });
    const unsubscribe = onLiveShare((incoming) => void handle(incoming));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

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
