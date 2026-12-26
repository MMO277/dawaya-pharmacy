import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/* Vendor-only code-splitting (no visual change): Firebase, React and
 * Capacitor change far less often than app code, so a returning pharmacy
 * re-downloads only the small app chunk after an update instead of the
 * whole ~1.1 MB bundle. The service worker precaches every hashed
 * asset referenced by index.html, including these modulepreload chunks,
 * so the offline last-opened shell stays complete. */
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          // Keep Capacitor plugins' lazily-loaded web implementations
          // lazy: forcing them into a vendor chunk would preload code
          // the app only fetches on demand.
          if (/node_modules\/@capacitor[^/]*\/[^/]+\/dist\/esm\/web/.test(id)) return undefined;
          if (/node_modules\/(?:@firebase|firebase)\//.test(id)) return 'vendor-firebase';
          if (/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'vendor-react';
          if (/node_modules\/@capacitor(?:-firebase)?\//.test(id)) return 'vendor-capacitor';
          return undefined;
        },
      },
    },
  },
});
