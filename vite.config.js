import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'

function minWidthMedia() {
  return {
    name: 'min-width-media',
    enforce: 'post',
    generateBundle(_opts, bundle) {
      for (const f of Object.values(bundle)) {
        if (f.type === 'asset' && f.fileName.endsWith('.css') && typeof f.source === 'string') {
          f.source = f.source
            .replace(/\(width>=([^)]+)\)/g, '(min-width:$1)')
            .replace(/\(width<=([^)]+)\)/g, '(max-width:$1)')
        }
      }
    },
  }
}

export default defineConfig({
  plugins: [svelte(), tailwindcss(), minWidthMedia()],
  server: {
    // Dev: forward API + WS to the control-server. Override the target with
    // FP_CONTROL=http://host:port for testing against a remote control-server.
    proxy: {
      '/api': { target: process.env.FP_CONTROL || 'http://127.0.0.1:8080', changeOrigin: true, ws: true },
    },
  },
})
