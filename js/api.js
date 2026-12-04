/**
 * api.js — 設定ストア / GAS通信 / Gemini（GAS経由：APIキーはスクリプトプロパティに保存、3段階フォールバックはGAS側）
 */
(function () {
  const C = window.APP_CONFIG;
  const LS_KEY = 'stradio_settings_v1';

  /* =========================================================
   * 設定（config.js の既定値 + LocalStorage 上書き）
   * ========================================================= */
  const Settings = {
    _cache: null,
    defaults() {
      return {
        gasUrl: C.GAS_URL || '',
        modelMode: C.MODEL_MODE || 'auto',
        thinkingLevel: C.THINKING_LEVEL || 'auto',
        models: Object.assign({}, C.MODELS),
        ttsVoice: C.TTS_VOICE || 'Kore',
        narratorVoice: C.NARRATOR_VOICE || 'Puck',
        vad: Object.assign({}, C.VAD),
        ttsIncoming: true,
        myLang: 'ja'
      };
    },
    get() {
      if (this._cache) return this._cache;
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) {}
      const d = this.defaults();
      const s = Object.assign({}, d, saved);
      s.models = Object.assign({}, d.models, saved.models || {});
      s.vad = Object.assign({}, d.vad, saved.vad || {});
      delete s.apiKeys; // 旧版で端末に保存していたキーは使わない
      this._cache = s;
      return s;
    },
    save(patch) {
      const s = Object.assign({}, this.get(), patch);
      try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) {}
      this._cache = s;
      return s;
    },
    // サーバー（スクリプトプロパティ）に登録されているキー本数。ログイン/me/ping 応答で更新
    serverKeys: 0,
    hasKey() { return this.serverKeys > 0; }
  };
  // 旧版でLocalStorageに残っているAPIキーを消去
  try {
    const old = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    if (old.apiKeys) { delete old.apiKeys; localStorage.setItem(LS_KEY, JSON.stringify(old)); }
  } catch (e) {}

  /* =========================================================
   * GAS クライアント
   * ========================================================= */
  const Gas = {
    token: localStorage.getItem('stradio_token') || '',
    setToken(t) {
      this.token = t || '';
      if (t) localStorage.setItem('stradio_token', t); else localStorage.removeItem('stradio_token');
    },
    async call(action, payload = {}) {
      const url = Settings.get().gasUrl;
      if (!url) throw new Error('GASのURLが未設定です。右上の ⚙ 設定 から入力してください');
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // CORSプリフライト回避
          body: JSON.stringify(Object.assign({ action, token: this.token }, payload))
        });
      } catch (e) {
        throw new Error('サーバーに接続できません（GAS URL・ネット接続を確認してください）');
      }
      let data;
      try { data = await res.json(); } catch (e) { throw new Error('サーバー応答が不正です（GASのデプロイ設定を確認してください）'); }
      if (typeof data.geminiKeys === 'number') Settings.serverKeys = data.geminiKeys;
      if (!data.ok) {
        const err = new Error(data.error || 'エラーが発生しました');
        err.code = data.code;
        if (data.status !== undefined) err.status = data.status;
        if (data.fallbacks) err.fallbacks = data.fallbacks;
        throw err;
      }
      return data;
    }
  };

  /* =========================================================
   * メタ発言・プロンプト指示文の除去（出力パース）
   * ========================================================= */
  const META_PATTERNS = [
    /^\s*(はい|承知(いた)?しました|かしこまりました|了解(です|しました)?|わかりました|もちろん(です)?)[。、！!,\s]*/,
    /^\s*(以下|下記)(が|は|に)?(の)?(翻訳|訳文|原稿|台本|ナレーション|結果|内容|テキスト|文章)[^。\n:：]{0,15}[。:：]\s*/,
    /^\s*(翻訳|訳|ナレーション|台本|原稿|本文|テキスト|読み上げ文?)\s*[:：]\s*/,
    /^[^\n。]{0,30}(で|の(声|口調|トーン)で)(読み上げ|話し|言っ)て(ください|下さい|ね)[。!！]?\s*/,
    /^\s*(sure|okay|ok|certainly|of course|absolutely|got it|alright)[,.!\s]+/i,
    /^\s*here('s| is| are)[^:\n]{0,60}[:：]\s*/i,
    /^\s*(translation|translated text|narration|script|output)\s*[:：]\s*/i,
    /^\s*(read|say|speak)( this| the following)?( aloud| out loud)?[^:\n]{0,40}[:：]\s*/i
  ];
  function sanitizeSpeech(text) {
    if (!text) return '';
    let s = String(text).trim();
    s = s.replace(/^```[a-z]*\n?|```$/gim, '').trim();
    s = s.replace(/^\s*[\[(（【](ナレーション|ナレーター|BGM|SE|効果音|間|拍手|音楽|narrator|music|pause)[^\])）】]*[\])）】]\s*/gim, '');
    s = s.replace(/^\s*(DJ|MC|ナレーター|Narrator|AI|ホスト|Host)\s*[:：]\s*/gim, '');
    let prev;
    do {
      prev = s;
      META_PATTERNS.forEach(re => { s = s.replace(re, ''); });
      s = s.trim();
    } while (s !== prev);
    // 全体を囲む引用符を除去
    s = s.replace(/^["“「『](.*)["”」』]$/s, '$1').trim();
    // 末尾の余計な締め言葉
    s = s.replace(/\s*(以上(です)?|以上が[^。]*です)[。.]?\s*$/, '').trim();
    s = s.replace(/[*#_`>]/g, '').replace(/\n{3,}/g, '\n\n');
    return s;
  }

  /* =========================================================
   * Gemini クライアント
   * ========================================================= */
  function keys() { return Settings.hasKey() ? new Array(Settings.serverKeys).fill('server') : []; }

  /** 自動モード：タスクと内容から最適モデルを選択 */
  function selectModel(task, hint) {
    const s = Settings.get();
    const m = s.models;
    if (s.modelMode && s.modelMode !== 'auto') return { id: m[s.modelMode], label: s.modelMode };
    const t = String(hint || '');
    if (/```|function|class |SELECT |<\/?[a-z]+>|構成案|コード|アルゴリズム|設計/.test(t) || task === 'plan') return { id: m.carbon, label: 'carbon' };
    if (task === 'summary' || task === 'script' || t.length > 400 || /ことわざ|皮肉|比喩|ニュアンス|方言|idiom|nuance/i.test(t)) return { id: m.neon, label: 'neon' };
    return { id: m.hydrogen, label: 'hydrogen' };
  }

  function thinkingFor(task) {
    const lv = Settings.get().thinkingLevel;
    if (lv && lv !== 'auto') return lv;
    if (task === 'translate') return 'low';
    if (task === 'summary' || task === 'script') return 'medium';
    if (task === 'plan') return 'high';
    return 'low';
  }

  /** GAS経由で generateContent（キーの第1→第2→第3優先フォールバックはGAS側で実施） */
  async function fetchWithFallback(model, body, onStatus) {
    if (!Settings.hasKey()) throw new Error('サーバーにGemini APIキーが未設定です（管理者がGASのスクリプトプロパティに登録してください）');
    try {
      const r = await Gas.call('gemini', { model, body });
      (r.fallbacks || []).forEach(f => window.dispatchEvent(new CustomEvent('apikey-fallback', { detail: { from: f.index, status: f.status } })));
      if (r.keyIndex > 0 && onStatus) onStatus(`第${r.keyIndex + 1}優先キーで応答`);
      window.dispatchEvent(new CustomEvent('apikey-used', { detail: { index: r.keyIndex } }));
      return r.data;
    } catch (e) {
      (e.fallbacks || []).forEach(f => window.dispatchEvent(new CustomEvent('apikey-fallback', { detail: { from: f.index, status: f.status } })));
      throw e;
    }
  }

  /** generateContent（モデル不在時は予備モデルで再試行） */
  async function generate({ task, hint, contents, system, json, temperature, onStatus }) {
    const sel = selectModel(task, hint);
    const body = {
      contents,
      generationConfig: {
        temperature: temperature == null ? 0.4 : temperature,
        thinkingConfig: { thinkingLevel: thinkingFor(task) }
      }
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (json) body.generationConfig.responseMimeType = 'application/json';
    window.dispatchEvent(new CustomEvent('model-used', { detail: { label: sel.label, id: sel.id, thinking: thinkingFor(task) } }));
    let data;
    try {
      data = await fetchWithFallback(sel.id, body, onStatus);
    } catch (e) {
      const fb = Settings.get().models.fallback;
      if ((e.status === 404 || (e.status === 400 && /thinking/i.test(e.message))) && fb && fb !== sel.id) {
        console.warn('[Gemini] モデル/パラメータ非対応のため予備モデルで再試行:', fb);
        delete body.generationConfig.thinkingConfig;
        data = await fetchWithFallback(fb, body, onStatus);
      } else throw e;
    }
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    return parts.filter(p => p.text && !p.thought).map(p => p.text).join('');
  }

  function parseJSONLoose(text) {
    const t = String(text || '').replace(/^```json|^```|```$/gim, '').trim();
    try { return JSON.parse(t); } catch (e) {}
    const m = t.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
    return null;
  }

  const LANG_NAME = l => (C.LANGS[l] || l);

  /** 音声(WAV base64) → 文字起こし + 多言語翻訳 */
  async function transcribeAndTranslate(wavB64, srcLangHint, targets, context) {
    const tg = targets.filter(Boolean);
    const system = [
      'あなたは同時通訳エンジンです。出力はJSONのみ。前置き・挨拶・説明・「承知しました」「以下が翻訳です」等のメタ発言は絶対に含めない。',
      '入力音声を忠実に文字起こしし、指定された各言語へ自然な話し言葉で翻訳する。',
      '言い淀み(えー、あの、um, uh)や言い直しは除き、意味は省略・追加しない。固有名詞は保持する。',
      '音声が無音・雑音のみ・聞き取れない場合は transcript を空文字にする。',
      'JSON形式: {"transcript":"原文","lang":"ISO639-1コード","translations":{"<code>":"訳文", ...}}'
    ].join('\n');
    const user = `話者の想定言語: ${srcLangHint || '自動判定'}\n翻訳先: ${tg.map(l => l + '(' + LANG_NAME(l) + ')').join(', ')}\n` +
      (context ? `直前の会話（文脈参考・翻訳しない）:\n${context}\n` : '');
    const text = await generate({
      task: 'translate', hint: context || '',
      system, json: true, temperature: 0.2,
      contents: [{ role: 'user', parts: [{ text: user }, { inlineData: { mimeType: 'audio/wav', data: wavB64 } }] }]
    });
    const j = parseJSONLoose(text) || {};
    const tr = {};
    Object.keys(j.translations || {}).forEach(k => { tr[k] = sanitizeSpeech(j.translations[k]); });
    return { transcript: sanitizeSpeech(j.transcript || ''), lang: j.lang || srcLangHint || '', translations: tr };
  }

  /** テキスト → 多言語翻訳（受信側で自分の言語が無い場合など） */
  async function translateText(text, srcLang, targets) {
    const system = '翻訳エンジンとして、JSONのみを出力する。前置き・説明・メタ発言は禁止。形式: {"translations":{"<code>":"訳文"}}';
    const out = await generate({
      task: 'translate', hint: text, system, json: true, temperature: 0.2,
      contents: [{ role: 'user', parts: [{ text: `原文(${srcLang || 'auto'}): ${text}\n翻訳先: ${targets.join(',')}` }] }]
    });
    const j = parseJSONLoose(out) || {};
    const tr = {};
    Object.keys(j.translations || {}).forEach(k => tr[k] = sanitizeSpeech(j.translations[k]));
    return tr;
  }

  /** ラジオ進行ナレーション台本（オープニング/つなぎ/要約/エンディング） */
  async function radioScript(kind, { title, lang, countries, transcript }) {
    const system = [
      'あなたはコミュニティラジオの進行台本ライターです。',
      '出力は「そのまま声に出して読む本文のみ」。以下は絶対に出力しない：',
      '・「はい」「承知しました」「以下が台本です」などの返事や前置き',
      '・「〜で読み上げてください」「明るく」などの演出指示、ト書き、括弧書きの効果音、話者名ラベル',
      '・見出し、箇条書き記号、マークダウン、引用符',
      '温かく親しみやすい口調、1〜3文程度の短さで。'
    ].join('\n');
    const req = {
      opening: `番組「${title}」のオープニングの挨拶。つながっている地域: ${countries}。`,
      bridge: `番組「${title}」の会話の合間のつなぎの一言。つながっている地域: ${countries}。`,
      summary: `番組「${title}」のここまでの会話を、リスナー向けに短く振り返る。会話記録:\n${transcript}`,
      ending: `番組「${title}」のエンディングの挨拶。つながっている地域: ${countries}。`
    }[kind];
    const out = await generate({
      task: kind === 'summary' ? 'summary' : 'script', hint: transcript || '',
      system, temperature: 0.8,
      contents: [{ role: 'user', parts: [{ text: `${req}\n出力言語: ${LANG_NAME(lang)}` }] }]
    });
    return sanitizeSpeech(out);
  }

  /** アーカイブ用要約 */
  async function summarize(transcript, lang) {
    const out = await generate({
      task: 'summary', hint: transcript, temperature: 0.4,
      system: '会話記録を要約する。前置き・メタ発言なしで、要約本文のみを3〜6行で出力。',
      contents: [{ role: 'user', parts: [{ text: `出力言語: ${LANG_NAME(lang)}\n会話記録:\n${transcript}` }] }]
    });
    return sanitizeSpeech(out);
  }

  /** Gemini TTS → PCM(24kHz,16bit) base64。本文のみを渡す（指示文は渡さない＝読み上げ混入防止） */
  async function tts(text, voice) {
    const clean = sanitizeSpeech(text);
    if (!clean) return null;
    const s = Settings.get();
    const body = {
      contents: [{ role: 'user', parts: [{ text: clean }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || s.ttsVoice } } }
      }
    };
    const data = await fetchWithFallback(s.models.tts, body);
    const part = ((((data.candidates || [])[0] || {}).content || {}).parts || []).find(p => p.inlineData);
    if (!part) return null;
    const mime = part.inlineData.mimeType || '';
    const rate = Number((mime.match(/rate=(\d+)/) || [])[1] || 24000);
    return { base64: part.inlineData.data, sampleRate: rate };
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  window.Settings = Settings;
  window.Gas = Gas;
  window.Gemini = { generate, transcribeAndTranslate, translateText, radioScript, summarize, tts, selectModel, thinkingFor, keys, sanitizeSpeech };
})();
