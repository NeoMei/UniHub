import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react(), tailwindcss()],
  ssr: { noExternal: true },
  define: isSsrBuild ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {},
  build: {
    outDir: isSsrBuild ? 'dist/server' : 'dist',
    rollupOptions: isSsrBuild ? { output: { format: 'cjs', entryFileNames: 'entry-server.cjs' } } : {},
    copyPublicDir: !isSsrBuild,
    emptyOutDir: true,
    assetsDir: 'assets',
  },
}));
