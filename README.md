# Spolynk Spot（イベント予約）

ピックルボールのイベントの**申込み受付**サービスです。主催者がイベントを作り、参加者がスマホから申し込みます。Spolynk Spot 主催の有料イベントは Stripe Checkout でカード払い（下の「カード払い」）。参加者が作るイベントの決済は、あとで Stripe Connect をつなぐ予定です。コートの予約は施設側に任せます。

Cloudflare Workers と D1 だけで動きます（画面はサーバーで組み立てる HTML。ビルド不要）。

## できること

**参加者**
- イベント一覧・詳細を見る（`/`、`/e/<id>`）
- 名前・メール・電話（任意）・経験・連絡事項で申し込む。定員を超えたら自動でキャンセル待ち
- 申込み後のページ（`/r/<token>`）で内容の確認。取り消しは確認メールの「キャンセルする」から（確認ページで「取り消す」を押したときだけ取り消す。開始時刻を過ぎたら不可）。申込み後のページには取り消しボタンを出さない。取り消すとキャンセル待ちが申込み順に繰り上がる

**参加者が作るイベント**（`/new`）
- **いまは準備中**（`/new` を開くと「イベントを作る機能は準備中です」と出る）。登記が済み、Stripe Connect をつないだら、変数 `HOST_EVENTS_ENABLED` を `"true"` にして（`wrangler.jsonc`）デプロイすれば使えるようになる。すでに作られたイベントの管理用リンク（`/m/<token>`）はそのまま使える
- だれでもイベントを作れる（すぐ公開）。作った人の名前とメールアドレスを入れてもらい、管理用のリンク（`/m/<token>`）をメールで送る。そこから編集・参加者一覧・CSV・取り消し・削除ができる
- 参加費は無料だけ。変えようとすると「参加費を受け取るには、Stripe アカウントが必要です」の案内と「Stripe アカウントを作成」「既存のアカウントと接続」のボタンを出す（今は押すと「準備中」）。あとで Stripe Connect をつなぐ
- 主催者画面で作るイベント（Spolynk Spot 主催）は Stripe Connect を通さず、参加費は Wozzy の Stripe アカウントに入る前提。参加費はこれまでどおり自由に入れられる

**主催者**（`/admin`、パスワードでログイン）
- イベントの作成・編集（日時、会場、対象レベル、定員、参加費、締切、内容、状態：下書き／受付中／受付終了／中止、満員時のキャンセル待ちの有無）
- 参加者一覧、主催者側での取り消し、CSV 出力（Excel で開ける）
- 定員を増やすとキャンセル待ちを自動で繰り上げ
- 公開範囲：**公開**（Spolynk Spot の一覧に載る）／**限定公開**（URL を知っている人だけが開ける。検索にも載せない）

**承認制**（作成画面の「定員」の下のスイッチ。主催者画面・参加者が作るイベントの両方で選べる）
- 申込みは「承認待ち」になり、席は取っておく。主催者（参加者が作ったイベントは作った人）に「承認待ちの申込みがあります」のメールを送る（Spolynk Spot 主催は `CONTACT_EMAIL` 宛て）
- 参加者一覧の「承認」で参加確定、「見送る」で取り消し（席はキャンセル待ちに回る）。どちらも本人にメール
- 有料のときは、申込みのときにカードを**仮押さえ**するだけ（Stripe の manual capture）。承認したときに引き落とし、見送り・本人の取り消しでは仮押さえを外す（請求も手数料もなし）
- 仮押さえには期限がある（Stripe が教える期限。日本の円のカードは最長30日、ほかは7日ほど）。その3時間前か開始時刻の早いほうまでに承認しなければ、自動で見送る（5分ごとの Cron と、ページを開いたとき）
- キャンセル待ちの人も前もって承認・見送りできる。承認済みの人は、繰り上がったら普通に支払って参加確定

**守っていること**
- 同時に申し込まれても定員を超えない（数えて決めるのを1つの SQL で行う）
- 同じイベントに同じメールで二重に申し込めない
- 入力はすべてエスケープ、別サイトからのフォーム送信は拒否、ボット対策（隠し項目、任意で Turnstile）
- CSV は Excel の数式として解釈されないようにする

**確認メール**：`MAIL_ENABLED=true` と `MAIL_FROM` を設定すると、Cloudflare Email Service で申込み・繰り上げ・取り消し・中止のメールを送る。本番は `wrangler.jsonc` で `Spolynk Spot <noreply@spolynks.com>` から送る設定。返信先を付けるときは `MAIL_REPLY_TO` をダッシュボードで設定。

## 手元で動かす

```bash
npm install
cp .dev.vars.example .dev.vars        # ADMIN_PASSWORD を決める
npm run db:migrate:local
npm run dev                            # http://localhost:8787 、主催者は /admin
npm test                               # miniflare と D1 でのテスト
```

## 公開

本番は `https://spot.spolynks.com`（D1 はアジア（APAC）に置いた）。前のアドレス `events.spolynks.com` は、ページを開くと spot の同じページへ転送する（変数 `REDIRECT_HOSTS`。送ったメールのリンクや、Stripe の Webhook の切り替え前もそのまま動く）。

**公開中**（2026-12-19 から）。非公開に戻すときは `wrangler.jsonc` の変数 `SITE_HIDDEN` を `"true"` にして `npm run deploy`。`"true"` のあいだは、参加者向けのページ（一覧・イベント・申込み）は「準備中」と出し、検索にも載せない。申込み後のページ（`/r/<token>`）とキャンセル（`/r/<token>/cancel`）だけは、メールのリンクから本人が開けるよう見せる。主催者は `/admin` でログインすれば、参加者向けのページもふだんどおり見られる。

2回目からはコードを直して `npm run deploy` だけでよい。移行ファイルを足したときは先に `npm run db:migrate:remote`。

### 初回の手順（記録）

1. `npx wrangler d1 create spolynks-events --location apac` を実行し、出た `database_id` を `wrangler.jsonc` に入れる
2. `npm run db:migrate:remote`
3. `ADMIN_PASSWORD` を秘密として設定（ダッシュボードの「設定 → 変数とシークレット」か `npx wrangler secret put ADMIN_PASSWORD`）
4. `npm run deploy`（または Cloudflare の Workers Builds でこのリポジトリの `main` をつなぐ）
5. 独自ドメイン `spot.spolynks.com`（と転送用の `events.spolynks.com`）と変数 `PUBLIC_ORIGIN` は `wrangler.jsonc`（`routes` と `vars`）に書いてあり、`npm run deploy` で設定される
6. メールを送るなら、Email Service で送信元ドメインを設定し、`MAIL_ENABLED=true`、`MAIL_FROM="Spolynk Spot <noreply@spolynks.com>"` を設定

## カード払い（Stripe）

秘密 `STRIPE_SECRET_KEY` を入れると、**主催者画面で作った有料イベント**の申込みでカード払いを受ける（参加者が作るイベントは無料のまま）。入れていなければ、これまでどおり「お支払い方法は準備中」と出して申込みだけ受ける。

- 申し込むと席を35分取っておき、Stripe の支払い画面（Checkout）へ。払ったら参加確定。払わずに期限を過ぎたら取り消して、キャンセル待ちに回す（5分ごとの Cron と、ページを開いたとき）
- 支払い画面を閉じても、確認メールや申込み内容のページの「お支払いへ進む」から続けられる。クーポン（Stripe のプロモーションコード）が使える
- キャンセル待ちは支払いなしで並び、繰り上がったら12時間以内に支払う
- 支払いの記録は Webhook（`/stripe/webhook`）と、支払い後に戻ってきたページの両方で行う（どちらが先でもよい）
- キャンセル規定（`src/stripe.js`）：開催日の3日前 23:59 まで全額返金、前日 23:59 まで50%返金、当日と連絡なしの欠席は返金なし。参加者の都合の返金は、お支払い額から Stripe の決済手数料（実額。取れなければ 3.6%）を引いた額に割合をかける。主催者の都合（主催者が取り消し・イベントの中止）は手数料を引かずに全額返金。返金は Stripe で自動

設定：
1. Stripe の「シークレットキー」（試すときはテスト用の `sk_test_…`）を、Cloudflare の Worker（spolynks-events）→ 設定 → 変数とシークレットに `STRIPE_SECRET_KEY`（種類：シークレット）として入れる
2. Stripe の Webhook に `https://spot.spolynks.com/stripe/webhook` を足し、イベント `checkout.session.completed` と `checkout.session.async_payment_succeeded` を選ぶ（承認制の仮押さえも `checkout.session.completed` で届く）。表示される署名シークレット（`whsec_…`）を `STRIPE_WEBHOOK_SECRET` として入れる
3. 本番の鍵に切り替えるときは、本番モードで Webhook を作り直し、2つの秘密を本番の値に差し替える

**支払い方法**（主催者画面の作成画面。「参加費」の上のプルダウン）
- オンライン決済のみ：これまでどおり Stripe でカード払い。参加費0円なら無料のイベント
- オンライン決済と現地払い：参加者が申込みのときに「オンライン決済で払う」か「当日、会場で払う」かを選べる。現地払いは、オンライン決済と同じ金額から500円高いまでにできる（例：オンライン 3,000円／現地 3,000〜3,500円。範囲の外は保存しない。上限は `src/stripe.js` の `ONSITE_MAX_EXTRA`）。イベントのページにも両方の金額を出す
- 現地払いのみ：オンライン決済なし。イベントのページ・一覧には現地払いの金額を出し、申し込んだらそのまま参加確定（承認制なら承認で確定）。DB では `onsite_enabled = 1`・`fee_yen = 0`・`onsite_fee_yen` に金額
- 現地払いを選んだ人は Stripe を通さない。当日払う額を申込みに記録し、参加者一覧・CSV に「現地払い」と出す。取り消してもお金の動きはない
- 参加者が作るイベントでは使わない

**特定商取引法に基づく表記**（`/tokushoho`、全ページの下からリンク）：問い合わせ先のメールアドレスは変数 `CONTACT_EMAIL` をダッシュボードで設定する（入れるまでは「準備中」）。販売事業者は「Wozzy」とだけ書く（「株式会社」は付けない）。

## Google の施設候補（任意）

作成画面の「場所を入力」で施設の候補を出すには、Google Maps Platform のキーを使う。

1. Google Cloud でプロジェクトを作り、請求先（クレジットカード）を登録する
2. 「Maps JavaScript API」と「Places API (New)」を有効にする
3. 「認証情報」で API キーを作り、制限をかける
   - アプリケーションの制限：ウェブサイト → `https://spot.spolynks.com/*`（手元で試すなら `http://localhost:8787/*` も）
   - API の制限：Maps JavaScript API と Places API (New) だけ
4. Cloudflare の Worker（spolynks-events）の変数に `GOOGLE_MAPS_API_KEY` として入れる（またはダッシュボードで設定）

キーがなければ候補は出ず、入力した文字でそのまま地図を出す。

## 構成

| 場所 | 内容 |
|---|---|
| `src/worker.js` | 入口とルーティング、入力の検証、主催者ログイン |
| `src/db.js` | D1 の読み書き（申込み、取り消し、繰り上げ） |
| `src/views.js` | 画面 |
| `src/mail.js` | 確認メール |
| `src/stripe.js` | カード払い（Stripe Checkout）、返金、キャンセル規定 |
| `migrations/` | D1 の移行ファイル（適用済みのファイルは変えない。続きの番号で足す） |
| `src/static.js` | ロゴ・アイコンを Worker から配る |
| `public/` | ロゴ・アイコンの元ファイル（`src/static.js` が読み込む。足すときは `src/static.js` にも書く）。`logo-on-navy.png` はメール用（メールでは SVG が表示されないため） |
| `tests/` | テスト（`node:test` と miniflare） |
