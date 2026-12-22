import react from '@vitejs/plugin-react'; import { defineConfig } from 'vite'; import path from 'node:path';
export default defineConfig({ root: path.resolve('qa/real/harness'), base: './', plugins: [react()], build: { outDir: path.resolve('/tmp/harness-dist'), emptyOutDir: true } });
