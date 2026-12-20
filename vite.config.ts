import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  worker: { format: 'es' },
  build: {
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three',
              test: /node_modules[\\/]three[\\/]/,
              priority: 40,
            },
            {
              name: 'element-plus',
              test: /node_modules[\\/](@element-plus|element-plus)[\\/]/,
              priority: 30,
            },
            {
              name: 'markdown',
              test: /node_modules[\\/](markdown-it|highlight\.js)[\\/]/,
              priority: 20,
            },
            {
              name: 'vue',
              test: /node_modules[\\/](@vue|vue|pinia)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      '^/api/(designs|config/llm|rag/feedback)(/|$)': {
        target: 'http://127.0.0.1:7002',
        changeOrigin: true,
      },
      '/api': {
        target: 'http://127.0.0.1:7000',
        changeOrigin: true,
      },
      '/ws/presence': {
        target: 'ws://127.0.0.1:7001',
        ws: true,
        changeOrigin: true,
      },
      '/ws/agent': {
        target: 'ws://127.0.0.1:7002',
        ws: true,
        changeOrigin: true,
      },
    },
  },
})
