/**
 * せかいつなぐラジオ - 設定ファイル
 * ここの値は「既定値」です。画面右上の ⚙ 設定 から変更すると LocalStorage に保存され、そちらが優先されます。
 * ※ Gemini APIキーはこのファイルにもブラウザにも置きません。GASのスクリプトプロパティ（GEMINI_API_KEY_1〜3）にだけ保存します。
 */
window.APP_CONFIG = {
  APP_NAME: 'せかいつなぐラジオ',
  VERSION: 'v1.12.2',

  // GAS ウェブアプリURL（https://script.google.com/macros/s/xxxx/exec）
  GAS_URL: 'https://script.google.com/macros/s/AKfycbyvP5aMvll0-0wVq6qzE1ydyxN8DMqaBEIQcLd9cUR8H00_Gauo9zDVDZL88HAXWMg3/exec',

  // SNS共有に付けるハッシュタグ（# は不要。空にすると付けません）
  SHARE_HASHTAGS: ['せかいつなぐラジオ'],

  // 公開URL（LINE共有リンクの組み立てに使用。空なら現在のURLを自動使用）
  PUBLIC_URL: 'https://kenken6291.github.io/sekai-tsunagu-radio/',

  // Gemini モデルID（Google AI Studio のモデル一覧で確認し、変わったらここか設定画面で変更）
  MODELS: {
    hydrogen: 'gemini-4-hydrogen',     // 4 Hydrogen：日常会話・軽量高速
    neon: 'gemini-4-neon',             // 4 Neon：詳細分析・ニュアンス翻訳
    carbon: 'gemini-4-carbon',         // 4 Carbon：複雑な論理・構成案
    fallback: 'gemini-3.8-flash',      // 上記が使えない(404)時の予備
    live: 'gemini-4-live',                    // Gemini 4 Live：双方向音声対話（AI共同パーソナリティ）
    liveTranslate: 'gemini-4-live-translate', // Gemini 4 Live Translate：70言語以上のリアルタイム音声翻訳
    tts: 'gemini-3.1-flash-tts-preview'       // Gemini TTS（ナレーション・翻訳読み上げ）
  },

  // 既定のモデルモード: auto / hydrogen / neon / carbon
  MODEL_MODE: 'auto',
  // 思考レベル: auto / low / medium / high
  THINKING_LEVEL: 'auto',

  // TTS の声（Kore, Puck, Charon, Aoede, Fenrir, Leda, Orus, Zephyr など）
  TTS_VOICE: 'Kore',
  NARRATOR_VOICE: 'Puck',

  // 音声入力（VAD）既定値
  VAD: {
    silenceMs: 2000,       // この長さ無音が続いたら発話終了とみなす（ポーズ許容）
    minSpeechMs: 500,      // これより短い音は雑音として捨てる
    maxSegmentSec: 30,     // 1区切りの最大長（超えたら自動で送信）
    preRollMs: 400,        // 話し始めの頭切れ防止バッファ
    threshold: 0.018       // 音量しきい値（RMS）
  },

  // みんなのラジオ局（NEON WAVE RADIO / minna-radio）連携
  // ・同じ kenken6291.github.io 上のサイトなので、みんなのラジオ局でログイン済みならそのまま使えます
  // ・公開範囲（非公開／指定した会員／会員全員）はみんなのラジオ局の設定がそのまま適用されます
  MINNA_RADIO: {
    NAME: 'みんなのラジオ局',
    GAS_URL: 'https://script.google.com/macros/s/AKfycbw_aR-6dDuVc0mjwSHuHzynUnNM27i1CqOy2ayHE_VEpCIb1sYNQGndBLf9yQM4zu65/exec',
    APP_URL: 'https://kenken6291.github.io/minna-radio/',
    SESSION_KEY: 'nwr_session',   // みんなのラジオ局と共通のログイン情報
    GAS_URL_KEY: 'nwr_gas_url',   // みんなのラジオ局で接続先を切り替えている場合はそちらを優先
    DUCK_LEVEL: 0.25,             // 翻訳読み上げ中のBGM音量（0〜1）
    VOLUME: 0.7                   // 曲の音量の初期値（0〜1）
  },

  // 字幕の受信間隔（ミリ秒）。音声を聴いている間もこの間隔で受信します
  POLL_MS: 2500,

  // 音声配信：1区切りの長さ（ミリ秒）。短いほど遅れが少なく、長いほどサーバーの負担が軽い（4000〜10000）
  STREAM_SEG_MS: 6000,

  // 言語一覧
  LANGS: {
    ja: '日本語', en: 'English', zh: '中文', ko: '한국어', es: 'Español', fr: 'Français',
    de: 'Deutsch', pt: 'Português', it: 'Italiano', ru: 'Русский', ar: 'العربية',
    hi: 'हिन्दी', id: 'Bahasa Indonesia', th: 'ไทย', vi: 'Tiếng Việt', tl: 'Filipino'
  },

  // 国一覧（地球儀の座標・既定言語）
  COUNTRIES: {
    JP: { name: '日本', flag: '🇯🇵', lat: 35.68, lng: 139.69, lang: 'ja' },
    US: { name: 'アメリカ', flag: '🇺🇸', lat: 40.71, lng: -74.0, lang: 'en' },
    GB: { name: 'イギリス', flag: '🇬🇧', lat: 51.51, lng: -0.13, lang: 'en' },
    CA: { name: 'カナダ', flag: '🇨🇦', lat: 43.65, lng: -79.38, lang: 'en' },
    AU: { name: 'オーストラリア', flag: '🇦🇺', lat: -33.87, lng: 151.21, lang: 'en' },
    CN: { name: '中国', flag: '🇨🇳', lat: 39.9, lng: 116.4, lang: 'zh' },
    TW: { name: '台湾', flag: '🇹🇼', lat: 25.03, lng: 121.56, lang: 'zh' },
    KR: { name: '韓国', flag: '🇰🇷', lat: 37.57, lng: 126.98, lang: 'ko' },
    FR: { name: 'フランス', flag: '🇫🇷', lat: 48.86, lng: 2.35, lang: 'fr' },
    DE: { name: 'ドイツ', flag: '🇩🇪', lat: 52.52, lng: 13.4, lang: 'de' },
    ES: { name: 'スペイン', flag: '🇪🇸', lat: 40.42, lng: -3.7, lang: 'es' },
    IT: { name: 'イタリア', flag: '🇮🇹', lat: 41.9, lng: 12.5, lang: 'it' },
    MX: { name: 'メキシコ', flag: '🇲🇽', lat: 19.43, lng: -99.13, lang: 'es' },
    BR: { name: 'ブラジル', flag: '🇧🇷', lat: -23.55, lng: -46.63, lang: 'pt' },
    RU: { name: 'ロシア', flag: '🇷🇺', lat: 55.76, lng: 37.62, lang: 'ru' },
    IN: { name: 'インド', flag: '🇮🇳', lat: 28.61, lng: 77.21, lang: 'hi' },
    ID: { name: 'インドネシア', flag: '🇮🇩', lat: -6.2, lng: 106.85, lang: 'id' },
    TH: { name: 'タイ', flag: '🇹🇭', lat: 13.76, lng: 100.5, lang: 'th' },
    VN: { name: 'ベトナム', flag: '🇻🇳', lat: 21.03, lng: 105.85, lang: 'vi' },
    PH: { name: 'フィリピン', flag: '🇵🇭', lat: 14.6, lng: 120.98, lang: 'tl' },
    EG: { name: 'エジプト', flag: '🇪🇬', lat: 30.04, lng: 31.24, lang: 'ar' },
    AE: { name: 'UAE', flag: '🇦🇪', lat: 25.2, lng: 55.27, lang: 'ar' },
    ZA: { name: '南アフリカ', flag: '🇿🇦', lat: -33.92, lng: 18.42, lang: 'en' },
    NZ: { name: 'ニュージーランド', flag: '🇳🇿', lat: -36.85, lng: 174.76, lang: 'en' }
  }
};
