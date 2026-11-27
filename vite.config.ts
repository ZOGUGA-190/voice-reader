import { defineConfig } from 'vite';

// Cross-origin isolation lets the voice model use several CPU threads (faster = sooner back to sleep).
// The same headers are set for hosting in public/_headers.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: isolation },
  // Relative paths so the built app works from any folder or host (Cloudflare Pages, Netlify, a subpath...).
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['kokoro-js', '@huggingface/transformers'] },
});
