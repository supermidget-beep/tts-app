import { useEffect } from "react";
import { HashRouter, Route, Routes, useNavigate } from "react-router-dom";
import { Library } from "./pages/Library";
import { Reader } from "./pages/Reader";
import { Settings } from "./pages/Settings";
import { consumePendingShare, onLiveShare } from "./lib/shareListener";
import { getMostRecentlyReadBook } from "./lib/storage";

// Bridges native Android share intents into in-app navigation, and
// resumes the last book being read when there's no share to handle.
// Rendered inside the router (needs useNavigate) but renders nothing
// itself.
function ShareBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    consumePendingShare().then(async (url) => {
      if (cancelled) return;
      if (url) {
        navigate(`/reader?url=${encodeURIComponent(url)}&autoplay=1`);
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
    const unsubscribe = onLiveShare((url) => {
      navigate(`/reader?url=${encodeURIComponent(url)}&autoplay=1`);
    });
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
      <Routes>
        <Route path="/" element={<Library />} />
        <Route path="/reader" element={<Reader />} />
        <Route path="/settings" element={<Settings />} />
      </Routes>
    </HashRouter>
  );
}
