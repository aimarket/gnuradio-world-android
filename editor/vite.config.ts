// Our changed copy of upstream/editor, built for a phone (DESIGN.md section 9).
// upstream/ itself stays as it was downloaded: the generated files and the
// packages come from there, everything under src/ and index.html is ours.
import { resolve } from 'path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error -- plain Node ESM, deliberately not part of the TS program.
import { collectVersions } from '../upstream/editor/gen/gen_versions.mjs';

// `virtual:versions`: see upstream/editor/vite.config.ts.
function versionsPlugin(): Plugin {
  const id = 'virtual:versions';
  const resolved = '\0' + id;
  return {
    name: 'gnuradio-world-versions',
    resolveId(source) { return source === id ? resolved : null; },
    load(loadId) {
      if (loadId !== resolved) return null;
      return `export default ${JSON.stringify(collectVersions())};`;
    },
  };
}

export default defineConfig({
  base: '/',
  publicDir: resolve(__dirname, '../upstream/editor/public'),
  resolve: { alias: { '@': resolve(__dirname, 'src/recording') } },
  build: {
    outDir: process.env.EDITOR_OUT ?? 'dist',
    emptyOutDir: true,
    copyPublicDir: !process.env.EDITOR_OUT, // a quick test build needs only the code
    // Upstream's uploader and its review page need its server, so they are not built.
    rollupOptions: { input: { main: resolve(__dirname, 'index.html'), recording: resolve(__dirname, 'recording/index.html') } },
  },
  plugins: [react({ include: /src\/recording\/.*\.[jt]sx?$/ }), versionsPlugin()],
});
