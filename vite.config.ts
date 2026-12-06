import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'
import { blockPublicPersonalData, servePersonalData } from './plugins/personal-data.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), servePersonalData(), blockPublicPersonalData()],
  test: {
    // relay/ has its own package and runs in the Workers runtime.
    exclude: [...configDefaults.exclude, 'relay/**'],
  },
})
