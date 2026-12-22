# e2e テストと、マニュアル用の画像・GIF

```sh
pnpm install                      # この e2e フォルダで
pnpm exec playwright install chromium
pnpm test                         # 通常のテスト
pnpm run capture                  # docs/images に画像と GIF を作り直す
pnpm run capture manual           # 静止画だけ
pnpm run capture demo             # GIF だけ
```

- GIF の作成には [ffmpeg](https://ffmpeg.org/) が必要です（PATH に無ければ、環境変数 `FFMPEG` に実行ファイルのパスを指定）。
- 先に本体側（1 つ上のフォルダ）でも `pnpm install` してください。
- 静止画は `capture/manual.capture.mjs`、GIF は `capture/demo.capture.mjs` に足します。
- 画像を足したら、`docs/manual.md` に `![説明](images/名前.png)` と書くと、ヘルプにも表示されます。
- 表は canvas なので、セルは座標で指定しています。列の幅や順番を変えたら座標も直してください。
- 日本語フォントは実行する PC のものが使われるので、OS が違うと見た目が少し変わります。
