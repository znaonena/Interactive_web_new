import { defineConfig } from 'vite'
import { resolve } from 'node:path'

export default defineConfig({
  base: process.env.SITE_BASE_PATH || '/',
  build: {
    rollupOptions: {
      input: {
        guestbook: resolve(import.meta.dirname, 'index.html'),
        snow: resolve(import.meta.dirname, 'snow.html'),
        rubber: resolve(import.meta.dirname, 'rubber.html'),
        minecraft: resolve(import.meta.dirname, 'minecraft.html'),
        clock: resolve(import.meta.dirname, 'clock.html'),
        face: resolve(import.meta.dirname, 'face.html'),
        donut: resolve(import.meta.dirname, 'donut.html'),
        silhouette: resolve(import.meta.dirname, 'silhouette.html'),
        guestbookRedirect: resolve(import.meta.dirname, 'guestbook.html'),
      },
    },
  },
})
