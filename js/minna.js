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
    loaded: false,
    queue: [], idx: -1,
    playing: false, paused: false,
    cur: null,          // 再生中の曲
    route: '',          // 'graph'（録音に入る）/ 'plain'（スピーカーのみ）/ 'yt'
    tts: false,
    volume: M.VOLUME,
    opts: Object.assign({ hold: true, holdPod: true, duck: true, notify: true, autonext: true }, (() => {
      try { return JSON.parse(localStorage.getItem(OPTS_KEY) || '{}'); } catch (e) { return {}; }
    })())
  };
  const urlCache = new Map();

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
      gain.connect(A.recDest);   // 録音アーカイブへ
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
    const isPod = !!(state.cur && state.cur.kind === 'podcast');
    const want = isPod ? state.opts.holdPod : state.opts.hold;
    const on = !!(want && state.playing && !state.paused);
    const key = isPod ? 'pod' : 'song';
    setHold.told = setHold.told || {};
    if (on && !mic.musicHold && mic.running && !setHold.told[key]) {
      setHold.told[key] = true;
      toast(isPod
        ? '🎙 ポッドキャストの間はマイクの聞き取り（翻訳）を止めています。話すときは ⏸ で一時停止してください'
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
  /** 次の Drive 曲を先読み（曲間の待ち時間を減らす） */
  function prefetchNext() {
    const n = state.queue[state.idx + 1];
    if (n && n.source === 'drive' && n.fileId && !urlCache.has(n.fileId)) driveUrl(n.fileId).catch(() => {});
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
      } else if (t.source === 'url') {
        await ensureGraph();
        state.route = await playExternal(t.url, seq);
      } else {
        throw new Error('再生できない形式です');
      }
      if (seq !== playSeq) return;
      applyVolume(); setHold(); renderNow(); prefetchNext();
      if (state.route !== 'graph') toast(state.route === 'yt' ? '▶ YouTubeで再生中（録音アーカイブには入りません）' : '▶ 再生中（このURLは録音アーカイブに入りません）');
      if (state.hooks.onTrackStart) state.hooks.onTrackStart(t, { notify: state.opts.notify });
    } catch (e) {
      if (seq !== playSeq) return;
      console.warn('[minna] 再生失敗', e);
      toast(`「${t.title}」を再生できませんでした：${e.message || e}`, 'err');
      if (state.opts.autonext && i + 1 < state.queue.length) setTimeout(() => { if (seq === playSeq) playIndex(i + 1); }, 800);
      else stop(true);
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
            if (state.opts.autonext && i + 1 < state.queue.length) playIndex(i + 1); else stop(true);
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
    if (state.opts.autonext && state.idx + 1 < state.queue.length) playIndex(state.idx + 1);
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
    $('#minna-now-icon').textContent = t.kind === 'podcast' ? '🎙' : '🎵';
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
    const [lib, pod] = await Promise.all([
      api('libraries_list').catch(() => ({ libraries: [] })),
      api('podlists_list').catch(() => ({ podlists: [] }))
    ]);
    state.libraries = lib.libraries || [];
    state.podlists = pod.podlists || [];
    state.loaded = true;
  }

  function sources() {
    const out = [
      { key: 'songs', label: '🎵 曲（すべて）' },
      { key: 'pods', label: '🎙 ポッドキャスト（すべて）' }
    ];
    const shows = [...new Set(state.tracks.filter(t => t.kind === 'podcast' && t.showName).map(t => t.showName))];
    shows.forEach(s => out.push({ key: 'show:' + s, label: '🎙 番組：' + s }));
    state.libraries.forEach(l => out.push({ key: 'lib:' + l.id, label: `📚 ライブラリ：${l.name}（${l.trackIds.length}）` }));
    state.podlists.forEach(l => out.push({ key: 'pl:' + l.id, label: `📋 再生リスト：${l.name}（${l.trackIds.length}）` }));
    return out;
  }
  function itemsFor(key) {
    const pick = ids => ids.map(id => state.byId[id]).filter(Boolean);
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
    box.innerHTML = list.map((t, i) => `
      <div class="list-item minna-item ${state.cur && state.cur.id === t.id ? 'now' : ''}">
        <span class="minna-ic">${t.kind === 'podcast' ? '🎙' : '🎵'}</span>
        <div class="grow">
          <b>${esc(t.title)}</b>
          <div class="sub2">${esc(t.kind === 'podcast' ? (t.showName || 'ポッドキャスト') : (t.artist || ''))}${t.aiGenerated ? ' · 🤖AI' : ''}${SRC_LABEL[t.source] ? ' · ' + SRC_LABEL[t.source] : ''} · ${esc(t.ownerName || '')}</div>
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
    $('#minna-btn-next').onclick = () => { if (state.idx + 1 < state.queue.length) playIndex(state.idx + 1); else toast('次の曲はありません'); };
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
    [['hold', '#minna-opt-hold'], ['holdPod', '#minna-opt-holdpod'], ['duck', '#minna-opt-duck'], ['notify', '#minna-opt-notify'], ['autonext', '#minna-opt-autonext']].forEach(([k, sel]) => {
      const el = $(sel);
      el.checked = !!state.opts[k];
      el.onchange = () => {
        state.opts[k] = el.checked;
        try { localStorage.setItem(OPTS_KEY, JSON.stringify(state.opts)); } catch (e) {}
        setHold(); applyVolume();
      };
    });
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
