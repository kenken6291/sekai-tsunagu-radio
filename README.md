# 🌏📻 せかいつなぐラジオ v1.12.1

Gemini 4 / Gemini 4 Live / Gemini 4 Live Translate を使って世界の人とリアルタイム翻訳で話し、その様子を **家族・友人限定のコミュニティラジオ** として配信・アーカイブできるWebアプリです。

- フロント：GitHub Pages（HTML/CSS/Vanilla JS、ビルド不要）
- バックエンド：Google Apps Script + Googleスプレッドシート（会員・公開権限・字幕ログ・仮パスワードメール）
- ストレージ：Google Drive（録音アーカイブ・Google Earth Studio 背景動画）
- AI：Gemini 4（Hydrogen / Neon / Carbon）、Gemini 4 Live、Gemini 4 Live Translate、Gemini TTS

---

## 1. システム全体アーキテクチャ

```
┌──────────────────────── ブラウザ（スマホ / PC） ────────────────────────┐
│  GitHub Pages: index.html / style.css / config.js / js/*.js              │
│                                                                          │
│  [マイク] → AudioWorklet → VAD（無音2秒待ち・プリロール・最大30秒）      │
│        │                         │                                       │
│        │(チャンク方式)            │(Liveモード)                          │
│        ▼                         ▼                                       │
│  WAV(16kHz)・台本・TTS本文    ① GASに一時トークンを要求                  │
│        │ → GAS action:gemini     ② PCM16k ──WebSocket(access_token)──▶   │
│        │                            Gemini 4 Live / Live Translate        │
│  ※ブラウザにAPIキーは一切置かない ※メタ発言除去 sanitizeSpeech() を通過 │
│  背景：Earth Studio動画(<video>) → Driveプレビュー → Canvas地球儀        │
│  録音：MediaRecorder（マイク＋TTSミックス）                              │
└───────────────┬──────────────────────────────────────────────────────────┘
                │ fetch POST (Content-Type: text/plain → CORSプリフライト無し)
                ▼
┌────────────── Google Apps Script（ウェブアプリ /exec） ──────────────────┐
│ 認証：SHA-256×500 + salt + PEPPER / CacheServiceセッション(6h)           │
│ Gemini中継：スクリプトプロパティ GEMINI_API_KEY_1〜3 で                  │
│   generateContent を第1→第2→第3優先に自動フォールバック（429/5xx/401/403） │
│   Live用エフェメラルトークン発行（1回限り・30分）／会員ごと回数制限       │
│       仮パスワード発行 → MailApp送信 → mustChange で全API拒否           │
│ 権限：番組は既定「非公開」/「限定公開」は許可メンバーのみ                │
│ 字幕：postLine / getLines（2.5秒ポーリングで擬似リアルタイム配信）       │
│ アーカイブ：base64 → Drive（ファイルは非公開、再生はGAS経由で権限確認）  │
└───────┬─────────────────────────────┬────────────────────────────────────┘
        ▼                             ▼
  Googleスプレッドシート            Google Drive
  Users / Rooms / RoomMembers      せかいつなぐラジオ_archives（録音・字幕txt）
  Lines / Archives / Assets        せかいつなぐラジオ_earth_assets（Earth Studio動画）
  AccessLog
```

### 翻訳の2方式
| 方式 | 使うモデル | 特徴 |
|---|---|---|
| チャンク方式（標準） | Gemini 4 Hydrogen/Neon/Carbon | 話し終わり（間2秒）で区切って翻訳。全言語の字幕を同時生成。GAS経由で3キーのフォールバック |
| Live Translate | `gemini-4-live-translate` | 声→相手言語の音声を約2秒以内で返す。自分の訳音声を再翻訳しないエコー対策入り |
| Live 通訳 / 共同パーソナリティ | `gemini-4-live` | 双方向の音声対話。間の許容は `silenceDurationMs` に反映 |

### モデル自動選択（自動モード）
- 通常の会話 → **4 Hydrogen**（思考 Low）
- 長文・慣用句・ニュアンス・要約・台本 → **4 Neon**（思考 Medium）
- コード・構成案・複雑な論理 → **4 Carbon**（思考 High）
- モデルが404の場合 → 予備モデル（`gemini-3.8-flash`）で再試行

---

## 2. ファイル構成

```
sekai-tsunagu-radio/
├── index.html      画面（認証・ホーム・スタジオ・各モーダル・ガイド）
├── style.css       デザイン
├── config.js       既定設定（GAS URL・モデルID・VAD・国/言語）※APIキーは書かない
├── js/
│   ├── api.js      設定ストア / GAS通信 / Gemini（フォールバック・モデル選択・TTS・メタ発言除去）
│   ├── audio.js    VAD付きマイク / WAV化 / TTS再生 / 録音 / Gemini Live(WebSocket)
│   ├── globe.js    背景（Earth Studio動画・Driveプレビュー・Canvas地球儀）
│   ├── minna.js    みんなのラジオ局の音声・番組表を流す（v1.3.0）
│   └── app.js      画面制御
└── gas/
    └── Code.gs     バックエンド一式
```

---

## 3. スプレッドシートのシート構成（setup() で自動作成）

| シート | カラム |
|---|---|
| **Users** | userId, email, nickname, passHash, salt, mustChange, country, lang, createdAt, updatedAt, failCount, lockedUntil, status, agreedAt |
| **Rooms** | roomId, ownerId, title, description, visibility(`private`/`limited`), langs(例 `ja,en`), country, createdAt, updatedAt, status, onAir |
| **RoomMembers** | roomId, userId, nickname, enabled(TRUE/FALSE), addedAt |
| **Lines** | lineId, roomId, userId, nickname, country, srcLang, srcText, translationsJson, kind(speech/narration/ai), createdAt(ms) |
| **Archives** | archiveId, roomId, ownerId, title, fileId, mimeType, sizeBytes, durationSec, transcriptFileId, summary, createdAt |
| **Assets** | key, label, driveFileId, videoUrl, note |
| **AccessLog** | ts, action, userId, detail |

スクリプトプロパティ
| キー | 内容 |
|---|---|
| `PEPPER` / `DRIVE_FOLDER_ID` / `ASSET_FOLDER_ID` | setup() で自動作成 |
| `GEMINI_API_KEY_1` | Gemini APIキー 第1優先（**手動で登録**） |
| `GEMINI_API_KEY_2` | 第2優先（任意） |
| `GEMINI_API_KEY_3` | 第3優先（任意） |

---

## 4. Google Drive / Google Earth Studio 連携手順

### 4-1. Earth Studio で背景動画を作る
1. https://earth.google.com/studio/ を開き「空のプロジェクト」→ 1280×720、30fps、15〜30秒程度。
2. 例：地球全体をゆっくり回転 → 日本 → アメリカへ移動するカメラキーフレームを作成。
3. 「レンダリング」→ JPEG連番で書き出し → 動画化（例：ffmpeg）
   ```
   ffmpeg -framerate 30 -i footage_%03d.jpeg -c:v libx264 -crf 28 -pix_fmt yuv420p -an -movflags +faststart JP-US.mp4
   ```
   ※ **10MB程度まで**に収めると読み込みが安定します（音声は不要なので `-an`）。
   ※ Earth Studio の利用規約に従い、映像内の Google 帰属表示は消さないでください。

### 4-2. 置き場所（どちらか）
**A. Google Drive（推奨・コード変更不要）**
1. setup() で作られた `せかいつなぐラジオ_earth_assets` フォルダに mp4 をアップロード。
2. ファイルを右クリック →「共有」→ 一般的なアクセスを **「リンクを知っている全員（閲覧者）」**。
   ※ 背景動画だけ公開します。録音アーカイブは公開しないでください。
3. 共有リンク `https://drive.google.com/file/d/【ここがファイルID】/view` のIDをコピー。

**B. GitHub Pages（最も安定）**
1. リポジトリに `assets/videos/JP-US.mp4` として置く。
2. URL は `https://kenken6291.github.io/sekai-tsunagu-radio/assets/videos/JP-US.mp4`。

### 4-3. Assets シートに登録
| key | label | driveFileId | videoUrl |
|---|---|---|---|
| default | 世界一周 | 1AbC...（DriveのID） | |
| JP-US | 東京→ニューヨーク | 1XyZ... | |
| US | アメリカ空撮 | | https://kenken6291.github.io/.../US.mp4 |

選ばれる順番：`自分の国-相手の国` → `相手の国` → `default`。
動画が読めない時は Drive プレビュー → それも無い時は Canvas の3D地球儀に自動で切り替わります。

---

## 5. 初期セットアップ & GitHub デプロイ手順

### 5-1. GAS（バックエンド）
1. Googleスプレッドシートを新規作成（名前例：せかいつなぐラジオDB）。
2. 拡張機能 → Apps Script → `Code.gs` の中身を全部置き換えて保存。
3. 関数 `setup` を選んで ▶実行 → 権限を承認（スプレッドシート・Drive・メール）。
4. 関数 `testMail` を実行 → 自分にメールが届けばOK。
5. **Gemini APIキーを登録**：左メニュー ⚙「プロジェクトの設定」→ 一番下「スクリプト プロパティ」→「スクリプト プロパティを追加」
   - `GEMINI_API_KEY_1` = 第1優先のキー
   - `GEMINI_API_KEY_2` = 第2優先のキー（任意）
   - `GEMINI_API_KEY_3` = 第3優先のキー（任意）
   → 「スクリプト プロパティを保存」。（`setGeminiKeys()` にキーを書いて実行する方法もあり。その場合は実行後に必ずキーを消して保存）
   ※ 外部へのURL取得権限（UrlFetchApp）の承認が求められたら許可してください。
6. 右上「デプロイ」→「新しいデプロイ」→ 種類：**ウェブアプリ**
   - 実行するユーザー：**自分**
   - アクセスできるユーザー：**全員**
7. 表示された `https://script.google.com/macros/s/…/exec` をコピー。

> 💡 スクリプトプロパティのキー変更だけなら再デプロイは不要です（即時反映）。
> ⚠ **Code.gs を修正したら**「デプロイ → デプロイを管理 → ✏編集 → バージョン：**新バージョン** → デプロイ」をしないと反映されません（URLは変わりません）。

### 5-2. GitHub Pages（フロント）
1. GitHub で新規リポジトリ `sekai-tsunagu-radio`（Public）を作成。
2. このフォルダの中身（`gas/` は入れても入れなくてもOK）をアップロード。
   ```
   git init && git add . && git commit -m "せかいつなぐラジオ v1.0.0"
   git branch -M main
   git remote add origin https://github.com/kenken6291/sekai-tsunagu-radio.git
   git push -u origin main
   ```
3. Settings → Pages → Source：`Deploy from a branch` / Branch：`main` `/(root)` → Save。
4. 数分後 `https://kenken6291.github.io/sekai-tsunagu-radio/` で公開。
5. `config.js` の `GAS_URL`（と必要なら `PUBLIC_URL`）に 5-1 のURLを書いてコミット
   — または画面右上 ⚙ 設定 に入力（端末ごとに保存）。

### 5-3. Gemini APIキーとモデルID
1. https://aistudio.google.com/apikey でキーを作成（別プロジェクトで最大3本作ると、429時の自動切替が有効に働きます）。
2. 5-1 の手順5でスクリプトプロパティに登録。アプリの ⚙ 設定 に「サーバーに◯本登録済み」と出ればOK。
3. AI Studio のモデル一覧でIDを確認し、違っていれば ⚙ 設定 → 詳細 で変更：
   - `gemini-4-hydrogen` / `gemini-4-neon` / `gemini-4-carbon`
   - `gemini-4-live` / `gemini-4-live-translate`（2026/12/2発表、プレビュー）
   - TTS：`gemini-3.1-flash-tts-preview`

> 🔒 キーはブラウザ・GitHubに一切出ません。Live API はGASが発行する**エフェメラルトークン**（1回限り・30分で失効）で接続します。
> ログイン会員なら誰でもあなたのキーでAIを使える構成なので、`GEMINI_RATE_PER_10MIN`（既定300回/10分/人）で使いすぎを防いでいます。AI Studio 側で予算アラートも設定しておくと安心です。

### 5-4. 動作確認チェックリスト
- [ ] 新規登録：同意4つにチェックするまでボタンが押せない
- [ ] 仮パスワードのメールが届く → ログイン → パスワード変更画面に強制遷移
- [ ] 「パスワードを忘れた場合」で再発行 → 再び変更画面
- [ ] 番組作成直後は「🔒 非公開」
- [ ] 家族アカウントを許可メンバーに追加 → 限定公開 → 家族側の「招待されている番組」に表示
- [ ] メンバーのトグルOFFで家族側からアクセス不可
- [ ] LINEで送る → リンクから開く → ログイン後にその番組が開く
- [ ] マイクON → 途中で1秒黙っても送信されず、2秒黙ると翻訳される
- [ ] スクリプトプロパティの `GEMINI_API_KEY_1` にわざと無効な文字列 → 第2キーに自動切替のトースト・🔑チップが「第2」に
- [ ] Gemini Live に接続できる（エフェメラルトークン経由）
- [ ] AIナレーションの字幕・音声に「承知しました」「以下が〜」が入らない
- [ ] 録音 → 停止 → Driveの archives フォルダに保存、アーカイブから再生

---

## 6. 仕様メモ
- **途切れに強いVAD**：120ms以上の発声で開始、無音が「間の許容」（既定2.0秒・0.8〜5秒で調整）続いたら確定。400msのプリロールで頭切れ防止、30秒で自動分割。手動モード／今すぐ送信／取り消しのハイブリッド。翻訳中も次の発話を受け付けます。
- **メタ発言対策**：①システムプロンプトで禁止 ②JSON出力で本文フィールドのみ採用 ③`sanitizeSpeech()` で「はい」「承知しました」「以下が翻訳です」「〜で読み上げてください」「Here is…:」・ト書き・話者ラベル・引用符を除去 ④TTSには指示文を付けず本文だけを渡す ⑤Live Translate は指示文自体が不要。
- **公開範囲**：作成時は必ず `private`。サーバー側 `canView_()` で毎回チェックするため、URLを知っていても許可メンバー以外は視聴できません。
- **APIキー管理**：スクリプトプロパティのみ。旧版で端末に保存したキーは起動時に自動消去。GAS経由になるため、翻訳1回あたり0.5〜1秒ほど遅延が増えます。
- **制限**：GASの字幕配信は2.5秒間隔のポーリング（擬似リアルタイム）。アーカイブは1件約45MB（Opus 48kbpsで約2時間）まで。

---

## 7. みんなのラジオ局の音声を流す（v1.2.0／番組表で流す v1.7.0）

[みんなのラジオ局（NEON WAVE RADIO / minna-radio）](https://kenken6291.github.io/minna-radio/) に登録した曲・ポッドキャストを、せかいつなぐラジオの番組で流せます。

### しくみ
```
せかいつなぐラジオ（ブラウザ）── js/minna.js ──▶ みんなのラジオ局の GAS（tracks_list / libraries_list / podlists_list / audio_get / program_get / scripts_list / script_tts）
        │                                         ※ みんなのラジオ局の GAS・スプレッドシートは変更なし
        ├─ Drive の音声 → <audio> → Web Audio → スピーカー ＋ 録音アーカイブ（MediaStreamDestination）
        ├─ 外部URL     → CORS対応なら上と同じ／非対応ならスピーカーのみ
        └─ YouTube     → 埋め込みプレーヤー（録音には入らない）
```
- **ログインは共通**：どちらも `kenken6291.github.io` 上のサイトなので、みんなのラジオ局のログイン情報（LocalStorage `nwr_session`）をそのまま使います。未ログインならダイアログ内でみんなのラジオ局のメール・パスワードでログイン。
- **公開範囲はみんなのラジオ局のまま**：一覧・音声取得はみんなのラジオ局の GAS が `canView_()` で毎回チェックするため、その人に公開された音声だけが流せます。
- **番組表で流す（v1.7.0）**：一覧の種類で「📋 番組表」を選ぶと、みんなのラジオ局のスタジオで作った番組表（曲・ポッドキャスト・掛け合い）の順番どおりに流せます。掛け合い（掛1-2 など）はみんなのラジオ局の GAS（`script_tts`）でその場で声にし、スピーカーと録音アーカイブに流します（次のトークは先読み）。あなたに公開されていない曲は飛ばします。掛け合いの間も「ポッドキャストの間はマイクで聞き取らない」設定が効きます。
- **選べる一覧**：曲（すべて）／ポッドキャスト（すべて）／番組ごと（みんなのラジオ局の並び順）／楽曲ライブラリ／ポッドキャスト再生リスト。検索・▶ここから流す・＋追加・順番／シャッフル。
- **流し方**：翻訳の読み上げ中は自動で音量を下げる（`MINNA_RADIO.DUCK_LEVEL`）、曲の間はマイクで聞き取らない（歌詞を翻訳しない）、終わったら次へ。
- **曲名のお知らせ**：曲が始まると番組の字幕に「🎵 いま流れている曲」を投稿（種類 `music`）。字幕には曲ID・タイトルだけを載せ、音声やURLは載せません。聴いている人は **🎧 一緒に聴く** で、自分のみんなのラジオ局アカウントで同じ曲を再生できます（その人にも公開されている曲のみ）。

### 設定（config.js）
| キー | 内容 |
|---|---|
| `MINNA_RADIO.GAS_URL` | みんなのラジオ局の GAS ウェブアプリURL（みんなのラジオ局の画面で接続先を切り替えている場合はそちらが優先） |
| `MINNA_RADIO.APP_URL` | みんなのラジオ局のURL（会員登録・同意手続きの案内に使用） |
| `MINNA_RADIO.DUCK_LEVEL` | 読み上げ中の曲の音量（0〜1、既定 0.25） |
| `MINNA_RADIO.VOLUME` | 曲の音量の初期値（0〜1、既定 0.7） |

### 更新手順
1. GitHub に `index.html` / `style.css` / `config.js` / `js/minna.js` / `js/app.js` / `js/audio.js` / `README.md` を上書きアップロード。
2. （推奨）せかいつなぐラジオの GAS の `Code.gs` を差し替え →「デプロイを管理 → 編集 → 新バージョン」。
   ※ 字幕の種類に `music` を追加しただけです。再デプロイ前でも曲名のお知らせ・一緒に聴くは動きます。
3. みんなのラジオ局側の変更は不要です。

### 注意
- 配信・録音してよい音源（自作曲・AI作曲・許可を得た曲など）だけを流してください。
- 音声はみんなのラジオ局の GAS 経由で読み込むため、1曲あたり数秒〜十数秒かかります（次の曲は先読みします）。
- 字幕と同じく、リアルタイムで聴いている人に音声そのものは届きません（聴く人は「🎧 一緒に聴く」か、録音アーカイブで聴きます）。

---

## 8. たくさんの人に音声を聴いてもらう（v1.3.0 音声配信・一般公開）

### しくみ
```
主催者のブラウザ（スタジオ）
  マイク＋AIナレーション＋翻訳の読み上げ＋みんなのラジオ局の曲（録音アーカイブと同じミックス）
    └─ 6秒ごとに区切った音声（webm/opus 32kbps・約25KB）→ GAS streamPush
                                   │  CacheService に3分だけ保存（スプレッドシート・Driveは使わない）
リスナーのブラウザ ◀── GAS listen（2.5秒ごと：新しい字幕＋続きの音声をまとめて受信）
    └─ 区切りをすき間なくつないで再生（約15秒遅れ）
```
- **主催者**：🔴 ON AIR開始で 📡 音声配信も自動で始まります（「ON AIR開始で音声配信も始める」のチェックで切替）。📡 ボタンで配信だけ止める／再開もできます。受信中の人数「👂 ◯人」を表示。
- **限定公開の番組**：許可メンバーがログインして番組を開き、**🎧 ラジオの音声を聴く**。
- **一般公開（新設）**：👥 公開設定で **🌐 一般公開** を選ぶと、`?listen=番組ID` のリンクで**ログインなし**に音声と字幕を聴けます。📤 共有 のLINEメッセージもこのリンクになります。話せる（発言できる）のは主催者と許可メンバーだけです。
- 字幕も listen でまとめて受け取り、字幕は直近40件をキャッシュするため、聴く人が増えてもスプレッドシートを毎回読みません。
- 音声を聴いている間は「届いた翻訳を読み上げる」を自動でOFF（主催者側の読み上げが配信に入っているため二重にならない）。画面を消しても受信を続けます。

### 設定
| 場所 | キー | 内容 |
|---|---|---|
| config.js | `STREAM_SEG_MS` | 1区切りの長さ（既定6000ms）。短いほど遅れが少なく、長いほどサーバーの負担が軽い |
| GAS | `STREAM_TTL_SEC` / `STREAM_LIVE_MS` | 区切りの保存秒数（180）／配信中とみなす時間（25秒） |

### 更新手順
1. GitHub に `index.html` / `style.css` / `config.js` / `js/app.js` / `js/audio.js` / `README.md` を上書き。
2. **GAS の `Code.gs` を差し替え →「デプロイを管理 → 編集 → 新バージョン」（必須）**。URLは変わりません。

### 目安と注意
- GAS（無料のGoogleアカウント）の同時実行は約30件までのため、**同時に聴けるのは数十人程度**が目安です。それ以上の規模は YouTube Live などの配信サービスを併用してください。
- 主催者のスマホはスタジオ画面を開いたまま（画面を消さない・充電しながら）にしてください。
- 一般公開はリンクを知っている人ならだれでも聴けます。個人情報や、配信してよいか分からない曲は流さないでください。
- 一部の古いiPhoneでは webm 音声を直接つなげないため、区切りごとの再生（わずかな切れ目あり）に自動で切り替えます。

---

## 9. YouTube Live と併用（v1.4.0）

GAS の音声配信は同時に数十人程度が目安です。それ以上の人数には YouTube Live を併用します。

### できること
- **番組に YouTube Live のURLを登録**（👥 公開設定 →「YouTube Live のURL」→ 保存）
  - 対応URL：`youtube.com/live/ID`・`youtu.be/ID`・`watch?v=ID`・`youtube.com/channel/UC…`（チャンネルなら配信中のライブを自動表示＝毎回の貼り替え不要）。`@ハンドル` のURLは不可。
  - 聴く画面（一般公開ページ・許可メンバーの番組画面）に「📺 YouTube Live でも配信中」→ **▶ ここで見る**（埋め込み）／**YouTubeアプリで開く**。埋め込みを開くと、こちらの音声は自動で止まり二重になりません。
  - 📤 共有のLINEメッセージにも YouTube Live のURLが入ります。
- **OBS用画面** `?listen=番組ID&obs=1`（一般公開の番組）
  - 地球の背景＋大きな字幕（最新3件）＋配信の音声を自動再生。OBS の「ブラウザ」ソースに貼るだけで YouTube へ中継できます。
  - `&bg=none` で背景を透明にし、字幕だけを自分の映像に重ねられます。
  - 👥 公開設定の **🖥 OBS用の画面URLをコピー** でURLを取得。

### 手順の要約（詳しくは画面の 📖 ガイド ⑥）
- **方法A（スマホで放送）**：一般公開 → OBS用画面URLをPCのOBS「ブラウザ」ソースへ（「OBSで音声を制御する」ON）→ OBSで配信開始 → ライブURLを番組に登録 → スマホで ON AIR。
- **方法B（PCで放送・遅れが少ない）**：PCのスタジオ画面を OBS の「ウィンドウキャプチャ」＋デスクトップ音声で YouTube へ。限定公開の番組でも使えます。

### 更新手順
1. GitHub に `index.html` / `style.css` / `config.js` / `js/app.js` / `js/audio.js` / `README.md` を上書き。
2. GAS の `Code.gs` を差し替え →「新バージョン」で再デプロイ（Rooms シートの youtubeUrl 列は保存時に自動で追加されます）。

---

## 10. SNSで共有（v1.5.0）

📤 共有ダイアログから、LINE・Facebook・X・Threads・Instagram・Bluesky・LinkedIn・メール・SMS・その他のアプリ（スマホの共有メニュー）・リンクのコピーで共有できます。一般公開の「聴く」ページにも **📤 この番組をシェア** ボタンを付けました（聴いた人がそのまま広められます）。

| SNS | 動き |
|---|---|
| X / Threads / Bluesky | 文字数に収まる短い文（番組名・ハッシュタグ・リンク）を入れた投稿画面を開く |
| Facebook / LinkedIn | リンクを入れた投稿画面を開く（本文は自動で入れられないため、先にコピーしておき貼り付け） |
| Instagram | スマホ：共有メニュー（ストーリーズ・DM）／PC：本文をコピーして Instagram を開く |
| LINE / メール / SMS | 招待メッセージ全文で送信画面を開く |

- 共有されるリンクは、一般公開なら `?listen=番組ID`（ログイン不要）、限定公開なら `?room=番組ID`（ログイン必要）。
- ハッシュタグは config.js の `SHARE_HASHTAGS` で変更できます。
- 更新は `index.html` / `style.css` / `config.js` / `js/app.js` の上書きだけ（GASの更新は不要）。

---

## 11. OBS の操作方法（v1.5.3：画面のガイド⑥に追加）

📖 ガイド →「⑥ YouTube Live と併用」に、次の5つのタブで OBS Studio の操作をまとめました。
1. **準備**：YouTube ライブの有効化、OBS のインストール、設定 → 配信（YouTube - RTMPS／アカウント接続）、映像 1280x720・30fps、出力 2500〜4000Kbps
2. **OBSの画面**：プレビュー・シーン・ソース・音声ミキサー（デスクトップ音声／マイク）・コントロールの見方
3. **方法B（PCで放送）**：ソース＋ → ウィンドウキャプチャ → Chrome のスタジオ、ヘッドホン必須、録画で試し撮り → 配信開始 → URLを公開設定へ
4. **方法A（スマホで放送）**：一般公開 → OBS用画面URL → ソース＋ → ブラウザ（1280×720・OBSで音声を制御）→ デスクトップ音声とマイクはミュート
5. **困ったとき**：真っ黒、最小化、二重音声、音量、カクカク、著作権

---

## 12. OBS用の背景映像 BGV（v1.6.0：bgv.html）

`https://kenken6291.github.io/sekai-tsunagu-radio/bgv.html` — Canvas で描き続ける動く背景（動画ファイル不要・継ぎ目なし）。

| キー/URL | 内容 |
|---|---|
| 1〜6 / `scene=` | 💿 record（回るレコード）／🔥 fire（焚き火）／🌅 lake（夕焼けの湖・空の色が約5分周期で変化）／🌧 rain（雨の夜の窓）／🌙 ocean（月夜の海・流れ星）／🌌 aurora（オーロラ） |
| C / `cycle=秒` | シーンを順番に自動切替（フェード） |
| T / `title=` `clock=1` | 左上に ON AIR・番組名・時計 |
| F | 全画面 |
| H / `ui=0` | メニューを隠す（マウスを止めると自動で消える・カーソルも消える） |

OBS では「ウィンドウキャプチャ」で Chrome の BGV ウィンドウを選ぶか、「ブラウザ」ソースに URL を貼ります（1920×1080）。BGV を一番下にして、上に OBS用画面（`?listen=番組ID&obs=1&bg=none`）を重ねると、背景＋字幕の配信画面になります。最後に開いたシーンは次回も記憶します。
