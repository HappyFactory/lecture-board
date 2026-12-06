import react from '@vitejs/plugin-react'
import path from 'path'
import { defineConfig } from 'vite'
export default defineConfig({
  plugins: [react()],
  root: path.join(__dirname, 'src/client'),
  publicDir: path.join(__dirname, 'src/client/public'),
  define: { 'process.env.IS_PREACT': JSON.stringify('false') },
  build: { outDir: path.join(__dirname, 'dist/client'), emptyOutDir: true, chunkSizeWarningLimit: 5000 },
  server: { proxy: { '/api': 'http://localhost:3000', '/uploads': 'http://localhost:3000', '/connect': { target: 'ws://localhost:3000', ws: true } } },
})
