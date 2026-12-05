/**
 * audio.js — マイク入力（途切れに強いVAD）/ WAV化 / TTS再生キュー / アーカイブ録音 / Gemini Live セッション
 * v1.2.0 みんなのラジオ局の曲を流している間のマイク抑止（musicHold）・TTS再生イベント（BGMの音量を下げる用）
 * v1.3.0 音声配信：Streamer（主催者：数秒ごとの区切りを作る）/ StreamPlayer（リスナー：区切りを途切れなくつないで再生）
 * v1.4.0（アプリ v1.10.0）雑音対策
 *        ・マイク・曲・読み上げを「ミックス」→「リミッター」を通してから録音・配信へ（重なって音が割れる＝バリバリ音を防ぐ）
 *        ・配信／録音の音声をモノラルにし、配信の音質を 32kbps→48kbps に（曲のザラザラ音を減らす）
 *        ・区切りを少し重ねて録り、聴く側で波形を照らし合わせて重ねて溶かす（6秒ごとのプツッという音を防ぐ）
 */
(function () {
  const TARGET_RATE = 16000;

  /* ---------- AudioWorklet（マイクPCMを約40ms単位でメインスレッドへ） ---------- */
  const WORKLET_SRC = `
    class Tap extends AudioWorkletProcessor {
      constructor(){ super(); this.buf = new Float32Array(2048); this.n = 0; }
      process(inputs){
        const ch = inputs[0] && inputs[0][0];
        if (ch) {
          for (let i = 0; i < ch.length; i++) {
            this.buf[this.n++] = ch[i];
            if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
          }
        }
        return true;
      }
    }
    registerProcessor('tap', Tap);`;

  const Audio = {
    ctx: null,
    recDest: null,
    mix: null,      // 録音・配信に入れる音はすべてここへつなぐ（→ リミッター → recDest）
    async ensureCtx() {
      if (!this.ctx) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        this.recDest = this.ctx.createMediaStreamDestination();
        // モノラルにまとめる（同じビットレートでも音がきれいになる）
        try { this.recDest.channelCount = 1; this.recDest.channelCountMode = 'explicit'; } catch (e) {}
        // マイク＋曲＋読み上げが重なっても音が割れないよう、リミッターを通す
        this.mix = this.ctx.createGain(); this.mix.gain.value = 0.9;
        try {
          const lim = this.ctx.createDynamicsCompressor();
          lim.threshold.value = -6; lim.knee.value = 4; lim.ratio.value = 20;
          lim.attack.value = 0.003; lim.release.value = 0.25;
          this.mix.connect(lim); lim.connect(this.recDest);
        } catch (e) { this.mix.connect(this.recDest); }
        // 何も鳴っていない時でも録音・配信の音声が途切れないよう、無音の音源を常につないでおく
        // （つながっていないと MediaRecorder が中身の無いファイルを作り、聴く側で再生できなくなる）
        try {
          const keep = this.ctx.createConstantSource ? this.ctx.createConstantSource() : this.ctx.createOscillator();
          const g = this.ctx.createGain(); g.gain.value = keep.offset ? 1 : 0;
          if (keep.offset) keep.offset.value = 0;
          keep.connect(g); g.connect(this.recDest); keep.start();
        } catch (e) {}
      }
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return this.ctx;
    }
  };

  /* ---------- ユーティリティ ---------- */
  function downsample(f32, inRate) {
    if (inRate === TARGET_RATE) return f32;
    const ratio = inRate / TARGET_RATE;
    const len = Math.floor(f32.length / ratio);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const s = Math.floor(i * ratio), e = Math.min(f32.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = s; j < e; j++) sum += f32[j];
      out[i] = sum / Math.max(1, e - s);
    }
    return out;
  }
  function concat(chunks) {
    let len = 0; chunks.forEach(c => len += c.length);
    const out = new Float32Array(len); let o = 0;
    chunks.forEach(c => { out.set(c, o); o += c.length; });
    return out;
  }
  function floatTo16(f32) {
    const out = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) { const s = Math.max(-1, Math.min(1, f32[i])); out[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
    return out;
  }
  function bytesToB64(u8) {
    let bin = ''; const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(bin);
  }
  function b64ToBytes(b64) {
    const bin = atob(b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function encodeWav(f32, rate) {
    const pcm = floatTo16(f32);
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    new Int16Array(buf, 44).set(pcm);
    return bytesToB64(new Uint8Array(buf));
  }

  /* =========================================================
   * マイク + VAD（無音タイムアウト長め・ハイブリッド制御）
   * ========================================================= */
  class Mic {
    constructor() {
      this.mode = 'auto';         // auto(自動区切り) / manual(手動：開始〜送信ボタン)
      this.running = false;
      this.suppressed = false;    // TTS再生中は入力を抑止（ハウリング・自己翻訳防止）
      this.musicHold = false;     // みんなのラジオ局の曲を流している間は入力を抑止（歌詞を翻訳しない）
      this.state = 'idle';
      this.onSegment = null;      // (wavB64, ms) => void
      this.onLevel = null;        // (rms) => void
      this.onState = null;        // (state, info) => void
      this.liveSink = null;       // Live API へPCM16kを流すコールバック
      this._reset();
    }
    get cfg() { return window.Settings.get().vad; }
    _reset() {
      this.pre = []; this.seg = []; this.segMs = 0; this.speechMs = 0;
      this.lastVoice = 0; this.aboveMs = 0; this.manualRec = false;
    }
    async start() {
      if (this.running) return;
      const ctx = await Audio.ensureCtx();
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      });
      this.src = ctx.createMediaStreamSource(this.stream);
      if (!Mic._loaded) {
        const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        Mic._loaded = true;
      }
      this.node = new AudioWorkletNode(ctx, 'tap');
      this.mute = ctx.createGain(); this.mute.gain.value = 0;
      this.src.connect(this.node); this.node.connect(this.mute); this.mute.connect(ctx.destination);
      this.src.connect(Audio.mix); // アーカイブ録音・配信へ（リミッター経由）
      this.node.port.onmessage = e => this._frame(e.data, ctx.sampleRate);
      this.running = true; this._reset();
      this._setState('listening');
    }
    stop() {
      if (!this.running) return;
      try { this.src.disconnect(); this.node.disconnect(); this.mute.disconnect(); } catch (e) {}
      this.stream.getTracks().forEach(t => t.stop());
      this.running = false; this._reset();
      this._setState('idle');
    }
    setMode(m) { this.mode = m; this._reset(); this._setState(this.running ? 'listening' : 'idle'); }
    manualStart() { if (!this.running) return; this.manualRec = true; this.seg = this.pre.slice(); this.segMs = 0; this.speechMs = 0; this._setState('recording'); }
    /** 今すぐ送信（自動・手動どちらでも） */
    forceSend() { if (this.seg.length) this._finalize(true); this.manualRec = false; }
    cancel() { this._reset(); this._setState('listening'); }

    _setState(s, info) { this.state = s; if (this.onState) this.onState(s, info || {}); }

    _frame(f32, rate) {
      const ms = f32.length / rate * 1000;
      let sum = 0; for (let i = 0; i < f32.length; i++) sum += f32[i] * f32[i];
      const rms = Math.sqrt(sum / f32.length);
      const hold = this.suppressed || this.musicHold;
      if (this.onLevel) this.onLevel(hold ? 0 : rms);
      if (hold) return;
      const pcm = downsample(f32, rate);
      if (this.liveSink) { this.liveSink(pcm); return; } // Liveモード中はサーバー側VADに任せる

      const c = this.cfg, now = performance.now();
      const voiced = rms > c.threshold;

      // プリロール（頭切れ防止）
      this.pre.push(pcm);
      let preMs = this.pre.length * ms;
      while (preMs > c.preRollMs && this.pre.length) { this.pre.shift(); preMs -= ms; }

      if (this.mode === 'manual') {
        if (this.manualRec) {
          this.seg.push(pcm); this.segMs += ms; if (voiced) this.speechMs += ms;
          if (this.segMs > c.maxSegmentSec * 1000) this._finalize(false);
        }
        return;
      }

      // ---- 自動モード ----
      if (this.state === 'listening') {
        this.aboveMs = voiced ? this.aboveMs + ms : 0;
        if (this.aboveMs >= 120) { // 120ms以上の発声で開始
          this.seg = this.pre.slice(); this.segMs = this.seg.length * ms; this.speechMs = this.aboveMs;
          this.lastVoice = now; this._setState('speaking');
        }
        return;
      }
      if (this.state === 'speaking' || this.state === 'pause') {
        this.seg.push(pcm); this.segMs += ms;
        if (rms > c.threshold * 0.7) { this.lastVoice = now; if (voiced) this.speechMs += ms; if (this.state === 'pause') this._setState('speaking'); }
        const silent = now - this.lastVoice;
        if (silent > 350) this._setState('pause', { remain: Math.max(0, c.silenceMs - silent) });
        if (silent >= c.silenceMs) this._finalize(false);
        else if (this.segMs >= c.maxSegmentSec * 1000) this._finalize(false, true);
      }
    }

    _finalize(forced, continueSpeaking) {
      const c = this.cfg;
      const segs = this.seg, speech = this.speechMs, dur = this.segMs;
      this.seg = []; this.segMs = 0; this.speechMs = 0; this.aboveMs = 0;
      if (!continueSpeaking) this._setState(this.running ? 'listening' : 'idle');
      if (!segs.length || (speech < c.minSpeechMs && !forced)) return;
      const f = concat(segs);
      // 末尾の無音を（silenceMs - 300ms）分だけ削る
      const trim = continueSpeaking ? 0 : Math.max(0, Math.floor((c.silenceMs - 300) / 1000 * TARGET_RATE));
      const body = f.subarray(0, Math.max(TARGET_RATE * 0.3, f.length - trim));
      if (this.onSegment) this.onSegment(encodeWav(body, TARGET_RATE), dur);
    }
  }

  /* =========================================================
   * TTS 再生キュー（Gemini TTS PCM / ブラウザ音声の予備）
   * ========================================================= */
  const Player = {
    queue: [], playing: false, mic: null, onChange: null,
    suppressMic: true,
    enqueue(item) { this.queue.push(item); this._next(); },
    clear() { this.queue = []; try { this.cur && this.cur.stop(); } catch (e) {} speechSynthesis && speechSynthesis.cancel(); },
    async _next() {
      if (this.playing || !this.queue.length) return;
      this.playing = true;
      const item = this.queue.shift();
      if (this.mic && this.suppressMic) this.mic.suppressed = true;
      if (this.onChange) this.onChange(true, item);
      window.dispatchEvent(new CustomEvent('tts-playing', { detail: { on: true } }));
      try {
        if (item.pcm) await this._playPcm(item.pcm.base64, item.pcm.sampleRate);
        else if (item.text) await this._speakBrowser(item.text, item.lang);
      } catch (e) { console.warn('再生エラー', e); }
      if (this.mic) setTimeout(() => { if (!this.playing) this.mic.suppressed = false; }, 250);
      this.playing = false;
      if (this.onChange) this.onChange(false, item);
      if (!this.queue.length) window.dispatchEvent(new CustomEvent('tts-playing', { detail: { on: false } }));
      this._next();
    },
    async _playPcm(b64, rate) {
      const ctx = await Audio.ensureCtx();
      const u8 = b64ToBytes(b64);
      const i16 = new Int16Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 2));
      const buf = ctx.createBuffer(1, i16.length, rate || 24000);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
      return new Promise(res => {
        const s = ctx.createBufferSource(); s.buffer = buf;
        s.connect(ctx.destination); s.connect(Audio.mix);
        s.onended = res; this.cur = s; s.start();
      });
    },
    _speakBrowser(text, lang) {
      return new Promise(res => {
        if (!window.speechSynthesis) return res();
        const u = new SpeechSynthesisUtterance(text);
        const map = { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN', ko: 'ko-KR', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-BR', it: 'it-IT', ru: 'ru-RU', ar: 'ar-SA', hi: 'hi-IN', id: 'id-ID', th: 'th-TH', vi: 'vi-VN', tl: 'fil-PH' };
        u.lang = map[lang] || lang || 'ja-JP';
        u.onend = res; u.onerror = res;
        speechSynthesis.speak(u);
      });
    }
  };

  /* =========================================================
   * アーカイブ録音（マイク＋TTS＋みんなのラジオ局の曲 をミックス）
   * ========================================================= */
  const Recorder = {
    rec: null, chunks: [], startedAt: 0,
    async start() {
      await Audio.ensureCtx();
      const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
      const mime = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
      this.rec = new MediaRecorder(Audio.recDest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 64000 } : undefined);
      this.chunks = [];
      this.rec.ondataavailable = e => { if (e.data && e.data.size) this.chunks.push(e.data); };
      this.rec.start(1000);
      this.startedAt = Date.now();
    },
    stop() {
      return new Promise(res => {
        if (!this.rec) return res(null);
        this.rec.onstop = () => {
          const type = this.rec.mimeType || 'audio/webm';
          const blob = new Blob(this.chunks, { type });
          const dur = Math.round((Date.now() - this.startedAt) / 1000);
          this.rec = null;
          res({ blob, mimeType: type.split(';')[0], durationSec: dur });
        };
        this.rec.stop();
      });
    },
    get active() { return !!this.rec; }
  };

  /* =========================================================
   * Gemini Live（双方向音声）— AI通訳 / AI共同パーソナリティ
   * ========================================================= */
  class LiveSession {
    constructor(opts) {
      this.opts = opts; // {model, voice, system, silenceMs, onInput, onOutput, onTurn, onStatus, onAudio}
      this.ws = null; this.ready = false; this.inBuf = ''; this.outBuf = '';
    }
    /** GASからエフェメラルトークン（1回限り・30分）を受け取り接続。失敗したら次の優先キーのトークンで再試行 */
    async connect() {
      if (!window.Settings.hasKey()) throw new Error('サーバーにGemini APIキーが未設定です');
      let idx = 0, count = window.Settings.serverKeys, lastErr;
      while (idx < count) {
        let t;
        try {
          t = await window.Gas.call('liveToken', { model: this.opts.model, startIndex: idx });
        } catch (e) { lastErr = e; break; }
        count = t.keyCount || count;
        try {
          await this._open(t.token);
          if (t.keyIndex > 0) this._status(`第${t.keyIndex + 1}優先キーで接続`);
          window.dispatchEvent(new CustomEvent('apikey-used', { detail: { index: t.keyIndex } }));
          return;
        } catch (e) {
          lastErr = e;
          console.warn(`[Live] 第${t.keyIndex + 1}優先キーで接続失敗`, e.message);
          window.dispatchEvent(new CustomEvent('apikey-fallback', { detail: { from: t.keyIndex, status: 'live' } }));
          idx = t.keyIndex + 1;
        }
      }
      throw new Error('Live API に接続できませんでした（モデルID・サーバーのAPIキーを確認してください）' + (lastErr ? '：' + lastErr.message : ''));
    }
    _status(s) { this.opts.onStatus && this.opts.onStatus(s); }
    _open(token) {
      return new Promise((resolve, reject) => {
        // エフェメラルトークンは v1alpha の Constrained エンドポイント + access_token で使用
        const url = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=' + encodeURIComponent(token);
        const ws = new WebSocket(url);
        let settled = false;
        const timer = setTimeout(() => { if (!settled) { settled = true; try { ws.close(); } catch (e) {} reject(new Error('timeout')); } }, 10000);
        ws.onopen = () => {
          const setup = {
            model: 'models/' + this.opts.model,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.opts.voice } } }
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {}
          };
          if (this.opts.translateTo) {
            // Gemini 4 Live Translate：通訳専用パイプライン（指示文は不要＝メタ発言が入らない）
            setup.translationConfig = { targetLanguageCode: this.opts.translateTo, echoTargetLanguage: false };
          } else {
            setup.systemInstruction = { parts: [{ text: this.opts.system }] };
            setup.realtimeInputConfig = {
              automaticActivityDetection: {
                silenceDurationMs: this.opts.silenceMs || 2000, // 間を長めに許容
                endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
                prefixPaddingMs: 300
              }
            };
          }
          ws.send(JSON.stringify({ setup }));
        };
        ws.onmessage = async ev => {
          const txt = typeof ev.data === 'string' ? ev.data : await ev.data.text();
          let m; try { m = JSON.parse(txt); } catch (e) { return; }
          if (m.setupComplete) {
            if (!settled) { settled = true; clearTimeout(timer); this.ws = ws; this.ready = true; this._status('Live接続中'); resolve(); }
            return;
          }
          this._handle(m);
        };
        ws.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error('ws error')); } };
        ws.onclose = ev => {
          this.ready = false;
          if (!settled) { settled = true; clearTimeout(timer); reject(new Error('closed ' + ev.code + ' ' + ev.reason)); }
          else this._status('Live切断');
        };
      });
    }
    _handle(m) {
      const sc = m.serverContent;
      if (!sc) return;
      if (sc.inputTranscription && sc.inputTranscription.text) { this.inBuf += sc.inputTranscription.text; this.opts.onInput && this.opts.onInput(this.inBuf); }
      if (sc.outputTranscription && sc.outputTranscription.text) { this.outBuf += sc.outputTranscription.text; this.opts.onOutput && this.opts.onOutput(this.outBuf); }
      if (sc.modelTurn && sc.modelTurn.parts) {
        sc.modelTurn.parts.forEach(p => {
          if (p.inlineData && p.inlineData.data) {
            const rate = Number(((p.inlineData.mimeType || '').match(/rate=(\d+)/) || [])[1] || 24000);
            Player.enqueue({ pcm: { base64: p.inlineData.data, sampleRate: rate } });
          }
        });
      }
      if (sc.interrupted) Player.clear();
      clearTimeout(this.flushTimer);
      if (sc.turnComplete) this._flush();
      else if (this.inBuf || this.outBuf) {
        // Live Translate は連続ストリームのため、一定時間更新が無ければ1発言として確定
        this.flushTimer = setTimeout(() => this._flush(), (this.opts.silenceMs || 2000) + 800);
      }
    }
    _flush() {
      const inp = this.inBuf.trim(), out = window.Gemini.sanitizeSpeech(this.outBuf.trim());
      this.inBuf = ''; this.outBuf = '';
      if (inp || out) this.opts.onTurn && this.opts.onTurn(inp, out);
    }
    sendPcm(f32) {
      if (!this.ready || !this.ws || this.ws.readyState !== 1) return;
      const i16 = floatTo16(f32);
      this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: bytesToB64(new Uint8Array(i16.buffer)), mimeType: 'audio/pcm;rate=16000' } } }));
    }
    close() { clearTimeout(this.flushTimer); this._flush(); try { this.ws && this.ws.close(); } catch (e) {} this.ready = false; }
  }

  /* =========================================================
   * 音声配信（主催者側）
   *  録音アーカイブと同じミックス（マイク＋読み上げ＋みんなのラジオ局の曲）を、
   *  segMs ごとに独立した音声ファイル（webm/opus 等）に区切って onSegment へ渡す。
   *  区切りの境目で音が欠けないよう、新しい録音を始めてから前の録音を止める。
   * ========================================================= */
  const Streamer = {
    active: false, seq: 0, epoch: '', segMs: 6000, mime: '', cur: null, timer: 0, onSegment: null,
    async start(onSegment, segMs) {
      if (this.active) return;
      await Audio.ensureCtx();
      const types = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4'];
      this.mime = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
      if (!window.MediaRecorder) throw new Error('このブラウザは音声配信に対応していません');
      this.onSegment = onSegment;
      this.segMs = segMs || 6000;
      this.seq = 0;
      this.epoch = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.active = true;
      // 送っている音の大きさを見る（無音のまま配信していないかの確認用）
      if (!this.analyser) {
        try {
          this.analyser = Audio.ctx.createAnalyser(); this.analyser.fftSize = 1024;
          Audio.ctx.createMediaStreamSource(Audio.recDest.stream).connect(this.analyser);
          this._buf = new Float32Array(this.analyser.fftSize);
        } catch (e) { this.analyser = null; }
      }
      this._rotate();
      this.timer = setInterval(() => this._rotate(), this.segMs);
    },
    /** いま送っている音の大きさ（0〜1） */
    level() {
      if (!this.analyser) return -1;
      this.analyser.getFloatTimeDomainData(this._buf);
      let peak = 0; for (let i = 0; i < this._buf.length; i++) { const v = Math.abs(this._buf[i]); if (v > peak) peak = v; }
      return peak;
    },
    _newRec() {
      const opt = this.mime ? { mimeType: this.mime, audioBitsPerSecond: 48000 } : { audioBitsPerSecond: 48000 };
      const r = new MediaRecorder(Audio.recDest.stream, opt);
      const chunks = [], seq = this.seq++, t0 = performance.now(), epoch = this.epoch;
      r._t0 = t0;
      r.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      r.onstop = () => {
        const type = (r.mimeType || this.mime || 'audio/webm');
        const blob = new Blob(chunks, { type });
        // durMs = 次の区切りが始まるまでの時間（聴く側はこの間隔で並べ、はみ出した分を重ねて溶かす）
        const durMs = Math.round(r._step || (performance.now() - t0));
        if (blob.size && this.onSegment) this.onSegment({ blob, seq, epoch, mime: type.split(';')[0], durMs });
      };
      r.start();
      return r;
    },
    _rotate() {
      if (!this.active) return;
      const old = this.cur;
      this.cur = this._newRec();
      if (old && old.state !== 'inactive') {
        old._step = this.cur._t0 - old._t0;
        // 少し遅れて止める＝次の区切りと 0.25 秒ほど重なる（聴く側で波形を照らし合わせ、そこで溶かしてつなぐ）
        setTimeout(() => { if (old.state !== 'inactive') old.stop(); }, 250);
      }
    },
    stop() {
      clearInterval(this.timer); this.timer = 0;
      this.active = false;
      if (this.cur && this.cur.state !== 'inactive') this.cur.stop();
      this.cur = null;
    }
  };

  /* =========================================================
   * 音声配信（リスナー側）
   *  届いた区切りを順番にデコードし、すき間なく予約再生する（境目は数msのクロスフェード）
   *  デコードできない形式（一部のiPhoneでwebmなど）は <audio> で順番に再生する
   * ========================================================= */
  /**
   * 区切り a の終わりと、次の区切り b の頭が、どこで重なるかを波形で探す
   *  戻り値 { pos: b の先頭が a のどの位置（サンプル）に当たるか, h: b の頭で飛ばすサンプル数 } / 見つからなければ null
   */
  function alignSeg(a, b, sr, step) {
    const h = Math.round(0.02 * sr);                  // 録り始めの不安定な部分は使わない
    const win = Math.round(0.03 * sr);
    if (b.length < h + win) return null;
    const p0 = Math.round((step > 0.5 ? step : a.length / sr - 0.15) * sr);   // b の先頭がありそうな位置
    const lo = Math.round(-0.2 * sr), hi = Math.round(0.15 * sr), D = 4;
    let eb = 0; for (let i = 0; i < win; i += D) eb += b[h + i] * b[h + i];
    if (eb / (win / D) < 1e-6) return null;            // 無音は照らし合わせられない
    const ncc = (L, stp) => {
      const s0 = p0 + L + h; if (s0 < 0 || s0 + win > a.length) return -2;
      let xy = 0, xx = 0, yy = 0;
      for (let i = 0; i < win; i += stp) { const x = a[s0 + i], y = b[h + i]; xy += x * y; xx += x * x; yy += y * y; }
      return xy / Math.sqrt(xx * yy + 1e-12);
    };
    let best = -2, bl = 0;
    for (let L = lo; L <= hi; L += D) { const n = ncc(L, D); if (n > best) { best = n; bl = L; } }
    if (best < 0.5) return null;
    let fb = -2, fl = bl;
    for (let L = bl - D; L <= bl + D; L++) { const n = ncc(L, 1); if (n > fb) { fb = n; fl = L; } }
    if (fb < 0.8) return null;
    return { pos: p0 + fl, h };
  }

  class StreamPlayer {
    constructor() { this.ctx = null; this.out = null; this.next = 0; this.chain = Promise.resolve(); this.volume = 1; this.fallbackQ = []; this.el = null; this.onState = null; this.decodeFailed = false; this.segCount = 0; this.silentRun = 0; this.failCount = 0; }
    /** 届いた区切りが続けて無音か（主催者のマイクOFF・YouTubeの曲だけ、など） */
    get silent() { return this.segCount >= 2 && this.silentRun >= 2; }
    get suspended() { return !!(this.ctx && this.ctx.state !== 'running'); }
    async start() {
      this.ctx = await Audio.ensureCtx();
      this.out = this.ctx.createGain();
      this.out.gain.value = this.volume;
      this.out.connect(this.ctx.destination);
      this.next = 0; this.running = true;
    }
    setVolume(v) { this.volume = v; if (this.out) this.out.gain.value = v; if (this.el) this.el.volume = Math.min(1, v); }
    /** 予約済みで、まだ鳴っていない秒数 */
    get buffered() { return this.ctx ? Math.max(0, this.next - this.ctx.currentTime) : 0; }
    push(seg) {
      this.chain = this.chain.then(() => this._push(seg)).catch(e => console.warn('[stream]', e));
      return this.chain;
    }
    async _push(seg) {
      if (!this.running) return;
      const u8 = b64ToBytes(seg.data);
      if (u8.byteLength < 1000) { this.segCount++; this.silentRun++; return; }   // 中身の無い区切り（無音）は飛ばす
      if (!this.decodeFailed) {
        try {
          const buf = await this.ctx.decodeAudioData(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
          this.failCount = 0;
          return this._schedule(buf, Number(seg.dur || seg.durMs || 0) / 1000);
        } catch (e) {
          // 1区切りだけ壊れていることもあるので、3回続けて読めない時だけ <audio> 再生に切り替える
          this.failCount = (this.failCount || 0) + 1;
          console.warn('[stream] デコード不可', seg.seq, u8.byteLength, e && e.message);
          if (this.failCount < 3) return;
          console.warn('[stream] → <audio>で再生に切り替え');
          this.decodeFailed = true;
        }
      }
      this._fallback(new Blob([u8], { type: seg.mime || 'audio/webm' }));
    }
    _schedule(buf, step) {
      const ctx = this.ctx, now = ctx.currentTime;
      // 無音チェック（間引いて最大値を見る）
      const ch = buf.getChannelData(0); let peak = 0;
      for (let i = 0; i < ch.length; i += 32) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
      this.segCount++; this.silentRun = peak < 0.003 ? this.silentRun + 1 : 0;
      if (this.next - now > 20) return;               // 20秒以上たまったら捨てて追いつく
      const sr = buf.sampleRate, d = buf.duration, X = 0.03;
      // 区切りどうしは主催者側で少し重ねて録っている。前の区切りの終わりと、この区切りの頭の波形を照らし合わせて
      // ぴったり重なる位置を探し、そこで溶かしてつなぐ（境目で音量が落ちたり、音がずれて「プツッ」となるのを防ぐ）
      const p = this.prev;
      let t = 0, off = 0, aligned = false;
      if (p && p.end > now + 0.1) {
        const r = alignSeg(p.data, ch, sr, step);
        if (r) {
          off = r.h / sr; t = p.t0 + (r.pos + r.h) / sr;
          aligned = t > now + 0.03 && t + X < p.end;
        } else if (step > 0.5 && peak < 0.02) {
          // ほぼ無音でも照らし合わせられない時は、間隔どおりに並べる（無音ならずれても聞こえない）
          off = Math.min(0.02, d / 4); t = p.t0 + step + off;
          aligned = t > now + 0.03 && t + X < p.end;
        }
      }
      if (!aligned) {
        off = 0;
        if (this.next < now + 0.05) {                  // 途切れた（初回・電波が悪い）→ 3.5秒ためてから再開（途切れにくくする）
          this.next = now + 3.5; this.prev = null;
          this.onState && this.onState('buffering');
        }
        t = this.next;
      }
      const src = ctx.createBufferSource(); src.buffer = buf;
      const g = ctx.createGain();
      if (aligned) {
        // 前の区切りを消しながら、この区切りを上げる
        try {
          p.g.gain.cancelScheduledValues(t); p.g.gain.setValueAtTime(1, t); p.g.gain.linearRampToValueAtTime(0, t + X);
          p.src.stop(t + X + 0.01);
        } catch (e) {}
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + X);
      } else {
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.005);
      }
      const end = t + (d - off);
      g.gain.setValueAtTime(1, Math.max(t + X, end - 0.005)); g.gain.linearRampToValueAtTime(0, end);
      src.connect(g); g.connect(this.out);
      src.start(t, off);
      this.prev = { data: ch, t0: t - off, g, src, end };
      this.next = end;
      this.onState && this.onState('playing');
    }
    _fallback(blob) {
      this.fallbackQ.push(URL.createObjectURL(blob));
      if (this.fallbackQ.length > 6) URL.revokeObjectURL(this.fallbackQ.shift());
      if (!this.el) {
        this.el = new window.Audio();
        this.el.volume = Math.min(1, this.volume);
        this.el.onended = () => this._playNextEl();
        this.el.onerror = () => this._playNextEl();
      }
      if (this.el.paused || this.el.ended || !this.el.src) this._playNextEl();
    }
    _playNextEl() {
      if (!this.running || !this.el) return;
      if (this.el.src) URL.revokeObjectURL(this.el.src);
      const u = this.fallbackQ.shift();
      if (!u) { this.el.removeAttribute('src'); return; }
      this.el.src = u;
      this.el.play().then(() => this.onState && this.onState('playing')).catch(() => {});
    }
    stop() {
      this.running = false;
      try { this.out && this.out.disconnect(); } catch (e) {}
      this.out = null; this.next = 0; this.prev = null; this.chain = Promise.resolve();
      if (this.el) { try { this.el.pause(); } catch (e) {} this.el = null; }
      this.fallbackQ.forEach(u => URL.revokeObjectURL(u)); this.fallbackQ = [];
      this.decodeFailed = false;
    }
  }

  /** 音のテスト：この端末のスピーカーから「ポーン」と鳴らす（配信・録音には入らない） */
  async function beep() {
    const ctx = await Audio.ensureCtx();
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
    o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.exponentialRampToValueAtTime(660, t + 0.5);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.75);
    return ctx.state;
  }

  async function blobToB64(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    return bytesToB64(buf);
  }

  window.AudioKit = { Audio, Mic, Player, Recorder, LiveSession, Streamer, StreamPlayer, beep, blobToB64, b64ToBytes };
})();
