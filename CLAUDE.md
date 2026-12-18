# Spolynks イベント予約

ピックルボールのイベントの申込み受付。主催者と参加者の間に立つ。決済は準備中（画面は「準備中」と表示）。あとで Stripe Connect をつなぐ。コート予約は施設側。

## ルール
- Cloudflare（Workers、D1、Email Service、Turnstile）だけで動かす。新しい外部サービスを足す前に魚島の承認を取る。
- 既存の施設予約版（Wozzy-coder/spolynks）とは別のアプリ。あちらのコード・本番には触らない。
- 報告・説明は日本語。
- 本番 D1 への書き込みや削除など元に戻せない操作は、魚島の承認があるものだけ。強制プッシュはしない。
- 移行ファイルは適用済みのものを変えず、続きの番号で足す。
- メールアドレスや ADMIN_PASSWORD を会話・ログ・Git に出さない。

## コマンド
- テスト：`npm test`
- 手元：`npm run db:migrate:local && npm run dev`
