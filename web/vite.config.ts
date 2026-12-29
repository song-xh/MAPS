import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': { target: process.env.MAPS_API || 'http://127.0.0.1:8060', ws: true } } },
  build: { outDir: '../maps_workbench/static', emptyOutDir: true },
})
