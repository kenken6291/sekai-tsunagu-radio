/**
 * app.js — 画面制御（認証 / ホーム / スタジオ / 公開設定 / 共有 / アーカイブ / 設定 / ガイド）
 * v1.2.0 みんなのラジオ局の音声を流す（js/minna.js と連携：曲名の字幕・🎧 一緒に聴く）
 * v1.3.0 音声配信（主催者の音声を多くの人へ）・🎧 ラジオの音声を聴く・一般公開（?listen=番組ID はログイン不要）
 * v1.5.0 SNS共有（Facebook / X / Threads / Instagram / Bluesky / LinkedIn / メール / SMS）・聴く画面からもシェア
 * v1.4.0 YouTube Live 併用（番組にライブURLを登録→聴く画面に埋め込み）・OBS用画面（?listen=番組ID&obs=1）
 * v1.7.0 みんなのラジオ局の番組表（曲・ポッドキャスト・掛け合い）の順番で流す（js/minna.js）
 * v1.8.0 背景映像（bgv.html v1.1.0）に実写風の動画シーン6つを追加（Gemini/Veo の mp4 を assets/bgv/ に置く）
 * v1.9.0 みんなのラジオ局の番組表・再生リストを最後まで流したら、最初から再スタートして繰り返す（🔁 リピート）
 * v1.10.0 雑音対策（js/audio.js）：音割れ防止のリミッター・配信音質アップ（モノラル48kbps）・区切りの境目のプツッ音をなくす
 * v1.11.0 背景映像（bgv.html v1.2.0）の右下に「せかいつなぐラジオ（World Connect Radio）」と QR コード（assets/qr.png）を表示
 * v1.11.1 背景映像（bgv.html v1.2.1）の動画が止まることがある不具合を修正（ウィンドウが隠れても止まらない／止まったら自動で再生し直す）
 * v1.12.0 背景映像（bgv.html v1.3.0）の左上に「いま流れている曲・エピソードの題名」を表示（同じブラウザなら即時、別のPC・OBSは ?room=番組ID で字幕から読む）
 * v1.13.0 背景映像（bgv.html v1.4.0）：レコード・焚き火・夕焼けの湖・雨の夜の窓・月夜の海・オーロラも Gemini の動画で流せるようにした
 * v1.12.2 背景映像（bgv.html v1.3.2）の「動画を読み込み中…」の表示をやめた
 * v1.12.1 背景映像（bgv.html v1.3.1）の動画が黒いまま映らないことがある不具合を修正（動画を丸ごと読み込んでから流す）
 */
(function () {
  const C = window.APP_CONFIG;
  const { Mic, Player, Recorder, LiveSession, Streamer, StreamPlayer, blobToB64, b64ToBytes } = window.AudioKit;
  const VIS_LABEL = { private: '🔒 非公開', limited: '👥 限定公開', public: '🌐 一般公開' };
  const CLIENT_ID = (() => {
    let c = ''; try { c = localStorage.getItem('stradio_cid') || ''; } catch (e) {}
    if (!c) { c = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); try { localStorage.setItem('stradio_cid', c); } catch (e) {} }
    return c;
  })();
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const VOICES = ['Kore', 'Puck', 'Charon', 'Aoede', 'Fenrir', 'Leda', 'Orus', 'Zephyr', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Achernar', 'Gacrux', 'Sulafat', 'Vindemiatrix'];

  const state = {
    user: null,
    room: null,
    lines: [],
    seen: new Set(),
    since: 0,
    pollTimer: 0,
    mic: new Mic(),
    live: null,
    busy: 0,
    trCache: {},
    recTimer: 0,
    // 音声配信（主催者）
    upQ: [], upBusy: false, streamErr: 0, listeners: 0,
    // 音声を聴く（リスナー）
    listening: false, sp: null, after: -1, epoch: '', ttsBefore: null, polling: false
  };
  Player.mic = state.mic;

  /* =========================================================
   * 共通UI
   * ========================================================= */
  let toastTimer;
  function toast(msg, type) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'toast ' + (type || ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, type === 'err' ? 6000 : 3200);
  }
  function loading(on, text) { $('#loading').hidden = !on; if (text) $('#loading-text').textContent = text; }
  async function run(fn, text) {
    loading(true, text || '処理中…');
    try { return await fn(); }
    catch (e) { handleErr(e); }
    finally { loading(false); }
  }
  function handleErr(e) {
    console.error(e);
    if (e.code === 'SESSION') { Gas.setToken(''); showView('auth'); }
    if (e.code === 'MUST_CHANGE') { showView('change'); }
    toast(e.message || String(e), 'err');
  }
  function showView(name) {
    $$('.view').forEach(v => v.hidden = v.id !== 'view-' + name);
    $('#btn-logout').hidden = !(name === 'home' || name === 'room' || name === 'change');
    window.scrollTo(0, 0);
  }
  function openDlg(id) { const d = $(id); if (!d.open) d.showModal(); }
  function closeDlg(id) { const d = $(id); if (d.open) d.close(); }

  function fillCountry(sel, val) {
    sel.innerHTML = Object.entries(C.COUNTRIES).map(([k, v]) => `<option value="${k}">${v.flag} ${esc(v.name)}</option>`).join('');
    if (val) sel.value = val;
  }
  function fillLang(sel, val) {
    sel.innerHTML = Object.entries(C.LANGS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    if (val) sel.value = val;
  }
  function langChecks(box, selected) {
    box.innerHTML = Object.entries(C.LANGS).map(([k, v]) =>
      `<label><input type="checkbox" value="${k}" ${selected.includes(k) ? 'checked' : ''}> ${esc(v)}</label>`).join('');
  }
  const checkedLangs = box => $$('input:checked', box).map(i => i.value);
  const flag = c => (C.COUNTRIES[c] || {}).flag || '🏳';
  const cname = c => (C.COUNTRIES[c] || {}).name || c || '';

  /** パスワード表示/非表示ボタンを全パスワード欄に付与 */
  function attachEyes(root = document) {
    $$('.pw-wrap', root).forEach(w => {
      if ($('.pw-eye', w)) return;
      const input = $('input', w);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pw-eye'; b.textContent = '👁'; b.setAttribute('aria-label', 'パスワードを表示');
      b.addEventListener('click', () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        b.textContent = show ? '🙈' : '👁';
        b.setAttribute('aria-label', show ? 'パスワードを隠す' : 'パスワードを表示');
      });
      w.appendChild(b);
    });
  }

  /* =========================================================
   * 起動
   * ========================================================= */
  async function boot() {
    $('#app-version').textContent = C.VERSION;
    $('#footer-version').textContent = C.VERSION;
    document.title = C.APP_NAME + ' ' + C.VERSION;
    attachEyes();
    fillCountry($('#reg-country'), 'JP'); fillLang($('#reg-lang'), 'ja');
    fillCountry($('#me-country')); fillLang($('#me-lang'));
    fillLang($('#my-lang'), Settings.get().myLang);
    fillLang($('#live-target'), 'en');
    langChecks($('#room-langs'), ['ja', 'en']);
    $$('.voice-select').forEach(s => s.innerHTML = VOICES.map(v => `<option>${v}</option>`).join(''));
    window.Background.init();
    bindAll();
    if (window.Minna) window.Minna.init({ toast, mic: state.mic, onTrackStart: announceTrack, onStop: () => nowPlaying(null) });
    updateChips();

    const listenId = new URLSearchParams(location.search).get('listen');
    if (listenId) { loadAssets(); return enterPublicListen(listenId); }   // 一般公開：ログイン不要で聴く
    if (!localStorage.getItem('stradio_guide_noshow')) setTimeout(() => openDlg('#dlg-guide'), 600);
    if (!Settings.get().gasUrl) { showView('auth'); toast('最初に ⚙ 設定 でGASのURLを入力してください'); return; }
    loadAssets();

    if (Gas.token) {
      try {
        const r = await Gas.call('me');
        state.user = r.user;
        if (r.mustChange) return showView('change');
        return enterHome();
      } catch (e) { Gas.setToken(''); }
    }
    showView('auth');
  }

  async function loadAssets() {
    try { const r = await Gas.call('getAssets'); window.Background.setAssets(r.assets); }
    catch (e) { /* 未ログインでも可。失敗時は地球儀 */ }
    window.Background.show([Settings.get().myLang === 'ja' ? 'JP' : 'US']);
  }

  /* =========================================================
   * 認証
   * ========================================================= */
  function bindAuth() {
    $$('#view-auth .tab').forEach(t => t.addEventListener('click', () => {
      $$('#view-auth .tab').forEach(x => x.classList.toggle('active', x === t));
      $('#form-login').hidden = t.dataset.tab !== 'login';
      $('#form-register').hidden = t.dataset.tab !== 'register';
      $('#form-forgot').hidden = true;
    }));
    $('#link-forgot').onclick = () => { $('#form-login').hidden = true; $('#form-forgot').hidden = false; };
    $('#link-back-login').onclick = () => { $('#form-login').hidden = false; $('#form-forgot').hidden = true; };

    // 同意チェック4つ＋必須入力が揃うまで登録ボタンは押せない
    const reg = $('#form-register');
    const agreeNames = ['terms', 'disclaimer', 'selfResponsibility', 'partiesResolve'];
    const updateReg = () => {
      const allAgree = agreeNames.every(n => reg.elements[n].checked);
      $('#btn-register').disabled = !(allAgree && reg.elements.email.value.trim() && reg.elements.nickname.value.trim());
    };
    reg.addEventListener('input', updateReg); reg.addEventListener('change', updateReg);
    $('#reg-country').addEventListener('change', e => { const c = C.COUNTRIES[e.target.value]; if (c) $('#reg-lang').value = c.lang; });

    reg.addEventListener('submit', e => {
      e.preventDefault();
      const f = reg.elements;
      if (!agreeNames.every(n => f[n].checked)) return toast('すべての同意項目にチェックしてください', 'err');
      run(async () => {
        const r = await Gas.call('register', {
          email: f.email.value, nickname: f.nickname.value, country: f.country.value, lang: f.lang.value,
          agree: { terms: f.terms.checked, disclaimer: f.disclaimer.checked, selfResponsibility: f.selfResponsibility.checked, partiesResolve: f.partiesResolve.checked }
        });
        toast(r.message + '（迷惑メールフォルダもご確認ください）', 'ok');
        $('#form-login').elements.email.value = f.email.value;
        reg.reset(); updateReg();
        $$('#view-auth .tab')[0].click();
      }, '登録中…');
    });

    $('#form-login').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target.elements;
      run(async () => {
        const r = await Gas.call('login', { email: f.email.value, password: f.password.value });
        Gas.setToken(r.token); state.user = r.user;
        f.password.value = '';
        if (r.mustChange) { showView('change'); toast('新しいパスワードを設定してください'); }
        else enterHome();
      }, 'ログイン中…');
    });

    $('#form-forgot').addEventListener('submit', e => {
      e.preventDefault();
      run(async () => {
        const r = await Gas.call('forgotPassword', { email: e.target.elements.email.value });
        toast(r.message, 'ok');
        $('#link-back-login').click();
      }, '送信中…');
    });

    $('#form-change').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target.elements;
      if (f.newPassword.value !== f.confirm.value) return toast('確認用パスワードが一致しません', 'err');
      run(async () => {
        const r = await Gas.call('changePassword', { currentPassword: f.currentPassword.value, newPassword: f.newPassword.value });
        state.user = r.user;
        e.target.reset();
        toast('パスワードを変更しました。ようこそ！', 'ok');
        enterHome();
      }, '変更中…');
    });

    $('#btn-logout').onclick = async () => {
      if (!confirm('ログアウトしますか？')) return;
      leaveRoom();
      try { await Gas.call('logout'); } catch (e) {}
      Gas.setToken(''); state.user = null; showView('auth');
    };
  }

  /* =========================================================
   * ホーム
   * ========================================================= */
  async function enterHome() {
    const u = state.user;
    $('#me-nick').textContent = u.nickname;
    $('#me-flag').textContent = flag(u.country);
    $('#me-country').value = u.country || 'JP';
    $('#me-lang').value = u.lang || 'ja';
    if (!Settings.get().myLang || Settings.get().myLang !== u.lang) { Settings.save({ myLang: u.lang || 'ja' }); $('#my-lang').value = u.lang || 'ja'; }
    $('#key-warning').hidden = Settings.hasKey();
    showView('home');
    loadAssets();
    const pending = new URLSearchParams(location.search).get('room') || sessionStorage.getItem('stradio_pending_room');
    if (pending) {
      sessionStorage.removeItem('stradio_pending_room');
      history.replaceState(null, '', location.pathname);
      return openRoom(pending);
    }
    loadRooms();
  }

  async function loadRooms() {
    try {
      const r = await Gas.call('listRooms');
      renderRooms($('#list-owned'), r.owned, '番組はまだありません。上のフォームから作ってみましょう。');
      renderRooms($('#list-shared'), r.shared, '招待されている番組はありません。');
    } catch (e) { handleErr(e); }
  }
  function renderRooms(box, rooms, emptyMsg) {
    if (!rooms.length) { box.innerHTML = `<div class="empty">${emptyMsg}</div>`; return; }
    box.innerHTML = rooms.map(r => `
      <div class="room-item">
        <div>
          <div class="t">${esc(r.title)}</div>
          <div class="m">
            <span class="badge ${esc(r.visibility)}">${VIS_LABEL[r.visibility] || '🔒 非公開'}</span>
            ${r.onAir ? '<span class="badge onair">● ON AIR</span>' : ''}
            ${r.isOwner ? '' : '主催：' + esc(r.ownerNickname) + '　'}${r.langs.map(l => esc(C.LANGS[l] || l)).join('・')}
          </div>
        </div>
        <button class="btn primary sm" data-open="${esc(r.roomId)}">${r.isOwner ? 'スタジオへ' : '視聴・参加'}</button>
      </div>`).join('');
    $$('[data-open]', box).forEach(b => b.onclick = () => openRoom(b.dataset.open));
  }

  function bindHome() {
    $('#form-room').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target.elements;
      const langs = checkedLangs($('#room-langs'));
      if (!langs.length) return toast('翻訳する言語を1つ以上選んでください', 'err');
      run(async () => {
        const r = await Gas.call('createRoom', { title: f.title.value, description: f.description.value, langs, country: state.user.country });
        e.target.reset(); langChecks($('#room-langs'), ['ja', 'en']);
        toast('番組を作成しました（非公開）', 'ok');
        openRoom(r.room.roomId);
      }, '作成中…');
    });
    const saveProfile = () => run(async () => {
      const r = await Gas.call('updateProfile', { country: $('#me-country').value, lang: $('#me-lang').value });
      state.user = r.user; $('#me-flag').textContent = flag(r.user.country);
      Settings.save({ myLang: r.user.lang }); $('#my-lang').value = r.user.lang;
      toast('プロフィールを更新しました', 'ok');
    });
    $('#me-country').onchange = saveProfile;
    $('#me-lang').onchange = saveProfile;
  }

  /* =========================================================
   * スタジオ（ルーム）
   * ========================================================= */
  async function openRoom(roomId) {
    await run(async () => {
      const r = await Gas.call('getRoom', { roomId });
      state.room = r.room;
      state.lines = []; state.seen = new Set(); state.since = Date.now() - 6 * 60 * 60 * 1000;
      $('#subs').innerHTML = '';
      renderRoomHeader();
      $('#host-panel').hidden = !r.room.isOwner;
      $('#btn-manage').hidden = !r.room.isOwner;
      $('#listen-panel').hidden = r.room.isOwner;
      $('.dock', $('#view-room')).classList.toggle('listen-only', r.room.canPost === false);
      $('#stream-auto').checked = Settings.get().streamAuto !== false;
      state.listeners = 0; updateStreamUi(); updateListenUi();
      renderYt($('#yt-room'), r.room.isOwner ? null : r.room, stopListening);
      $('#tts-incoming').checked = Settings.get().ttsIncoming;
      showView('room');
      updateConnections();
      await poll(true);
      startPolling();
    }, '番組を開いています…');
  }

  function renderRoomHeader() {
    const r = state.room;
    $('#room-title').textContent = r.title;
    const v = $('#room-vis');
    v.className = 'badge ' + r.visibility;
    v.textContent = VIS_LABEL[r.visibility] || VIS_LABEL.private;
    $('#room-onair').hidden = !r.onAir;
    const b = $('#btn-onair');
    b.textContent = r.onAir ? '⏹ ON AIR終了' : '🔴 ON AIR開始';
    b.classList.toggle('on', r.onAir);
  }

  function leaveRoom() {
    clearInterval(state.pollTimer); state.pollTimer = 0;
    if (state.live) { state.live.close(); state.live = null; state.mic.liveSink = null; $('#btn-live').textContent = '接続'; }
    state.mic.stop(); updateMicBtn();
    Player.clear();
    if (window.Minna) window.Minna.stop();
    stopStream(); stopListening();
    if (Recorder.active) toast('録音中でした。アーカイブ保存は行われていません', 'err');
    state.room = null;
  }

  function startPolling() {
    clearInterval(state.pollTimer);
    // 音声を聴いている間は、画面を消しても受信を続ける
    state.pollTimer = setInterval(() => { if (!document.hidden || state.listening) poll(false); }, C.POLL_MS);
  }

  async function poll(initial) {
    if (!state.room || state.polling) return;
    state.polling = true;
    try {
      const roomId = state.room.roomId;
      const r = state.listening
        ? await Gas.call('listen', { roomId, since: state.since, after: state.after, epoch: state.epoch, wantAudio: true, clientId: CLIENT_ID })
        : await Gas.call('getLines', { roomId, since: state.since });
      if (!state.room || state.room.roomId !== roomId) return;
      if (state.room.onAir !== r.onAir) { state.room.onAir = r.onAir; renderRoomHeader(); }
      if (state.listening) handleAudio(r);
      r.lines.forEach(l => {
        state.since = Math.max(state.since, l.createdAt);
        if (state.seen.has(l.lineId)) return;
        state.seen.add(l.lineId);
        addLine(l);
        if (!initial && l.userId !== state.user.userId && $('#tts-incoming').checked && !musicMeta(l)) speakLine(l);
      });
      if (r.lines.length) updateConnections();
    } catch (e) {
      if (e.code === 'SESSION' || /権限/.test(e.message)) { clearInterval(state.pollTimer); stopListening(); handleErr(e); }
      else console.warn('poll', e.message);
    } finally { state.polling = false; }
  }

  /* ---------- 音声を聴く（リスナー） ---------- */
  function handleAudio(r) {
    if (!state.sp) return;
    if (r.epoch && r.epoch !== state.epoch) { state.epoch = r.epoch; state.after = -1; }
    (r.segments || []).sort((a, b) => a.seq - b.seq).forEach(seg => {
      if (seg.seq <= state.after) return;
      state.after = seg.seq;
      state.sp.push(seg);
    });
    updateListenUi(r);
  }
  function listenText(r, sp) {
    if (sp && sp.suspended) return '🔇 音が止められています。画面のどこかをタップしてください';
    if (!r) return '受信を始めています…';
    const who = typeof r.listeners === 'number' ? ` · 👂 ${r.listeners}人が聴いています` : '';
    if (r.live) {
      if (sp && sp.silent) return '📭 音声は届いていますが無音です（主催者のマイクがOFF、またはYouTube登録の曲は配信に入りません）' + who;
      if (sp && sp.decodeFailed) return '🔊 放送中（この端末では区切りごとに再生しています）' + who;
      return (sp && sp.buffered > 0.2 ? '🔊 放送中（約15秒遅れ）' : '⏳ 音声を受信中…（最初は10秒ほどかかります）') + who;
    }
    if (r.onAir) return '⏳ ON AIR中ですが、主催者の「📡 音声配信」がOFFです（字幕は届きます）' + who;
    return '💤 いまは放送していません。ON AIRになると自動で流れます' + who;
  }
  function updateListenUi(r) {
    const b = $('#btn-listen'); if (!b) return;
    b.textContent = state.listening ? '⏹ 聴くのをやめる' : '🎧 ラジオの音声を聴く';
    b.classList.toggle('on', state.listening);
    $('#listen-state').textContent = state.listening ? listenText(r, state.sp)
      : (state.room && state.room.onAir ? '● ON AIR中：押すと音声が流れます（約15秒遅れ）' : '押しておくと、ON AIRになったら自動で流れます');
  }
  async function startListening() {
    try {
      state.sp = new StreamPlayer();
      state.sp.setVolume(Number($('#listen-vol').value) / 100);
      await state.sp.start();
    } catch (e) { state.sp = null; return toast('音声を再生できません：' + e.message, 'err'); }
    closeYt($('#yt-room'));
    state.listening = true; state.after = -1; state.epoch = '';
    // 主催者の読み上げは配信の音声に入っているので、二重にならないよう自動読み上げを止める
    state.ttsBefore = $('#tts-incoming').checked;
    $('#tts-incoming').checked = false;
    updateListenUi();
    poll(false);
  }
  function stopListening() {
    if (state.sp) state.sp.stop();
    state.sp = null;
    if (state.listening && state.ttsBefore !== null) $('#tts-incoming').checked = state.ttsBefore;
    state.listening = false; state.ttsBefore = null;
    updateListenUi();
  }

  /* ---------- 音声配信（主催者） ---------- */
  async function startStream() {
    if (!state.room || !state.room.isOwner || Streamer.active) return;
    if (!state.room.onAir) {
      const r = await Gas.call('setOnAir', { roomId: state.room.roomId, onAir: true });
      state.room.onAir = r.onAir; renderRoomHeader();
    }
    state.upQ = []; state.streamErr = 0;
    await Streamer.start(seg => queueUpload(seg), C.STREAM_SEG_MS || 6000);
    updateStreamUi();
    toast(state.mic.running ? '📡 音声配信を始めました' : '📡 音声配信を始めました。🎙 マイクONで声も届きます', 'ok');
    if (state.room.visibility === 'private') toast('※「非公開」のため、まだ誰も聴けません。👥 公開設定で限定公開か一般公開にしてください');
  }
  function stopStream() {
    if (!Streamer.active) return;
    Streamer.stop();
    updateStreamUi();
  }
  function queueUpload(seg) {
    if (!state.room) return;
    state.upQ.push(seg);
    if (state.upQ.length > 3) state.upQ.splice(0, state.upQ.length - 3);   // 送信が遅れたら古いものを捨てて追いつく
    pumpUpload();
  }
  async function pumpUpload() {
    if (state.upBusy) return;
    state.upBusy = true;
    while (state.upQ.length && state.room) {
      const seg = state.upQ.shift();
      if (seg.blob.size < 400) continue;   // 中身の無い区切りは送らない
      try {
        const data = await blobToB64(seg.blob);
        const r = await Gas.call('streamPush', { roomId: state.room.roomId, epoch: seg.epoch, seq: seg.seq, mime: seg.mime, durMs: seg.durMs, data });
        state.listeners = r.listeners || 0; state.streamErr = 0;
      } catch (e) {
        state.streamErr++;
        console.warn('streamPush', e.message);
        if (/ON AIR中だけ|作成者だけ|SESSION/.test(e.message + e.code)) { stopStream(); toast('音声配信を止めました：' + e.message, 'err'); break; }
        if (state.streamErr === 3) toast('音声配信の送信に失敗しています（電波・Wi-Fiを確認してください）', 'err');
      }
      updateStreamUi();
    }
    state.upBusy = false;
  }
  function updateStreamUi() {
    const b = $('#btn-stream'); if (!b) return;
    const on = Streamer.active;
    b.textContent = on ? '📡 音声配信中（押すと停止）' : '📡 音声配信 OFF';
    b.classList.toggle('on', on);
    const vis = state.room && state.room.visibility;
    const st = $('#stream-state');
    let warn = false, txt = '';
    if (on) {
      const lv = state.sendLevel;
      const bar = lv < 0 ? '' : ' · 🎚 ' + '▮'.repeat(Math.min(5, Math.ceil(lv * 10))).padEnd(5, '▯');
      txt = `👂 ${state.listeners || 0}人が受信中${bar}${state.streamErr ? ' · ⚠ 送信が不安定' : ''}${vis === 'private' ? ' · ⚠ 非公開のため誰も聴けません' : ''}`;
      if (state.silentSec >= 8) { warn = true; txt += ' · ⚠ 無音が続いています：🎙 マイクON・AIナレーション・音声ファイルの曲で音が入ります（YouTube登録の曲は配信に入りません）'; }
    } else if (state.room && state.room.isOwner && state.room.onAir) {
      warn = true; txt = '⚠ ON AIR中ですが、この画面からは音声を配信していません。聴く人に音を届けるには 📡 を押してください';
    }
    st.textContent = txt;
    st.classList.toggle('warn', warn);
  }
  // 送っている音の大きさを1秒ごとに確認
  setInterval(() => {
    if (!Streamer.active) { state.silentSec = 0; return; }
    const lv = Streamer.level();
    state.sendLevel = lv;
    state.silentSec = lv >= 0 && lv < 0.003 ? (state.silentSec || 0) + 1 : 0;
    updateStreamUi();
  }, 1000);

  function myLang() { return $('#my-lang').value || 'ja'; }

  function lineText(l) {
    const ml = myLang();
    if (l.translations && l.translations[ml]) return l.translations[ml];
    if (l.srcLang === ml) return l.srcText;
    if (state.trCache[l.lineId]) return state.trCache[l.lineId];
    return null;
  }

  /** みんなのラジオ局の曲のお知らせ行なら {trackId,title,kind} を返す */
  function musicMeta(l) {
    const raw = l && l.translations && l.translations._music;
    if (!raw) return null;
    try { const m = typeof raw === 'string' ? JSON.parse(raw.replace(/^'/, '')) : raw; return m && m.trackId ? m : null; } catch (e) { return null; }
  }

  function addMusicLine(l, m, el) {
    el.className = 'sub music ' + (l.userId === state.user.userId ? 'mine' : '');
    el.dataset.id = l.lineId;
    const time = new Date(l.createdAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    const mine = l.userId === state.user.userId;
    el.innerHTML = `
      <div class="who">📻 ${esc((window.Minna && window.Minna.name) || 'みんなのラジオ局')} · ${esc(l.nickname)} · ${time}</div>
      <div class="tr">${esc(l.srcText)}</div>
      ${mine ? '' : `<div class="along"><button class="btn sm accent" type="button">${m.youtubeId ? '▶ YouTubeで一緒に聴く' : '🎧 一緒に聴く'}</button></div>`}`;
    if (!mine) $('.along button', el).onclick = () => musicAction(m, l, el);
    $('#subs').appendChild(el);
    $('#subs').scrollTop = $('#subs').scrollHeight;
  }

  /**
   * 「一緒に聴く」
   *  YouTube の曲 → その場で YouTube を埋め込み再生（曲の始まりからの経過時間に合わせる）
   *  それ以外 → 主催者の音声配信に曲が入っているので「ラジオの音声」を聴く
   *  （ON AIRでない時だけ、みんなのラジオ局の自分のアカウントで再生を試す）
   */
  function musicAction(m, l, box) {
    if (m.youtubeId) return toggleLineYt(box, m, l.createdAt);
    if (state.listening) return toast('🔊 この曲はラジオの音声で流れています（約15秒遅れ）');
    if (state.room && state.room.onAir) { startListening(); toast('🎧 ラジオの音声を聴き始めました。曲も一緒に流れます', 'ok'); return; }
    if (window.Minna) window.Minna.listenAlong(m);
  }
  function toggleLineYt(box, m, startedAt) {
    let f = $('.yt-frame', box);
    if (f) { f.remove(); return; }
    const sec = Math.max(0, Math.round((Date.now() - Number(startedAt || Date.now())) / 1000));
    f = document.createElement('div');
    f.className = 'yt-frame';
    f.innerHTML = `<iframe src="https://www.youtube.com/embed/${encodeURIComponent(m.youtubeId)}?autoplay=1&playsinline=1&rel=0${sec > 3 && sec < 3600 ? '&start=' + sec : ''}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen title="${esc(m.title)}"></iframe>`;
    box.appendChild(f);
  }

  /** 曲が始まったら番組の字幕でお知らせ（主催者のみ・設定でON） */
  /**
   * 背景映像（bgv.html）の左上に「いま流れている題名」を出すための知らせ
   * 同じブラウザで開いた bgv.html へ即時に届ける（別のPC・OBSのブラウザソースは GAS の字幕から読む）
   */
  function nowPlaying(t) {
    const text = !t ? '' : t.kind === 'podcast'
      ? (t.showName ? t.showName + '「' + t.title + '」' : t.title)
      : t.title + (t.artist ? ' / ' + t.artist : '');
    const msg = { text, kind: t ? t.kind : '', ts: Date.now() };
    try { localStorage.setItem('stradio_nowplaying', JSON.stringify(msg)); } catch (e) {}
    try { const bc = new BroadcastChannel('stradio_nowplaying'); bc.postMessage(msg); bc.close(); } catch (e) {}
  }

  async function announceTrack(t, o) {
    nowPlaying(t);
    if (t.source === 'youtube' && Streamer.active) toast('⚠ YouTube登録の曲は音声配信に入りません。聴く人には「▶ YouTubeで一緒に聴く」が出ます（配信にも入れたい曲は、みんなのラジオ局で音声ファイルとして登録してください）', 'err');
    if (!state.room || !state.room.isOwner || !o.notify) return;
    const text = t.kind === 'podcast'
      ? `🎙 いま流れているエピソード：${t.showName ? t.showName + '「' + t.title + '」' : t.title}`
      : `🎵 いま流れている曲：${t.title}${t.artist ? ' / ' + t.artist : ''}`;
    try {
      const res = await Gas.call('postLine', {
        roomId: state.room.roomId, srcLang: myLang(), srcText: text, kind: 'music',
        // YouTube の曲は配信の音声に入らないため、動画IDも載せて聴く人が直接再生できるようにする（YouTube上で公開されている動画）
        translations: { _music: JSON.stringify(Object.assign({ trackId: t.id, title: t.title, kind: t.kind }, t.source === 'youtube' && t.youtubeId ? { youtubeId: t.youtubeId } : {})) }
      });
      state.seen.add(res.line.lineId);
      addLine(res.line);
    } catch (e) { console.warn('曲名のお知らせに失敗', e.message); }
  }

  function addLine(l, pendingEl) {
    state.lines.push(l);
    const m = musicMeta(l);
    if (m) return addMusicLine(l, m, pendingEl || document.createElement('div'));
    const el = pendingEl || document.createElement('div');
    el.className = 'sub ' + (l.userId === state.user.userId ? 'mine ' : '') + (l.kind || 'speech');
    el.dataset.id = l.lineId;
    const t = lineText(l);
    const time = new Date(l.createdAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    const who = l.kind === 'narration' ? '🎤 ナレーション' : l.kind === 'ai' ? '🤖 AI' : esc(l.nickname);
    el.innerHTML = `
      <div class="who">${flag(l.country)} ${who} · ${time} <button class="replay" title="読み上げ">🔊</button></div>
      <div class="tr">${esc(t || l.srcText)}</div>
      ${t && t !== l.srcText ? `<div class="src">${esc(C.LANGS[l.srcLang] || l.srcLang)}：${esc(l.srcText)}</div>` : ''}`;
    $('.replay', el).onclick = () => speakLine(l, true);
    if (!pendingEl) $('#subs').appendChild(el);
    $('#subs').scrollTop = $('#subs').scrollHeight;
    // 自分の言語の訳が無ければ（キーがあれば）補完
    if (!t && l.srcLang !== myLang() && Settings.hasKey()) {
      Gemini.translateText(l.srcText, l.srcLang, [myLang()]).then(tr => {
        const v = tr[myLang()]; if (!v) return;
        state.trCache[l.lineId] = v;
        $('.tr', el).textContent = v;
        if (!$('.src', el)) el.insertAdjacentHTML('beforeend', `<div class="src">${esc(C.LANGS[l.srcLang] || l.srcLang)}：${esc(l.srcText)}</div>`);
      }).catch(() => {});
    }
  }

  function pendingBubble(text) {
    const el = document.createElement('div');
    el.className = 'sub mine pending';
    el.innerHTML = `<div class="who">${flag(state.user.country)} ${esc(state.user.nickname)}</div><div class="tr">${esc(text)}</div>`;
    $('#subs').appendChild(el); $('#subs').scrollTop = $('#subs').scrollHeight;
    return el;
  }

  /** 1行を読み上げ（Gemini TTS → 失敗/キー無しはブラウザ音声） */
  async function speakLine(l, manual) {
    let text = lineText(l);
    const ml = myLang();
    if (!text && l.srcLang !== ml && Settings.hasKey()) {
      try { const tr = await Gemini.translateText(l.srcText, l.srcLang, [ml]); text = tr[ml]; state.trCache[l.lineId] = text; } catch (e) {}
    }
    if (!text) { text = l.srcText; }
    const voice = l.kind === 'narration' ? Settings.get().narratorVoice : Settings.get().ttsVoice;
    const lang = lineText(l) ? ml : l.srcLang;
    if (Settings.hasKey()) {
      try { const pcm = await Gemini.tts(text, voice); if (pcm) return Player.enqueue({ pcm }); }
      catch (e) { console.warn('TTS失敗→ブラウザ音声', e.message); if (manual) toast('Gemini TTSに失敗したためブラウザ音声で再生します'); }
    }
    Player.enqueue({ text: Gemini.sanitizeSpeech(text), lang });
  }

  function updateConnections() {
    const cs = [];
    if (state.user) cs.push(state.user.country);
    if (state.room && state.room.country) cs.push(state.room.country);
    state.lines.slice(-50).forEach(l => l.country && cs.push(l.country));
    const uniq = [...new Set(cs.filter(Boolean))];
    $('#room-conn').textContent = uniq.map(c => flag(c) + cname(c)).join(' ↔ ') || '🌏';
    window.Background.show(uniq);
  }

  function contextText(n = 4) {
    return state.lines.filter(l => !musicMeta(l)).slice(-n).map(l => `${l.nickname}: ${l.srcText}`).join('\n');
  }
  function transcriptText() {
    return state.lines.map(l => {
      const t = new Date(l.createdAt).toLocaleTimeString('ja-JP');
      if (musicMeta(l)) return `[${t}] ${l.srcText}`;
      const tr = Object.entries(l.translations || {}).filter(([k]) => k[0] !== '_').map(([k, v]) => `  [${k}] ${v}`).join('\n');
      return `[${t}] ${l.nickname}(${l.srcLang}): ${l.srcText}${tr ? '\n' + tr : ''}`;
    }).join('\n');
  }

  /* ---------- マイク・VAD ---------- */
  function updateMicBtn() {
    const b = $('#btn-mic');
    b.textContent = state.mic.running ? '⏹ マイクOFF' : '🎙 マイクON';
    b.classList.toggle('on', state.mic.running);
    if (!state.mic.running) setVad('マイクはオフです', '');
  }
  function setVad(text, cls) { const e = $('#vad-state'); e.textContent = text; e.className = 'vad-state ' + (cls || ''); }

  state.mic.onLevel = rms => { $('#meter-bar').style.width = Math.min(100, rms * 900) + '%'; };
  state.mic.onState = (s, info) => {
    if (state.busy && s === 'listening') return setVad(`翻訳中…（${state.busy}件）続けて話せます`, 'busy');
    if (state.live) return setVad('🤖 Gemini Live 接続中：そのまま話してください', 'speaking');
    ({
      idle: () => setVad('マイクはオフです'),
      listening: () => setVad(state.mic.mode === 'manual' ? '「▶ 話しはじめ」を押してください' : '🎧 どうぞ話してください'),
      speaking: () => setVad('🗣 聞き取り中…', 'speaking'),
      pause: () => setVad(`… 間を待っています（あと${(info.remain / 1000).toFixed(1)}秒で送信）`, 'pause'),
      recording: () => setVad('⏺ 録音中…話し終えたら「📤 今すぐ送信」', 'speaking')
    }[s] || (() => {}))();
  };
  state.mic.onSegment = (wav, ms) => handleSegment(wav, ms);

  async function handleSegment(wav) {
    if (!state.room) return;
    if (!Settings.hasKey()) return toast('サーバーにGemini APIキーが未登録のため翻訳できません（管理者に連絡してください）', 'err');
    state.busy++;
    setVad(`翻訳中…（${state.busy}件）続けて話せます`, 'busy');
    const bubble = pendingBubble('🔄 聞き取り・翻訳中…');
    try {
      const targets = [...new Set(state.room.langs.filter(Boolean))];
      const r = await Gemini.transcribeAndTranslate(wav, myLang(), targets, contextText());
      if (!r.transcript) { bubble.remove(); toast('音声を聞き取れませんでした。もう一度お話しください'); return; }
      delete r.translations[r.lang];
      const res = await Gas.call('postLine', { roomId: state.room.roomId, srcLang: r.lang || myLang(), srcText: r.transcript, translations: r.translations, kind: 'speech' });
      state.seen.add(res.line.lineId);
      bubble.classList.remove('pending');
      addLine(res.line, bubble);
      updateConnections();
    } catch (e) {
      bubble.remove(); handleErr(e);
    } finally {
      state.busy--;
      if (!state.busy) state.mic.onState(state.mic.state, {});
    }
  }

  function bindStudio() {
    $('#btn-back').onclick = () => { leaveRoom(); enterHome(); };
    $('#btn-mic').onclick = async () => {
      try {
        if (state.mic.running) state.mic.stop(); else await state.mic.start();
      } catch (e) { toast('マイクを使えません：ブラウザのマイク許可を確認してください（' + e.message + '）', 'err'); }
      updateMicBtn();
    };
    $('#mic-mode').onchange = e => {
      state.mic.setMode(e.target.value);
      $('#btn-rec-start').hidden = e.target.value !== 'manual';
    };
    $('#btn-rec-start').onclick = () => { if (!state.mic.running) return toast('先にマイクをONにしてください'); state.mic.manualStart(); };
    $('#btn-send').onclick = () => state.mic.forceSend();
    $('#btn-cancel').onclick = () => { state.mic.cancel(); toast('取り消しました'); };
    $('#my-lang').onchange = e => Settings.save({ myLang: e.target.value });
    const sl = $('#silence');
    sl.value = Settings.get().vad.silenceMs;
    $('#silence-val').textContent = (sl.value / 1000).toFixed(1) + '秒';
    sl.oninput = () => {
      $('#silence-val').textContent = (sl.value / 1000).toFixed(1) + '秒';
      Settings.save({ vad: Object.assign({}, Settings.get().vad, { silenceMs: Number(sl.value) }) });
    };
    $('#tts-incoming').onchange = e => Settings.save({ ttsIncoming: e.target.checked });
    $('#btn-share').onclick = () => openShare(state.room);
    $('#btn-manage').onclick = openManage;
    $('#btn-archives').onclick = openArchives;

    // ON AIR
    $('#btn-onair').onclick = () => run(async () => {
      const r = await Gas.call('setOnAir', { roomId: state.room.roomId, onAir: !state.room.onAir });
      state.room.onAir = r.onAir; renderRoomHeader();
      if (!r.onAir) stopStream();
      if (r.onAir && $('#stream-auto').checked) {
        try { await startStream(); } catch (e) { toast('音声配信を開始できません：' + e.message, 'err'); }
      } else if (r.onAir && state.room.visibility === 'private') toast('ON AIR中ですが「非公開」のため、まだ誰にも見えません。👥 公開設定で公開範囲を変えてください');
      else toast(r.onAir ? 'ON AIRを開始しました' : 'ON AIRを終了しました', 'ok');
    });
    $('#btn-stream').onclick = () => {
      if (Streamer.active) { stopStream(); toast('音声配信を止めました（ON AIRは続いています）'); return; }
      run(startStream, '音声配信を準備中…');
    };
    $('#stream-auto').onchange = e => Settings.save({ streamAuto: e.target.checked });
    $('#btn-listen').onclick = () => state.listening ? stopListening() : startListening();
    $('#btn-sound-test').onclick = soundTest;
    $('#listen-vol').oninput = e => { if (state.sp) state.sp.setVolume(Number(e.target.value) / 100); };

    // 録音アーカイブ
    $('#btn-record').onclick = async () => {
      if (!Recorder.active) {
        try {
          await Recorder.start();
          $('#btn-record').textContent = '⏹ 録音停止して保存'; $('#btn-record').classList.add('on');
          const t0 = Date.now(); $('#rec-time').hidden = false;
          state.recTimer = setInterval(() => {
            const s = Math.floor((Date.now() - t0) / 1000);
            $('#rec-time').textContent = `⏺ ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
          }, 500);
          if (!state.mic.running) toast('録音中です。マイクをONにすると声も録音されます');
        } catch (e) { toast('録音を開始できません：' + e.message, 'err'); }
        return;
      }
      clearInterval(state.recTimer); $('#rec-time').hidden = true;
      $('#btn-record').textContent = '⏺ 録音してアーカイブ'; $('#btn-record').classList.remove('on');
      const rec = await Recorder.stop();
      if (!rec || !rec.blob.size) return toast('録音データがありません', 'err');
      if (rec.blob.size > 45 * 1024 * 1024) return toast('録音が大きすぎます（約45MBまで）。短く区切って録音してください', 'err');
      const title = prompt('アーカイブのタイトル', `${state.room.title} ${new Date().toLocaleDateString('ja-JP')}`);
      if (title === null) return toast('保存を中止しました');
      await run(async () => {
        const transcript = transcriptText();
        let summary = '';
        if (Settings.hasKey() && transcript) { try { summary = await Gemini.summarize(transcript.slice(-20000), myLang()); } catch (e) {} }
        const base64 = await blobToB64(rec.blob);
        await Gas.call('uploadArchive', { roomId: state.room.roomId, title, base64, mimeType: rec.mimeType, durationSec: rec.durationSec, transcript, summary });
        toast('Google Driveにアーカイブを保存しました（公開範囲は番組の設定に従います）', 'ok');
      }, 'Google Driveへ保存中…');
    };

    // AIナレーション
    $$('[data-narr]').forEach(b => b.onclick = () => narrate(b.dataset.narr));

    // Gemini Live
    $('#btn-live').onclick = toggleLive;
  }

  async function narrate(kind) {
    if (!Settings.hasKey()) return toast('サーバーにGemini APIキーが未登録のためナレーションを作れません', 'err');
    await run(async () => {
      const cs = [...new Set(state.lines.map(l => l.country).concat([state.user.country]).filter(Boolean))].map(cname).join('、');
      const text = await Gemini.radioScript(kind, { title: state.room.title, lang: myLang(), countries: cs, transcript: transcriptText().slice(-12000) });
      if (!text) throw new Error('ナレーションを生成できませんでした');
      const others = state.room.langs.filter(l => l !== myLang());
      let translations = {};
      if (others.length) { try { translations = await Gemini.translateText(text, myLang(), others); } catch (e) {} }
      const res = await Gas.call('postLine', { roomId: state.room.roomId, srcLang: myLang(), srcText: text, translations, kind: 'narration' });
      state.seen.add(res.line.lineId);
      addLine(res.line);
      speakLine(res.line, true);
    }, 'ナレーション台本を作成中…');
  }

  async function toggleLive() {
    if (state.live) {
      state.live.close(); state.live = null; state.mic.liveSink = null;
      $('#btn-live').textContent = '接続'; toast('Gemini Liveを切断しました');
      state.mic.onState(state.mic.state, {}); return;
    }
    if (!Settings.hasKey()) return toast('サーバーにGemini APIキーが未登録のためLiveに接続できません', 'err');
    const preset = $('#live-preset').value;
    const target = $('#live-target').value;
    const ml = myLang();
    const s = Settings.get();
    const L = l => C.LANGS[l] || l;
    const opts = {
      voice: s.ttsVoice,
      silenceMs: s.vad.silenceMs,
      onStatus: msg => toast(msg),
      onTurn: (inp, out) => postLiveTurn(preset, inp, out, target)
    };
    if (preset === 'translate') {
      opts.model = s.models.liveTranslate;
      opts.translateTo = target;
    } else if (preset === 'interpreter') {
      opts.model = s.models.live;
      opts.system = `あなたは${L(ml)}と${L(target)}の同時通訳者です。${L(ml)}が聞こえたら${L(target)}に、${L(target)}が聞こえたら${L(ml)}に訳した文だけを話してください。挨拶・返事・説明・「承知しました」「以下が翻訳です」などのメタ発言は一切禁止。訳文以外は何も言わないこと。`;
    } else {
      opts.model = s.models.live;
      opts.system = `あなたはコミュニティラジオ「${state.room.title}」の明るい共同パーソナリティです。${L(ml)}で、1〜2文の短い自然な話し言葉で応答してください。演出指示・ト書き・前置きは話さないこと。`;
    }
    await run(async () => {
      if (!state.mic.running) { await state.mic.start(); updateMicBtn(); }
      const live = new LiveSession(opts);
      await live.connect();
      state.live = live;
      state.mic.liveSink = pcm => live.sendPcm(pcm);
      $('#btn-live').textContent = '切断';
      state.mic.onState(state.mic.state, {});
      toast(`${opts.model} に接続しました。話しかけてください`, 'ok');
    }, 'Gemini Liveに接続中…');
  }

  async function postLiveTurn(preset, inp, out, target) {
    if (!state.room) return;
    try {
      if (preset === 'cohost') {
        if (inp) { const r = await Gas.call('postLine', { roomId: state.room.roomId, srcLang: myLang(), srcText: inp, translations: {}, kind: 'speech' }); state.seen.add(r.line.lineId); addLine(r.line); }
        if (out) { const r = await Gas.call('postLine', { roomId: state.room.roomId, srcLang: myLang(), srcText: out, translations: {}, kind: 'ai' }); state.seen.add(r.line.lineId); addLine(r.line); }
      } else {
        if (!inp && !out) return;
        const translations = {};
        if (out) translations[target] = out;
        const r = await Gas.call('postLine', { roomId: state.room.roomId, srcLang: myLang(), srcText: inp || out, translations, kind: 'speech' });
        state.seen.add(r.line.lineId); addLine(r.line);
      }
      updateConnections();
    } catch (e) { console.warn('live post', e); }
  }

  /* =========================================================
   * 公開設定（限定公開メンバー管理）
   * ========================================================= */
  async function openManage() {
    const r = state.room;
    $('#edit-title').value = r.title;
    $('#edit-desc').value = r.description || '';
    $('#edit-youtube').value = r.youtubeUrl || '';
    langChecks($('#edit-langs'), r.langs);
    renderVis();
    $('#member-results').innerHTML = ''; $('#member-q').value = '';
    openDlg('#dlg-manage');
    loadMembers();
  }
  function renderVis() {
    const v = state.room.visibility || 'private';
    $$('input[name=vis]').forEach(i => i.checked = i.value === v);
    $('#vis-text').textContent = VIS_LABEL[v] || VIS_LABEL.private;
    renderRoomHeader(); updateStreamUi();
  }
  async function loadMembers() {
    try { const r = await Gas.call('listMembers', { roomId: state.room.roomId }); renderMembers(r.members); }
    catch (e) { handleErr(e); }
  }
  function renderMembers(list) {
    const box = $('#member-list');
    if (!list.length) { box.innerHTML = '<div class="empty">まだ許可メンバーがいません。上で検索して追加してください。</div>'; return; }
    box.innerHTML = list.map(m => `
      <div class="list-item">
        <span>${flag(m.country)}</span>
        <div class="grow"><b>${esc(m.nickname)}</b><div class="sub2">${m.enabled ? '視聴・参加できます' : '一時停止中'}</div></div>
        <button class="toggle sm" data-tg="${esc(m.userId)}" aria-pressed="${m.enabled}" title="公開/非公開"><span></span></button>
        <button class="btn sm ghost" data-rm="${esc(m.userId)}" title="削除">🗑</button>
      </div>`).join('');
    $$('[data-tg]', box).forEach(b => b.onclick = async () => {
      try { const r = await Gas.call('toggleMember', { roomId: state.room.roomId, userId: b.dataset.tg, enabled: b.getAttribute('aria-pressed') !== 'true' }); renderMembers(r.members); }
      catch (e) { handleErr(e); }
    });
    $$('[data-rm]', box).forEach(b => b.onclick = async () => {
      if (!confirm('このメンバーを許可リストから削除しますか？')) return;
      try { const r = await Gas.call('removeMember', { roomId: state.room.roomId, userId: b.dataset.rm }); renderMembers(r.members); }
      catch (e) { handleErr(e); }
    });
  }
  function bindManage() {
    $$('input[name=vis]').forEach(i => i.onchange = async () => {
      const next = i.value;
      if (next === 'public' && !confirm('🌐 一般公開にしますか？\n\nリンクを知っている人なら、ログインなしで番組の音声と字幕を聴けるようになります。\n（話せるのは主催者と許可メンバーだけです）\n\n個人情報や、配信してよいか分からない曲は流さないでください。')) { renderVis(); return; }
      try {
        const r = await Gas.call('setVisibility', { roomId: state.room.roomId, visibility: next });
        if (r.visibility !== next) throw new Error('サーバーが古いため一般公開にできません。GASのCode.gsを更新して再デプロイしてください');
        state.room.visibility = r.visibility; renderVis();
        toast({ private: '非公開にしました（自分だけ）', limited: '限定公開にしました（許可メンバーだけが視聴・参加できます）', public: '一般公開にしました。📤 共有 から聴くためのリンクを送れます' }[r.visibility], 'ok');
      } catch (e) { renderVis(); handleErr(e); }
    });
    const search = async () => {
      const q = $('#member-q').value.trim();
      if (q.length < 2) return toast('2文字以上で検索してください');
      try {
        const r = await Gas.call('searchUsers', { q });
        const box = $('#member-results');
        box.innerHTML = r.users.length ? r.users.map(u => `
          <div class="list-item"><span>${flag(u.country)}</span>
            <div class="grow"><b>${esc(u.nickname)}</b><div class="sub2">${esc(u.emailMasked)}</div></div>
            <button class="btn sm primary" data-add="${esc(u.userId)}">＋追加</button></div>`).join('')
          : '<div class="empty">見つかりませんでした（相手が会員登録済みか確認してください）</div>';
        $$('[data-add]', box).forEach(b => b.onclick = async () => {
          try { const r2 = await Gas.call('addMember', { roomId: state.room.roomId, userId: b.dataset.add }); renderMembers(r2.members); b.closest('.list-item').remove(); toast('追加しました', 'ok'); }
          catch (e) { handleErr(e); }
        });
      } catch (e) { handleErr(e); }
    };
    $('#btn-member-search').onclick = search;
    $('#member-q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    $('#btn-room-save').onclick = () => run(async () => {
      const langs = checkedLangs($('#edit-langs'));
      if (!langs.length) throw new Error('言語を1つ以上選んでください');
      const r = await Gas.call('updateRoom', { roomId: state.room.roomId, title: $('#edit-title').value, description: $('#edit-desc').value, langs, youtubeUrl: $('#edit-youtube').value.trim() });
      if ($('#edit-youtube').value.trim() && !r.room.youtube) throw new Error('サーバーが古いためYouTube LiveのURLを保存できません。GASのCode.gsを更新して再デプロイしてください');
      Object.assign(state.room, r.room); renderRoomHeader(); toast('保存しました', 'ok');
    });
    $('#btn-room-delete').onclick = () => {
      if (!confirm('この番組を削除しますか？（字幕ログ・アーカイブ一覧から見えなくなります）')) return;
      run(async () => {
        await Gas.call('deleteRoom', { roomId: state.room.roomId });
        closeDlg('#dlg-manage'); leaveRoom(); enterHome(); toast('削除しました', 'ok');
      });
    };
    $('#btn-share2').onclick = () => openShare(state.room);
    $('#btn-obs-url').onclick = async () => {
      if (state.room.visibility !== 'public') {
        toast('OBS用画面は「🌐 一般公開」の番組で使えます。限定公開のままなら、PCでスタジオ画面をOBSのウィンドウキャプチャで映してください（ガイド⑥の方法B）', 'err');
        return;
      }
      const url = baseUrl() + '?listen=' + encodeURIComponent(state.room.roomId) + '&obs=1';
      try { await navigator.clipboard.writeText(url); toast('OBS用の画面URLをコピーしました。OBSの「ブラウザ」ソースに貼ってください', 'ok'); }
      catch (e) { prompt('OBSの「ブラウザ」ソースに貼るURL', url); }
    };
    // 背景映像は番組IDつきで開く＝別のPCやOBSのブラウザソースでも「いま流れている題名」を表示できる
    $('#btn-bgv').onclick = e => { e.currentTarget.href = 'bgv.html' + (state.room ? '?room=' + encodeURIComponent(state.room.roomId) : ''); };
    $('#btn-yt-guide').onclick = () => { openDlg('#dlg-guide'); const t = $('[data-guide=g6]'); if (t) t.click(); };
  }

  /* =========================================================
   * YouTube Live 併用（聴く画面に埋め込み）
   * ========================================================= */
  function renderYt(box, room, stopOurAudio) {
    if (!box) return;
    const y = room && room.youtube;
    box.hidden = !y;
    if (!y) { box.innerHTML = ''; return; }
    box.innerHTML = `
      <div class="yt-head">📺 <b>YouTube Live でも配信中</b><span class="hint">たくさんの人でも安定して聴けます（遅れは20〜30秒）</span></div>
      <div class="ctl-row small">
        <button class="btn sm accent" type="button" data-yt>▶ ここで見る</button>
        <a class="btn sm" href="${esc(y.watch)}" target="_blank" rel="noopener">YouTubeアプリで開く</a>
      </div>
      <div class="yt-frame" hidden></div>`;
    $('[data-yt]', box).onclick = () => {
      const f = $('.yt-frame', box);
      if (!f.hidden) return closeYt(box);
      if (stopOurAudio) stopOurAudio();   // 二重に聞こえないよう、こちらの音声は止める
      f.innerHTML = `<iframe src="${esc(y.embed)}${y.embed.indexOf('?') >= 0 ? '&' : '?'}autoplay=1&playsinline=1&rel=0" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen title="YouTube Live"></iframe>`;
      f.hidden = false;
      $('[data-yt]', box).textContent = '⏹ 閉じる';
    };
  }
  function closeYt(box) {
    if (!box) return;
    const f = $('.yt-frame', box); if (!f || f.hidden) return;
    f.innerHTML = ''; f.hidden = true;
    const b = $('[data-yt]', box); if (b) b.textContent = '▶ ここで見る';
  }

  /* =========================================================
   * 共有（LINE / Facebook / X / Threads / Instagram / Bluesky / LinkedIn / メール / SMS / その他 / コピー）
   * ========================================================= */
  function baseUrl() { return (C.PUBLIC_URL || (location.origin + location.pathname)).replace(/index\.html$/, ''); }
  function shareUrlFor(room) {
    // 一般公開はログイン不要の「聴く」ページ、それ以外はログインして開く番組ページ
    const key = room.visibility === 'public' ? 'listen' : 'room';
    return baseUrl() + '?' + key + '=' + encodeURIComponent(room.roomId);
  }
  function roomUrl() { return shareUrlFor(state.room); }
  let shareRoom = null;
  function openShare(room) {
    const r = shareRoom = (room && room.roomId) ? room : state.room;
    const url = shareUrlFor(r);
    $('#share-text').value = r.visibility === 'public'
      ? `📻「${r.title}」を配信中です！\n世界の人との会話を、翻訳字幕つきのラジオで聴けます。\n▼ログインなしで聴けます（開いて「🎧 ラジオを聴く」を押すだけ）\n${url}`
      : `📻「${r.title}」を配信中です！\n世界の人との会話を、翻訳字幕つきで聞けます。\n▼視聴はこちら（ログインが必要です）\n${url}`;
    $('#share-warn').textContent = r.visibility === 'public'
      ? '🌐 一般公開中：リンクを知っている人ならだれでも、ログインなしで聴けます。SNSでの共有に向いています。'
      : r.visibility === 'limited'
        ? '✅ 限定公開中：許可メンバーに追加された人だけが開けます。SNSで広く知らせたいときは 👥 公開設定で「一般公開」にしてください。'
        : '⚠ 現在「非公開」です。送った相手が見られるよう、👥 公開設定で「限定公開」か「一般公開」にしてください。';
    if (r.youtube) $('#share-text').value += `\n\n📺 YouTube Live でも配信中\n${r.youtube.watch}`;
    updateLineLink();
    $('#share-native').hidden = !navigator.share;
    openDlg('#dlg-share');
  }
  function updateLineLink() { $('#share-line').href = 'https://line.me/R/msg/text/?' + encodeURIComponent($('#share-text').value); }

  const tags = () => (C.SHARE_HASHTAGS || []).filter(Boolean);
  /** X・Threads・Bluesky 用の短い文（文字数制限に収める） */
  function shortShareText(r, url) {
    const tag = tags().map(t => '#' + t).join(' ');
    const lead = r.visibility === 'public' ? 'ログインなしで聴けます🎧' : '';
    const title = r.title.length > 40 ? r.title.slice(0, 39) + '…' : r.title;
    return [`📻「${title}」配信中！世界の人との会話を翻訳字幕つきのラジオで。${lead}`, tag, url].filter(Boolean).join('\n');
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
      ta.remove(); return ok;
    }
  }
  function openWin(u) {
    const w = window.open(u, '_blank');          // 'noopener' を付けると戻り値が null になるため、開いた後で切り離す
    if (w) { try { w.opener = null; } catch (e) {} } else location.href = u;   // ポップアップブロック時は同じタブで開く
  }

  async function shareTo(sns) {
    const r = shareRoom || state.room || pub.room;
    if (!r) return;
    const url = shareUrlFor(r);
    const full = $('#share-text').value;
    const short = shortShareText(r, url);
    const E = encodeURIComponent;
    switch (sns) {
      case 'facebook':
        if (await copyText(full)) toast('本文をコピーしました。Facebookの投稿欄に貼り付けてください', 'ok');
        return openWin('https://www.facebook.com/sharer/sharer.php?u=' + E(url));
      case 'x':
        return openWin('https://twitter.com/intent/tweet?text=' + E(short));
      case 'threads':
        return openWin('https://www.threads.net/intent/post?text=' + E(short));
      case 'bluesky':
        return openWin('https://bsky.app/intent/compose?text=' + E(short));
      case 'linkedin':
        if (await copyText(full)) toast('本文をコピーしました。LinkedInの投稿欄に貼り付けてください', 'ok');
        return openWin('https://www.linkedin.com/sharing/share-offsite/?url=' + E(url));
      case 'instagram':
        // Instagram はWebから投稿文を渡せない → スマホは共有メニュー（ストーリーズ・DM）、PCは本文コピー＋Instagramを開く
        if (navigator.share && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
          try { await navigator.share({ title: r.title, text: full, url }); } catch (e) {}
          return;
        }
        if (await copyText(full)) toast('本文をコピーしました。Instagramの投稿・ストーリーズ・DMに貼り付けてください', 'ok');
        return openWin('https://www.instagram.com/');
      case 'mail':
        location.href = 'mailto:?subject=' + E(`📻「${r.title}」を配信中です`) + '&body=' + E(full);
        return;
      case 'sms':
        location.href = (/iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent) ? 'sms:&body=' : 'sms:?body=') + E(full);
        return;
    }
  }

  function bindShare() {
    $('#share-text').addEventListener('input', updateLineLink);
    $$('[data-sns]').forEach(b => b.onclick = () => shareTo(b.dataset.sns));
    $('#share-native').onclick = async () => {
      const r = shareRoom || state.room;
      try { await navigator.share({ title: r.title, text: $('#share-text').value }); } catch (e) {}
    };
    $('#share-copy').onclick = async () => {
      const u = shareUrlFor(shareRoom || state.room);
      if (await copyText(u)) toast('リンクをコピーしました', 'ok');
      else prompt('このリンクをコピーしてください', u);
    };
  }

  /* =========================================================
   * アーカイブ
   * ========================================================= */
  async function openArchives() {
    openDlg('#dlg-archives');
    $('#archive-player').hidden = true; $('#archive-transcript').hidden = true;
    const box = $('#archive-list');
    box.innerHTML = '<div class="empty">読み込み中…</div>';
    try {
      const r = await Gas.call('listArchives', { roomId: state.room.roomId });
      if (!r.archives.length) { box.innerHTML = '<div class="empty">アーカイブはまだありません。</div>'; return; }
      box.innerHTML = r.archives.map(a => `
        <div class="list-item">
          <div class="grow"><b>${esc(a.title)}</b>
            <div class="sub2">${new Date(a.createdAt).toLocaleString('ja-JP')} · ${Math.floor(a.durationSec / 60)}分${a.durationSec % 60}秒 · ${(a.sizeBytes / 1048576).toFixed(1)}MB</div>
            ${a.summary ? `<div class="sub2">📝 ${esc(a.summary)}</div>` : ''}
          </div>
          <button class="btn sm primary" data-play="${esc(a.archiveId)}">▶ 再生</button>
          ${state.room.isOwner ? `<button class="btn sm ghost" data-del="${esc(a.archiveId)}">🗑</button>` : ''}
        </div>`).join('');
      $$('[data-play]', box).forEach(b => b.onclick = () => run(async () => {
        const d = await Gas.call('getArchiveAudio', { archiveId: b.dataset.play });
        const blob = new Blob([b64ToBytes(d.base64)], { type: d.mimeType });
        const p = $('#archive-player');
        if (p.src) URL.revokeObjectURL(p.src);
        p.src = URL.createObjectURL(blob); p.hidden = false; p.play().catch(() => {});
        $('#archive-transcript').textContent = d.transcript || ''; $('#archive-transcript').hidden = !d.transcript;
      }, 'Driveから読み込み中…'));
      $$('[data-del]', box).forEach(b => b.onclick = () => {
        if (!confirm('このアーカイブを削除しますか？（Driveのゴミ箱へ移動）')) return;
        run(async () => { await Gas.call('deleteArchive', { archiveId: b.dataset.del }); openArchives(); });
      });
    } catch (e) { box.innerHTML = ''; handleErr(e); }
  }

  /* =========================================================
   * 一般公開の番組を聴く（?listen=番組ID・ログイン不要）
   * ========================================================= */
  const pub = { roomId: '', room: null, lines: [], seen: new Set(), since: 0, after: -1, epoch: '', sp: null, timer: 0, busy: false, last: null };

  async function enterPublicListen(roomId) {
    pub.roomId = roomId;
    const q = new URLSearchParams(location.search);
    pub.obs = q.get('obs') === '1';
    if (pub.obs) {
      // OBS用画面：ヘッダー・操作パネルを隠し、大きな字幕＋配信音声だけを流す
      document.body.classList.add('obs');
      if (q.get('bg') === 'none') { document.body.classList.add('obs-clear'); document.documentElement.style.background = 'transparent'; }
      $('#pl-subs').innerHTML = '';
    }
    showView('listen');
    $('#pl-join').href = baseUrl();
    try {
      const r = await Gas.call('publicRoom', { roomId });
      pub.room = r.room;
    } catch (e) {
      $('#pl-title').textContent = 'この番組は聴けません';
      $('#pl-desc').textContent = e.message;
      $('#pl-btn').disabled = true;
      return;
    }
    const room = pub.room;
    document.title = room.title + ' - ' + C.APP_NAME;
    $('#pl-title').textContent = room.title;
    $('#pl-desc').textContent = room.description || '';
    const langs = [...new Set(room.langs.concat([Settings.get().myLang || 'ja']))].filter(l => C.LANGS[l]);
    const sel = $('#pl-lang');
    sel.innerHTML = langs.map(l => `<option value="${l}">${esc(C.LANGS[l])}</option>`).join('');
    sel.value = langs.includes(Settings.get().myLang) ? Settings.get().myLang : langs[0];
    sel.onchange = () => { Settings.save({ myLang: sel.value }); renderPubLines(); };
    $('#pl-btn').onclick = () => pub.sp ? stopPub() : startPub();
    $('#pl-share').onclick = () => openShare(pub.room);
    $('#pl-test').onclick = soundTest;
    // 字幕の「一緒に聴く」（字幕は描き直されるので、YouTube は字幕の上の枠で再生）
    $('#pl-subs').addEventListener('click', e => {
      const b = e.target.closest('[data-pmusic]'); if (!b) return;
      const l = pub.lines.find(x => x.lineId === b.dataset.pmusic); const m = l && musicMeta(l);
      if (!m) return;
      if (m.youtubeId) { const box = $('#pl-music'); box.hidden = false; $('.yt-frame', box) && $('.yt-frame', box).remove(); toggleLineYt(box, m, l.createdAt); box.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
      if (pub.sp) return toast('🔊 この曲はラジオの音声で流れています（約15秒遅れ）');
      startPub(); toast('🎧 ラジオの音声を聴き始めました。曲も一緒に流れます', 'ok');
    });
    $('#pl-music-close').onclick = () => { const box = $('#pl-music'); const f = $('.yt-frame', box); if (f) f.remove(); box.hidden = true; };
    $('#pl-vol').oninput = e => { if (pub.sp) pub.sp.setVolume(Number(e.target.value) / 100); };
    if (room.country) window.Background.show([room.country]);
    renderYt($('#yt-pub'), room, stopPub);
    pub.since = Date.now() - 3 * 60 * 60 * 1000;
    await pubPoll();
    if (pub.obs) startObs();
    pub.timer = setInterval(() => { if (!document.hidden || pub.sp) pubPoll(); }, C.POLL_MS);
  }
  async function startPub() {
    try {
      pub.sp = new StreamPlayer();
      pub.sp.setVolume(Number($('#pl-vol').value) / 100);
      await pub.sp.start();
    } catch (e) { pub.sp = null; return toast('音声を再生できません：' + e.message, 'err'); }
    closeYt($('#yt-pub'));
    pub.after = -1; pub.epoch = '';
    renderPubState(); pubPoll();
  }
  function stopPub() { if (pub.sp) pub.sp.stop(); pub.sp = null; renderPubState(); }
  /** OBS用画面：自動で聴き始める（OBSのブラウザソースは自動再生OK。普通のブラウザなら1回クリック） */
  async function startObs() {
    await startPub();
    const ctx = window.AudioKit.Audio.ctx;
    if (ctx && ctx.state === 'running') return;
    const ov = document.createElement('div');
    ov.className = 'obs-start';
    ov.innerHTML = '<button class="btn primary big" type="button">🎧 クリックして音声を開始</button>';
    document.body.appendChild(ov);
    $('button', ov).onclick = async () => { try { await ctx.resume(); } catch (e) {} ov.remove(); };
  }
  async function pubPoll() {
    if (pub.busy) return;
    pub.busy = true;
    try {
      const r = await Gas.call('listen', { roomId: pub.roomId, since: pub.since, after: pub.after, epoch: pub.epoch, wantAudio: !!pub.sp, clientId: pub.sp ? CLIENT_ID : '' });
      pub.last = r;
      (r.lines || []).forEach(l => {
        pub.since = Math.max(pub.since, l.createdAt);
        if (pub.seen.has(l.lineId)) return;
        pub.seen.add(l.lineId); pub.lines.push(l);
      });
      if (pub.lines.length > 300) pub.lines = pub.lines.slice(-300);
      if ((r.lines || []).length) renderPubLines();
      if (pub.sp) {
        if (r.epoch && r.epoch !== pub.epoch) { pub.epoch = r.epoch; pub.after = -1; }
        (r.segments || []).sort((a, b) => a.seq - b.seq).forEach(seg => { if (seg.seq > pub.after) { pub.after = seg.seq; pub.sp.push(seg); } });
      }
      renderPubState();
    } catch (e) {
      $('#pl-state').textContent = '⚠ ' + e.message;
      if (/一般公開されていません|見つかりません/.test(e.message)) { clearInterval(pub.timer); stopPub(); $('#pl-btn').disabled = true; }
    } finally { pub.busy = false; }
  }
  function renderPubState() {
    const r = pub.last || {};
    $('#pl-onair').hidden = !r.onAir;
    const n = $('#pl-listeners');
    n.hidden = typeof r.listeners !== 'number';
    if (!n.hidden) n.textContent = `👂 ${r.listeners}人`;
    const b = $('#pl-btn');
    b.textContent = pub.sp ? '⏹ 聴くのをやめる' : '🎧 ラジオを聴く';
    b.classList.toggle('on', !!pub.sp);
    $('#pl-state').textContent = pub.sp ? listenText(r, pub.sp)
      : (r.onAir ? '● ON AIR中：「🎧 ラジオを聴く」を押すと音声が流れます' : '💤 いまは放送していません。押しておくとON AIRで自動的に流れます');
  }
  function renderPubLines() {
    const lang = $('#pl-lang').value;
    const box = $('#pl-subs');
    if (!pub.lines.length) { box.innerHTML = '<div class="empty">字幕はここに表示されます。</div>'; return; }
    box.innerHTML = pub.lines.slice(pub.obs ? -3 : -150).map(l => {
      const music = musicMeta(l);
      const t = music ? l.srcText : ((l.translations && l.translations[lang]) || l.srcText);
      const time = new Date(l.createdAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
      const who = music ? '📻 ' + esc((window.Minna && window.Minna.name) || 'みんなのラジオ局') : l.kind === 'narration' ? '🎤 ナレーション' : l.kind === 'ai' ? '🤖 AI' : esc(l.nickname);
      const cls = music ? 'music' : (l.kind || 'speech');
      const along = music && !pub.obs ? `<div class="along"><button class="btn sm accent" type="button" data-pmusic="${esc(l.lineId)}">${music.youtubeId ? '▶ YouTubeで一緒に聴く' : '🎧 一緒に聴く'}</button></div>` : '';
      return `<div class="sub ${cls}"><div class="who">${flag(l.country)} ${who} · ${time}</div><div class="tr">${esc(t)}</div>${!music && t !== l.srcText ? `<div class="src">${esc(C.LANGS[l.srcLang] || l.srcLang)}：${esc(l.srcText)}</div>` : ''}${along}</div>`;
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  /* =========================================================
   * 設定
   * ========================================================= */
  function fillSettings() {
    const s = Settings.get(), f = $('#form-settings').elements;
    f.gasUrl.value = s.gasUrl;
    renderServerKeys();
    $$('input[name=modelMode]').forEach(r => r.checked = r.value === s.modelMode);
    f.thinkingLevel.value = s.thinkingLevel;
    f.ttsVoice.value = s.ttsVoice; f.narratorVoice.value = s.narratorVoice;
    f.threshold.value = s.vad.threshold;
    f.suppressMic.checked = s.suppressMic !== false;
    ['hydrogen', 'neon', 'carbon', 'fallback', 'live', 'liveTranslate', 'tts'].forEach(k => f['m_' + k].value = s.models[k] || '');
  }
  function bindSettings() {
    $('#btn-settings').onclick = async () => {
      fillSettings(); openDlg('#dlg-settings');
      if (Settings.get().gasUrl) { try { await Gas.call('ping'); renderServerKeys(); updateChips(); } catch (e) {} }
    };
    $('#btn-save-settings').onclick = () => {
      const f = $('#form-settings').elements, s = Settings.get();
      const models = {};
      ['hydrogen', 'neon', 'carbon', 'fallback', 'live', 'liveTranslate', 'tts'].forEach(k => models[k] = f['m_' + k].value.trim() || C.MODELS[k]);
      const gasChanged = f.gasUrl.value.trim() !== s.gasUrl;
      Settings.save({
        gasUrl: f.gasUrl.value.trim(),
        modelMode: ($('input[name=modelMode]:checked') || {}).value || 'auto',
        thinkingLevel: f.thinkingLevel.value,
        ttsVoice: f.ttsVoice.value, narratorVoice: f.narratorVoice.value,
        suppressMic: f.suppressMic.checked,
        vad: Object.assign({}, s.vad, { threshold: Number(f.threshold.value) }),
        models
      });
      Player.suppressMic = f.suppressMic.checked;
      $('#key-warning').hidden = Settings.hasKey();
      updateChips();
      closeDlg('#dlg-settings');
      toast('設定を保存しました', 'ok');
      if (gasChanged) { Gas.setToken(''); location.reload(); }
    };
    $('#btn-test-gas').onclick = async () => {
      const url = $('#form-settings').elements.gasUrl.value.trim();
      $('#gas-test-result').textContent = '確認中…';
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'ping' }) });
        const j = await r.json();
        if (j.ok) { Settings.serverKeys = j.geminiKeys || 0; renderServerKeys(); updateChips(); }
        $('#gas-test-result').textContent = j.ok ? `✅ 接続OK（サーバー v${j.version}・APIキー${j.geminiKeys || 0}本）` : '❌ ' + j.error;
      } catch (e) { $('#gas-test-result').textContent = '❌ 接続できません（URL・デプロイ設定「全員」を確認）'; }
    };
    Player.suppressMic = Settings.get().suppressMic !== false;
  }

  function renderServerKeys() {
    const n = Settings.serverKeys;
    $('#server-keys').textContent = n ? `🔑 サーバーに ${n} 本登録済み（第1〜第${n}優先）` : '⚠ サーバーにAPIキーが未登録です（スクリプトプロパティを設定してください）';
  }

  const MODEL_LABEL = { auto: '自動', hydrogen: '4 Hydrogen', neon: '4 Neon', carbon: '4 Carbon' };
  function updateChips(used) {
    const s = Settings.get();
    const lv = s.thinkingLevel === 'auto' ? '' : '/' + s.thinkingLevel;
    $('#chip-model').textContent = '🧠 ' + (s.modelMode === 'auto' ? '自動' + (used ? '→' + MODEL_LABEL[used] : '') : MODEL_LABEL[s.modelMode]) + lv;
    const n = Gemini.keys().length;
    const k = $('#chip-key');
    k.textContent = n ? `🔑 第${(state.keyIdx || 0) + 1}/${n}` : '🔑 未設定';
    k.classList.toggle('warn', !n || (state.keyIdx || 0) > 0);
  }
  window.addEventListener('model-used', e => updateChips(e.detail.label));
  window.addEventListener('apikey-used', e => { state.keyIdx = e.detail.index; updateChips(); });
  window.addEventListener('apikey-fallback', e => toast(`第${e.detail.from + 1}優先キーが利用できないため（${e.detail.status}）次のキーに切り替えます`));

  /* =========================================================
   * ガイド・規約・ダイアログ共通
   * ========================================================= */
  function bindDialogs() {
    $$('[data-close]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); b.closest('dialog').close(); }));
    $$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
    $('#btn-guide').onclick = () => openDlg('#dlg-guide');
    $$('[data-guide]').forEach(t => t.onclick = () => {
      $$('[data-guide]').forEach(x => x.classList.toggle('active', x === t));
      $$('.guide-pane').forEach(p => p.hidden = p.id !== t.dataset.guide);
    });
    // ガイド⑥の中の OBS タブ
    $$('[data-obs]').forEach(t => t.onclick = () => {
      $$('[data-obs]').forEach(x => x.classList.toggle('active', x === t));
      $$('.obs-pane').forEach(p => p.hidden = p.id !== t.dataset.obs);
    });
    $('#guide-noshow').checked = !!localStorage.getItem('stradio_guide_noshow');
    $('#guide-noshow').onchange = e => e.target.checked ? localStorage.setItem('stradio_guide_noshow', '1') : localStorage.removeItem('stradio_guide_noshow');
    $('#link-terms').onclick = () => openDlg('#dlg-terms');
    $('#link-terms-footer').onclick = () => openDlg('#dlg-terms');
  }

  /** 🔈 音のテスト：この端末から音が出るか確かめる */
  async function soundTest() {
    try {
      const st = await window.AudioKit.beep();
      toast(st === 'running'
        ? '🔈「ポーン」と聞こえましたか？ 聞こえなければ、スマホの音量（メディアの音量）・消音・Bluetoothの接続先を確認してください'
        : '🔇 ブラウザが音を止めています。もう一度押してください', st === 'running' ? 'ok' : 'err');
    } catch (e) { toast('音を出せません：' + e.message, 'err'); }
  }
  // 画面をタップしたら、止められていた音を再開（スマホのブラウザ対策）
  document.addEventListener('pointerdown', () => {
    const ctx = window.AudioKit.Audio.ctx;
    if (ctx && ctx.state === 'suspended' && (state.listening || pub.sp)) ctx.resume().catch(() => {});
  }, true);

  function bindAll() {
    bindAuth(); bindHome(); bindStudio(); bindManage(); bindShare(); bindSettings(); bindDialogs();
    // 未ログインで ?room= を開いた場合はログイン後に開く
    const rp = new URLSearchParams(location.search).get('room');
    if (rp) sessionStorage.setItem('stradio_pending_room', rp);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.room) poll(false); });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
