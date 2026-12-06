/**
 * minna.js — みんなのラジオ局（NEON WAVE RADIO / minna-radio）の音声を、せかいつなぐラジオで流す  v1.2.1
 *
 *  ・みんなのラジオ局の GAS に直接つなぎ、その人が聴ける曲・ポッドキャストだけを一覧表示
 *    （公開範囲：非公開／指定した会員／会員全員 は、みんなのラジオ局側でチェックされます）
 *  ・同じ kenken6291.github.io 上のサイトなので、みんなのラジオ局でログイン済みならそのまま使えます
 *  ・Drive に保存した音声と外部URL（CORS対応）の音声は、スピーカーと「録音アーカイブ」の両方に流れます
 *  ・YouTube 登録の曲は埋め込みプレーヤーで再生（YouTube の仕組み上、録音アーカイブには入りません）
 *  ・翻訳の読み上げ中は自動で音量を下げ（ダッキング）、曲の間はマイクで聞き取らない（歌詞を翻訳しない）
 *  ・v1.2.1 ポッドキャストを流している間もマイクで聞き取らない設定（holdPod）を曲とは別に追加
 *  ・曲が始まったら、番組の字幕に「🎵 いま流れている曲」を知らせる（聴いている人は「🎧 一緒に聴く」で再生）
 *  ・v1.3.0（アプリ v1.7.0）みんなのラジオ局の「番組表」の順番（曲・ポッドキャスト・掛け合いトーク）で流せるように
 *           掛け合い（台本のブロック）は、みんなのラジオ局の GAS（script_tts）で声にして流す（録音にも入る）
 *  ・v1.4.0（アプリ v1.9.0）🔁 リピート：最後まで流したら最初から再スタートして繰り返す（シャッフル時は並べ直す）
 */
(function () {
  const C = window.APP_CONFIG;
  const M = Object.assign({
    NAME: 'みんなのラジオ局',
    GAS_URL: '',
    APP_URL: 'https://kenken6291.github.io/minna-radio/',
    SESSION_KEY: 'nwr_session',
    GAS_URL_KEY: 'nwr_gas_url',
    DUCK_LEVEL: 0.25,
    VOLUME: 0.7
  }, C.MINNA_RADIO || {});
  const OPTS_KEY = 'stradio_minna_opts';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* =========================================================
   * 接続・ログイン（みんなのラジオ局とログイン情報を共有）
   * ========================================================= */
  function gasUrl() {
    let o = '';
    try { o = localStorage.getItem(M.GAS_URL_KEY) || ''; } catch (e) {}
    return (o || M.GAS_URL || '').trim();
  }
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(M.SESSION_KEY) || 'null') || null; } catch (e) { return null; }
  }
  function saveSession(s) {
    try {
      if (s && s.token) localStorage.setItem(M.SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(M.SESSION_KEY);
    } catch (e) {}
  }

  async function api(action, payload = {}) {
    const url = gasUrl();
    if (!url) throw new Error(`${M.NAME}の接続先（config.js の MINNA_RADIO.GAS_URL）が未設定です`);
    const sess = loadSession();
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action, token: (sess && sess.token) || '' }, payload))
      });
    } catch (e) { throw new Error(`${M.NAME}に接続できませんでした。通信環境を確認してください`); }
    let data;
    try { data = await res.json(); } catch (e) { throw new Error(`${M.NAME}の応答を読み取れませんでした`); }
    if (!data.ok) {
      const err = new Error(data.error || 'エラーが発生しました');
      err.code = data.code;
      if (data.code === 'AUTH') { saveSession(null); state.tracks = []; }
      throw err;
    }
    return data;
  }

  /* =========================================================
   * 状態
   * ========================================================= */
  const state = {
    hooks: {},
    tracks: [], byId: {}, showOrders: {}, libraries: [], podlists: [],
    program: [], scripts: [],   // みんなのラジオ局の番組表・台本
    loaded: false,
    queue: [], idx: -1,
    playing: false, paused: false,
    cur: null,          // 再生中の曲
    route: '',          // 'graph'（録音に入る）/ 'plain'（スピーカーのみ）/ 'yt'
    tts: false,
    volume: M.VOLUME,
    opts: Object.assign({ hold: true, holdPod: true, duck: true, notify: true, autonext: true, repeat: true }, (() => {
      try { return JSON.parse(localStorage.getItem(OPTS_KEY) || '{}'); } catch (e) { return {}; }
    })())
  };
  const urlCache = new Map();
  let failRun = 0;        // 続けて再生に失敗した数（全部ダメなときにリピートで空回りしないため）
  let shuffled = false;   // シャッフルで始めた再生リストか（リピート時に並べ直す）

  /** 次に流す番号。最後まで来たら、リピートONなら最初へ（-1 = もう無い） */
  function nextIndex(i) {
    if (i + 1 < state.queue.length) return i + 1;
    if (!state.opts.repeat || !state.queue.length) return -1;
    if (shuffled && state.queue.length > 2) {
      const last = state.queue[state.queue.length - 1];
      const q = state.queue;
      for (let k = q.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [q[k], q[j]] = [q[j], q[k]]; }
      if (q[0] === last) { const j = 1 + Math.floor(Math.random() * (q.length - 1)); [q[0], q[j]] = [q[j], q[0]]; }
    }
    return 0;
  }

  function toast(m, t) { (state.hooks.toast || console.log)(m, t); }

  /* =========================================================
   * 再生エンジン
   *  graphEl : Web Audio に通す <audio>（Drive の音声・CORS対応URL）→ スピーカー＋録音
   *  plainEl : 通さない <audio>（CORS非対応URLの予備）→ スピーカーのみ
   *  yt      : YouTube 埋め込み
   * ========================================================= */
  let graphEl, plainEl, gain, srcNode, yt, ytReady;
  function ensureEls() {
    if (graphEl) return;
    graphEl = new window.Audio(); graphEl.preload = 'auto';
    plainEl = new window.Audio(); plainEl.preload = 'auto';
    [graphEl, plainEl].forEach(el => {
      el.addEventListener('ended', () => onEnded());
      el.addEventListener('timeupdate', () => progress(el.currentTime, el.duration));
      el.addEventListener('pause', () => { if (state.cur && !el.ended) renderNow(); });
      el.addEventListener('play', () => renderNow());
    });
  }
  async function ensureGraph() {
    ensureEls();
    const A = window.AudioKit.Audio;
    const ctx = await A.ensureCtx();
    if (!srcNode) {
      srcNode = ctx.createMediaElementSource(graphEl);
      gain = ctx.createGain();
      srcNode.connect(gain);
      gain.connect(ctx.destination);
      gain.connect(A.mix || A.recDest);   // 録音アーカイブ・配信へ（リミッター経由）
    }
    return ctx;
  }

  function targetLevel() { return state.volume * (state.tts && state.opts.duck ? M.DUCK_LEVEL : 1); }
  function applyVolume() {
    const v = targetLevel();
    if (gain) {
      const ctx = window.AudioKit.Audio.ctx;
      gain.gain.cancelScheduledValues(ctx.currentTime);
      gain.gain.setTargetAtTime(v, ctx.currentTime, 0.12);
    }
    if (plainEl) plainEl.volume = Math.max(0, Math.min(1, v));
    if (yt && ytReady && yt.setVolume) try { yt.setVolume(Math.round(v * 100)); } catch (e) {}
  }
  window.addEventListener('tts-playing', e => { state.tts = !!e.detail.on; applyVolume(); });

  function setHold() {
    const mic = state.hooks.mic;
    if (!mic) return;
    const isPod = !!(state.cur && (state.cur.kind === 'podcast' || state.cur.kind === 'talk'));
    const want = isPod ? state.opts.holdPod : state.opts.hold;
    const on = !!(want && state.playing && !state.paused);
    const key = isPod ? 'pod' : 'song';
    setHold.told = setHold.told || {};
    if (on && !mic.musicHold && mic.running && !setHold.told[key]) {
      setHold.told[key] = true;
      toast(isPod
        ? '🎙 ポッドキャスト・掛け合いトークの間はマイクの聞き取り（翻訳）を止めています。話すときは ⏸ で一時停止してください'
        : '🎵 曲の間はマイクの聞き取り（翻訳）を止めています。話すときは ⏸ で一時停止してください');
    }
    mic.musicHold = on;
  }

  function b64ToBytes(b64) {
    const bin = atob(b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  async function driveUrl(fileId) {
    if (urlCache.has(fileId)) return urlCache.get(fileId);
    const d = await api('audio_get', { fileId });
    const url = URL.createObjectURL(new Blob([b64ToBytes(d.base64)], { type: d.mimeType || 'audio/mpeg' }));
    urlCache.set(fileId, url);
    while (urlCache.size > 4) {
      const [k, v] = urlCache.entries().next().value;
      if (state.cur && state.cur.fileId === k) break;
      URL.revokeObjectURL(v); urlCache.delete(k);
    }
    return url;
  }
  /** 次の Drive 曲・掛け合いトークを先読み（曲間の待ち時間を減らす） */
  function prefetchNext() {
    const n = state.queue[state.idx + 1];
    if (n && n.source === 'drive' && n.fileId && !urlCache.has(n.fileId)) driveUrl(n.fileId).catch(() => {});
    if (n && n.source === 'talk') talkUrl(n).catch(() => {});
  }

  /* ---------- 掛け合いトーク（みんなのラジオ局の台本ブロックを声にする） ---------- */
  const talkCache = new Map();   // key → Promise<blobURL>
  function talkKey(t) { return JSON.stringify([t.lines, t.cast]); }
  function talkUrl(t) {
    const key = talkKey(t);
    if (talkCache.has(key)) return talkCache.get(key);
    const p = (async () => {
      const d = await api('script_tts', { lines: t.lines, cast: t.cast });
      const ctx = await window.AudioKit.Audio.ensureCtx();
      const bufs = [];
      for (const a of (d.segments || [])) bufs.push(await segToBuffer(ctx, a));
      if (!bufs.length) throw new Error('掛け合いの音声を作れませんでした');
      const wav = joinToWav(bufs, (d.gapMs || 250) / 1000);
      return URL.createObjectURL(wav);
    })();
    talkCache.set(key, p);
    p.catch(() => talkCache.delete(key));
    while (talkCache.size > 8) {
      const [k, v] = talkCache.entries().next().value;
      talkCache.delete(k);
      v.then(u => { if (!(state.cur && state.cur._url === u)) URL.revokeObjectURL(u); }).catch(() => {});
    }
    return p;
  }
  /** GAS の TTS 音声（PCM L16 または音声ファイル）→ { rate, data: Float32Array（モノラル） } */
  async function segToBuffer(ctx, a) {
    const bytes = b64ToBytes(a.base64);
    if (/L16|pcm/i.test(a.mimeType || '')) {
      const n = Math.floor(bytes.length / 2);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
      const data = new Float32Array(n);
      for (let i = 0; i < n; i++) data[i] = dv.getInt16(i * 2, true) / 32768;
      return { rate: a.sampleRate || 24000, data };
    }
    const buf = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const data = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < ch.length; i++) data[i] += ch[i] / buf.numberOfChannels;
    }
    return { rate: buf.sampleRate, data };
  }
  /** 間をあけて1本につなぎ、WAV（16bit モノラル）にする。レートが違う区間は直線補間でそろえる */
  function joinToWav(bufs, gapSec) {
    const rate = bufs[0].rate;
    const parts = bufs.map(b => {
      if (b.rate === rate) return b.data;
      const ratio = b.rate / rate, n = Math.floor(b.data.length / ratio), out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = i * ratio, j = Math.floor(x), f = x - j;
        out[i] = (b.data[j] || 0) * (1 - f) + (b.data[j + 1] || 0) * f;
      }
      return out;
    });
    const gap = Math.round(gapSec * rate);
    const total = parts.reduce((n, p) => n + p.length, 0) + gap * (parts.length - 1);
    const ab = new ArrayBuffer(44 + total * 2), v = new DataView(ab);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + total * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, total * 2, true);
    let off = 44;
    parts.forEach((p, pi) => {
      for (let i = 0; i < p.length; i++, off += 2) v.setInt16(off, Math.max(-1, Math.min(1, p[i])) * 0x7fff, true);
      if (pi < parts.length - 1) off += gap * 2;   // 無音（0のまま）
    });
    return new Blob([ab], { type: 'audio/wav' });
  }

  function stopEngines() {
    [graphEl, plainEl].forEach(el => { if (el) { try { el.pause(); } catch (e) {} el.removeAttribute('src'); try { el.load(); } catch (e) {} } });
    if (yt && ytReady) try { yt.stopVideo(); } catch (e) {}
    const box = $('#minna-yt'); if (box) box.hidden = true;
  }

  let playSeq = 0;
  async function playIndex(i) {
    if (i < 0 || i >= state.queue.length) return stop(true);
    const seq = ++playSeq;
    state.idx = i;
    const t = state.queue[i];
    state.cur = t; state.playing = true; state.paused = false;
    stopEngines();
    renderNow('読み込み中…');
    try {
      if (t.source === 'youtube') {
        state.route = 'yt';
        await playYouTube(t.youtubeId);
      } else if (t.source === 'drive') {
        await ensureGraph();
        const url = await driveUrl(t.fileId);
        if (seq !== playSeq) return;
        graphEl.crossOrigin = null;
        graphEl.src = url;
        state.route = 'graph';
        await graphEl.play();
      } else if (t.source === 'talk') {
        await ensureGraph();
        renderNow('トークの音声を作っています…');
        const url = await talkUrl(t);
        if (seq !== playSeq) return;
        t._url = url;
        graphEl.crossOrigin = null;
        graphEl.src = url;
        state.route = 'graph';
        await graphEl.play();
      } else if (t.source === 'url') {
        await ensureGraph();
        state.route = await playExternal(t.url, seq);
      } else {
        throw new Error('再生できない形式です');
      }
      if (seq !== playSeq) return;
      applyVolume(); setHold(); renderNow(); prefetchNext();
      failRun = 0;
      if (state.route !== 'graph') toast(state.route === 'yt' ? '▶ YouTubeで再生中（録音アーカイブには入りません）' : '▶ 再生中（このURLは録音アーカイブに入りません）');
      if (state.hooks.onTrackStart && t.kind !== 'talk') state.hooks.onTrackStart(t, { notify: state.opts.notify });
    } catch (e) {
      if (seq !== playSeq) return;
      console.warn('[minna] 再生失敗', e);
      toast(`「${t.title}」を再生できませんでした：${e.message || e}`, 'err');
      failRun++;
      const n = nextIndex(i);
      if (state.opts.autonext && n >= 0 && failRun < state.queue.length) setTimeout(() => { if (seq === playSeq) playIndex(n); }, 800);
      else { stop(true); if (failRun >= state.queue.length && state.queue.length > 1) toast('再生できる音声がないため、リピートを止めました', 'err'); failRun = 0; }
    }
  }

  /** 外部URL：まず CORS ありで Web Audio に通す（録音に入る）。ダメならスピーカーのみで再生 */
  function playExternal(url, seq) {
    return new Promise((resolve, reject) => {
      let done = false;
      const fail = () => {
        if (done || seq !== playSeq) return; done = true;
        graphEl.removeAttribute('src');
        plainEl.src = url;
        plainEl.play().then(() => resolve('plain')).catch(reject);
      };
      const onErr = () => { if (graphEl.getAttribute('src') === url) { graphEl.removeEventListener('error', onErr); fail(); } };
      graphEl.crossOrigin = 'anonymous';
      graphEl.addEventListener('error', onErr);
      graphEl.src = url;
      graphEl.play().then(() => { graphEl.removeEventListener('error', onErr); if (!done) { done = true; resolve('graph'); } })
        .catch(() => { graphEl.removeEventListener('error', onErr); fail(); });
    });
  }

  function loadYTApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (loadYTApi.p) return loadYTApi.p;
    loadYTApi.p = new Promise((res, rej) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) try { prev(); } catch (e) {} res(); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { loadYTApi.p = null; rej(new Error('YouTubeを読み込めませんでした')); };
      document.head.appendChild(s);
    });
    return loadYTApi.p;
  }
  async function playYouTube(id) {
    await loadYTApi();
    const box = $('#minna-yt'); box.hidden = false;
    if (yt && ytReady) { yt.loadVideoById(id); return; }
    await new Promise((res, rej) => {
      box.innerHTML = '<div id="minna-yt-player"></div>';
      yt = new window.YT.Player('minna-yt-player', {
        width: '100%', height: '100%', videoId: id,
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => { ytReady = true; applyVolume(); try { yt.playVideo(); } catch (e) {} res(); },
          onStateChange: ev => {
            if (ev.data === 0) onEnded();
            else if (ev.data === 1 || ev.data === 2) { state.paused = ev.data === 2; setHold(); renderNow(); }
          },
          onError: () => {
            if (!ytReady) return rej(new Error('この動画は埋め込み再生できません'));
            if (state.route !== 'yt' || !state.cur) return;
            toast(`「${state.cur.title}」はYouTubeの設定で埋め込み再生できません`, 'err');
            const i = state.idx;
            failRun++;
            const n = nextIndex(i);
            if (state.opts.autonext && n >= 0 && failRun < state.queue.length) playIndex(n); else { stop(true); failRun = 0; }
          }
        }
      });
    });
  }
  setInterval(() => {
    if (state.route === 'yt' && yt && ytReady && state.playing) {
      try { progress(yt.getCurrentTime(), yt.getDuration()); } catch (e) {}
    }
  }, 1000);

  function onEnded() {
    if (!state.playing) return;
    const n = state.opts.autonext ? nextIndex(state.idx) : -1;
    if (n === 0 && state.queue.length > 1) toast('🔁 最後まで流したので、最初からもう一度流します');
    if (n >= 0) playIndex(n);
    else { stop(true); toast('🎵 再生リストの最後まで流しました'); }
  }

  function pauseResume() {
    if (!state.cur) return;
    const el = state.route === 'plain' ? plainEl : graphEl;
    if (state.route === 'yt') {
      if (state.paused) yt.playVideo(); else yt.pauseVideo();
      return;
    }
    if (el.paused) { el.play().catch(() => {}); state.paused = false; }
    else { el.pause(); state.paused = true; }
    setHold(); renderNow();
  }
  function stop(silent) {
    playSeq++;
    stopEngines();
    state.playing = false; state.paused = false; state.cur = null; state.route = '';
    setHold(); renderNow();
    if (state.hooks.onStop) state.hooks.onStop();
    if (!silent) toast('⏹ 停止しました');
  }

  /* =========================================================
   * 再生中バー（スタジオ内）
   * ========================================================= */
  function progress(t, d) {
    const bar = $('#minna-prog-bar'); if (!bar) return;
    bar.style.width = (d && isFinite(d) ? Math.min(100, t / d * 100) : 0) + '%';
    const f = s => (s && isFinite(s)) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '--:--';
    const tm = $('#minna-now-time'); if (tm) tm.textContent = d && isFinite(d) ? `${f(t)}/${f(d)}` : f(t);
  }
  function renderNow(status) {
    const box = $('#minna-now'); if (!box) return;
    const t = state.cur;
    renderLoginState();
    box.hidden = !t && !state.queue.length;
    if (!t) {
      $('#minna-now-title').textContent = state.queue.length ? '停止中' : '';
      $('#minna-now-sub').textContent = state.queue.length ? `再生リスト ${state.queue.length}件` : '';
      $('#minna-now-icon').textContent = '⏹';
      $('#minna-btn-play').textContent = '▶';
      progress(0, 0);
      return;
    }
    $('#minna-now-icon').textContent = t.kind === 'podcast' ? '🎙' : t.kind === 'talk' ? '💬' : '🎵';
    $('#minna-now-title').textContent = t.title;
    const route = state.route === 'graph' ? '⏺ 録音に入ります' : state.route ? '🔈 スピーカーのみ' : '';
    const sub = [status, t.kind === 'podcast' ? t.showName : t.artist, `${state.idx + 1}/${state.queue.length}`, route].filter(Boolean).join(' · ');
    $('#minna-now-sub').textContent = sub;
    $('#minna-now-box').title = t.title + '\n' + sub;
    $('#minna-btn-play').textContent = state.paused ? '▶' : '⏸';
  }

  /* =========================================================
   * 一覧の読み込み・表示
   * ========================================================= */
  async function loadAll() {
    const r = await api('tracks_list');
    state.tracks = r.tracks || [];
    state.byId = {}; state.tracks.forEach(t => state.byId[t.id] = t);
    state.showOrders = r.showOrders || {};
    const [lib, pod, prog, scr] = await Promise.all([
      api('libraries_list').catch(() => ({ libraries: [] })),
      api('podlists_list').catch(() => ({ podlists: [] })),
      api('program_get').catch(() => ({ items: [] })),
      api('scripts_list').catch(() => ({ scripts: [] }))
    ]);
    state.libraries = lib.libraries || [];
    state.podlists = pod.podlists || [];
    state.program = prog.items || [];
    state.scripts = scr.scripts || [];
    state.loaded = true;
  }

  /* ---------- 番組表（みんなのラジオ局の放送順） ---------- */
  /** 「名前：セリフ」形式の台本をブロックに分ける（みんなのラジオ局と同じ規則） */
  function parseScript(text) {
    const blocks = [];
    let cur = [];
    const push = () => { if (cur.length) blocks.push({ lines: cur.slice(0, 60) }); cur = []; };
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach(raw => {
      const line = raw.trim();
      if (!line) return;
      if (/^([-ー―─=＝]\s*){3,}$/.test(line)) { push(); return; }
      if (/^(#|＃|\/\/)/.test(line)) return;
      const m = line.match(/^【([^】]{1,20})】\s*[：:]?\s*(.+)$/) || line.match(/^([^：:\s「『（(]{1,20})\s*[：:]\s*(.+)$/);
      if (m) cur.push({ speaker: m[1].trim(), text: m[2].trim() });
      else if (cur.length) cur[cur.length - 1].text += line;
    });
    push();
    return blocks;
  }
  /** 番組表 → 流す順番の一覧（曲・エピソードはそのまま、掛け合いはブロックごとのトーク） */
  function programItems() {
    const out = [];
    state.program.forEach(it => {
      if (it.t === 's') { const t = state.byId[it.id]; if (t) out.push(t); return; }   // 聴けない曲は飛ばす
      if (it.t !== 'k') return;
      const si = state.scripts.findIndex(s => s.id === it.sid);
      if (si < 0) return;
      const sc = state.scripts[si];
      const bs = parseScript(sc.text);
      (it.b < 0 ? bs.map((_, i) => i) : (bs[it.b] ? [it.b] : [])).forEach(bi => {
        const b = bs[bi];
        const cast = {};
        b.lines.forEach(l => { cast[l.speaker] = (sc.cast || {})[l.speaker]; });
        out.push({
          id: `k:${sc.id}:${bi}`, kind: 'talk', source: 'talk',
          title: `掛${si + 1}-${bi + 1} ${sc.title}`,
          artist: [...new Set(b.lines.map(l => l.speaker))].join(' × '),
          description: b.lines.map(l => l.text).join(' '),
          lines: b.lines, cast
        });
      });
    });
    return out;
  }

  function sources() {
    const out = [
      { key: 'songs', label: '🎵 曲（すべて）' },
      { key: 'pods', label: '🎙 ポッドキャスト（すべて）' }
    ];
    if (state.program.length) out.unshift({ key: 'program', label: `📋 番組表（みんなのラジオ局の放送順・${state.program.length}件）` });
    const shows = [...new Set(state.tracks.filter(t => t.kind === 'podcast' && t.showName).map(t => t.showName))];
    shows.forEach(s => out.push({ key: 'show:' + s, label: '🎙 番組：' + s }));
    state.libraries.forEach(l => out.push({ key: 'lib:' + l.id, label: `📚 ライブラリ：${l.name}（${l.trackIds.length}）` }));
    state.podlists.forEach(l => out.push({ key: 'pl:' + l.id, label: `📋 再生リスト：${l.name}（${l.trackIds.length}）` }));
    return out;
  }
  function itemsFor(key) {
    const pick = ids => ids.map(id => state.byId[id]).filter(Boolean);
    if (key === 'program') return programItems();
    if (key === 'songs') return state.tracks.filter(t => t.kind !== 'podcast');
    if (key === 'pods') return state.tracks.filter(t => t.kind === 'podcast');
    if (key.startsWith('show:')) {
      const name = key.slice(5);
      const eps = state.tracks.filter(t => t.kind === 'podcast' && t.showName === name);
      const order = state.showOrders[name] || [];
      const pos = id => { const i = order.indexOf(id); return i < 0 ? 1e9 : i; };
      return eps.slice().sort((a, b) => pos(a.id) - pos(b.id) || a.createdAt - b.createdAt);
    }
    if (key.startsWith('lib:')) { const l = state.libraries.find(x => x.id === key.slice(4)); return l ? pick(l.trackIds) : []; }
    if (key.startsWith('pl:')) { const l = state.podlists.find(x => x.id === key.slice(3)); return l ? pick(l.trackIds) : []; }
    return [];
  }
  function currentList() {
    const q = ($('#minna-q').value || '').trim().toLowerCase();
    const list = itemsFor($('#minna-source').value || 'songs');
    if (!q) return list;
    return list.filter(t => [t.title, t.artist, t.showName, t.description, t.ownerName].join(' ').toLowerCase().includes(q));
  }

  const SRC_LABEL = { drive: '', url: '🔗URL', youtube: '▶YouTube' };
  function renderList() {
    const box = $('#minna-list');
    const list = currentList();
    $('#minna-count').textContent = `${list.length}件`;
    if (!list.length) {
      box.innerHTML = `<div class="empty">${state.tracks.length ? '該当する音声がありません。' : `あなたが聴ける音声がまだありません。${esc(M.NAME)}で登録するか、公開してもらってください。`}</div>`;
      return;
    }
    const isProg = $('#minna-source').value === 'program';
    box.innerHTML = list.map((t, i) => `
      <div class="list-item minna-item ${state.cur && state.cur.id === t.id ? 'now' : ''}">
        <span class="minna-ic">${t.kind === 'podcast' ? '🎙' : t.kind === 'talk' ? '💬' : '🎵'}</span>
        <div class="grow">
          <b>${isProg ? `<small class="hint">${i + 1}.</small> ` : ''}${esc(t.title)}</b>
          <div class="sub2">${t.kind === 'talk' ? `掛け合いトーク · ${esc(t.artist)}` : `${esc(t.kind === 'podcast' ? (t.showName || 'ポッドキャスト') : (t.artist || ''))}${t.aiGenerated ? ' · 🤖AI' : ''}${SRC_LABEL[t.source] ? ' · ' + SRC_LABEL[t.source] : ''} · ${esc(t.ownerName || '')}`}</div>
        </div>
        <button class="btn sm primary" data-mplay="${i}" title="ここから流す">▶</button>
        <button class="btn sm" data-mq="${i}" title="再生リストの最後に追加">＋</button>
      </div>`).join('');
    $$('[data-mplay]', box).forEach(b => b.onclick = () => startList(list, Number(b.dataset.mplay)));
    $$('[data-mq]', box).forEach(b => b.onclick = () => enqueue(list[Number(b.dataset.mq)]));
  }

  function startList(list, from, shuffle) {
    let q = list.slice();
    if (shuffle) {
      for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; }
      from = 0;
    }
    if (!q.length) return toast('流せる音声がありません', 'err');
    state.queue = q;
    shuffled = !!shuffle; failRun = 0;
    closeDlg();
    playIndex(from || 0);
  }
  function enqueue(t) {
    state.queue.push(t);
    toast(`＋「${t.title}」を再生リストに追加しました（${state.queue.length}件目）`, 'ok');
    if (!state.playing) playIndex(state.queue.length - 1); else renderNow();
  }

  /* =========================================================
   * ダイアログ
   * ========================================================= */
  function openDlg() {
    const d = $('#dlg-minna');
    if (!d.open) d.showModal();
    refreshDlg();
  }
  function closeDlg() { const d = $('#dlg-minna'); if (d && d.open) d.close(); }

  async function refreshDlg(force) {
    const sess = loadSession();
    const logged = !!(sess && sess.token);
    $('#minna-login').hidden = logged;
    $('#minna-main').hidden = !logged;
    renderLoginState();
    if (!logged) return;
    $('#minna-who').textContent = (sess.user && sess.user.nickname) || '';
    if (state.loaded && !force) { fillSources(); renderList(); return; }
    $('#minna-list').innerHTML = '<div class="empty">読み込み中…</div>';
    try {
      await loadAll();
      fillSources(); renderList();
    } catch (e) { showApiErr(e); }
  }
  function fillSources() {
    const sel = $('#minna-source'), prev = sel.value;
    const list = sources();
    sel.innerHTML = list.map(s => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join('');
    if (list.some(s => s.key === prev)) sel.value = prev;
    else if (!fillSources.done && list.some(s => s.key === 'program')) sel.value = 'program';   // 最初は番組表を表示
    fillSources.done = true;
  }
  function showApiErr(e) {
    const box = $('#minna-list');
    if (e.code === 'AUTH') { refreshDlg(); toast(e.message, 'err'); return; }
    if (e.code === 'TERMS' || e.code === 'MUST_CHANGE') {
      box.innerHTML = `<div class="empty">⚠ ${esc(e.message)}<br><a class="link" href="${esc(M.APP_URL)}" target="_blank" rel="noopener">${esc(M.NAME)}を開いて手続きする</a>（終わったら「🔄 再読み込み」）</div>`;
      return;
    }
    box.innerHTML = `<div class="empty">❌ ${esc(e.message)}</div>`;
  }
  function renderLoginState() {
    const el = $('#minna-login-state'); if (!el) return;
    const sess = loadSession();
    el.textContent = sess && sess.token ? (state.cur ? '' : `👤 ${(sess.user && sess.user.nickname) || 'ログイン中'}`) : '未ログイン';
  }

  function bind() {
    // スタジオの操作バー
    $('#btn-minna-open').onclick = openDlg;
    $('#minna-btn-play').onclick = () => {
      if (state.cur) pauseResume();
      else if (state.queue.length) playIndex(Math.max(0, state.idx));
      else openDlg();
    };
    $('#minna-btn-prev').onclick = () => { if (state.queue.length) playIndex(Math.max(0, state.idx - 1)); };
    $('#minna-btn-next').onclick = () => { const n = nextIndex(state.idx); if (n >= 0) playIndex(n); else toast('次の曲はありません（🔁 リピートをONにすると最初に戻ります）'); };
    const rep = $('#minna-btn-repeat');
    const showRep = () => { rep.classList.toggle('primary', !!state.opts.repeat); rep.setAttribute('aria-pressed', state.opts.repeat ? 'true' : 'false'); rep.title = state.opts.repeat ? '🔁 リピート ON：最後まで流したら最初から繰り返します（押すとOFF）' : '🔁 リピート OFF：最後まで流したら止まります（押すとON）'; const c = $('#minna-opt-repeat'); if (c) c.checked = !!state.opts.repeat; };
    rep.onclick = () => { state.opts.repeat = !state.opts.repeat; try { localStorage.setItem(OPTS_KEY, JSON.stringify(state.opts)); } catch (e) {} showRep(); toast(state.opts.repeat ? '🔁 リピート ON：最後まで流したら最初から繰り返します' : '🔁 リピート OFF', 'ok'); };
    $('#minna-btn-stop').onclick = () => stop();
    const vol = $('#minna-vol');
    vol.value = Math.round(state.volume * 100);
    vol.oninput = () => { state.volume = Number(vol.value) / 100; applyVolume(); };

    // ダイアログ
    $('#minna-form-login').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target.elements;
      const btn = $('#minna-btn-login'); btn.disabled = true; btn.textContent = 'ログイン中…';
      try {
        const r = await api('login', { email: f.email.value, password: f.password.value });
        saveSession({ token: r.token, user: r.user });
        f.password.value = '';
        state.loaded = false;
        toast(`${M.NAME}にログインしました`, 'ok');
        if (r.user && (r.user.mustChange || r.user.needsAgree)) toast(`${M.NAME}で${r.user.mustChange ? 'パスワード変更' : '注意書きへの同意'}が必要です`, 'err');
        refreshDlg(true);
      } catch (err) { toast(err.message, 'err'); }
      finally { btn.disabled = false; btn.textContent = 'ログイン'; }
    });
    $('#minna-btn-logout').onclick = async () => {
      if (!confirm(`${M.NAME}からログアウトしますか？\n（${M.NAME}のサイトでもログアウトされます）`)) return;
      try { await api('logout'); } catch (e) {}
      saveSession(null); stop(true); state.queue = []; state.tracks = []; state.loaded = false;
      renderNow(); refreshDlg();
    };
    $('#minna-btn-reload').onclick = () => refreshDlg(true);
    $('#minna-source').onchange = renderList;
    $('#minna-q').oninput = renderList;
    $('#minna-btn-all').onclick = () => startList(currentList(), 0);
    $('#minna-btn-shuffle').onclick = () => startList(currentList(), 0, true);
    [['hold', '#minna-opt-hold'], ['holdPod', '#minna-opt-holdpod'], ['duck', '#minna-opt-duck'], ['notify', '#minna-opt-notify'], ['autonext', '#minna-opt-autonext'], ['repeat', '#minna-opt-repeat']].forEach(([k, sel]) => {
      const el = $(sel);
      el.checked = !!state.opts[k];
      el.onchange = () => {
        state.opts[k] = el.checked;
        try { localStorage.setItem(OPTS_KEY, JSON.stringify(state.opts)); } catch (e) {}
        setHold(); applyVolume(); showRep();
      };
    });
    showRep();
    $$('.minna-app-link').forEach(a => a.href = M.APP_URL);
    renderLoginState();
    renderNow();
  }

  /* =========================================================
   * 聴いている人：「🎧 一緒に聴く」
   *  字幕にはタイトルと曲IDだけを載せ、音声は聴く人自身のアカウントで取得
   *  （みんなのラジオ局で、その人に公開されている曲だけが再生できます）
   * ========================================================= */
  async function listenAlong(meta) {
    const sess = loadSession();
    if (!sess || !sess.token) { toast(`一緒に聴くには${M.NAME}へのログインが必要です`); openDlg(); return; }
    try {
      if (!state.loaded || !state.byId[meta.trackId]) await loadAll();
      const t = state.byId[meta.trackId];
      if (!t) return toast(`この曲は${M.NAME}であなたに公開されていません。主催者が ON AIR 中なら「🎧 ラジオの音声を聴く」で一緒に聴けます`, 'err');
      state.queue = [t];
      await playIndex(0);
    } catch (e) {
      if (e.code === 'TERMS' || e.code === 'MUST_CHANGE') toast(`${e.message}（${M.NAME}を開いて手続きしてください）`, 'err');
      else toast(e.message, 'err');
    }
  }

  window.Minna = {
    name: M.NAME,
    init(hooks) { state.hooks = Object.assign({}, hooks || {}); bind(); },
    open: openDlg,
    stop: () => { stop(true); state.queue = []; state.idx = -1; renderNow(); },
    listenAlong,
    get playing() { return state.playing; }
  };
})();
