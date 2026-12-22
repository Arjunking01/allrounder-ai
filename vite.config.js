import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Minimal explicit config so the declared React plugin is actually used by the build.
// NOTE (Phase 2.0.9): written without being able to run `vite build` (registry unreachable) — verify on first install.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', sourcemap: false }
});
