import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Vite's default esbuild target (~Chrome 87) leaves ES2021 syntax like
  // `||=`/`??=` untranspiled, assuming a modern-enough WebView. Android's
  // System WebView auto-updates via Play Store on real devices, but some
  // devices (and any "google_apis"-only emulator image, which can't use
  // Play Store at all) can be stuck on an older Chromium that throws a
  // SyntaxError on load -- a blank, totally broken app with no fallback.
  // Targeting an older baseline makes esbuild transpile these away.
  build: {
    target: 'es2017',
  },
})
