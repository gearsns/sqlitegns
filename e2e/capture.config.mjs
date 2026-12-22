import { defineConfig } from '@playwright/test'
import base from './playwright.config.mjs'

// マニュアル用の画像と紹介用 GIF を作る設定。通常のテスト（pnpm test）とは別に実行する
export default defineConfig({
  ...base,
  testDir: 'capture',
  testMatch: '*.capture.mjs',
  outputDir: 'test-results/capture',
  workers: 1,
  timeout: 90_000,
  use: {
    ...base.use,
    viewport: { width: 1100, height: 720 },
    colorScheme: 'light',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
  },
})
