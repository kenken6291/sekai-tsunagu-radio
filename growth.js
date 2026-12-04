/**
 * growth.js — 広める仕組み（せかいつなぐラジオ / せかいザツダン 共通）
 *  1. 相互リンク（ヘッダー・ヒーロー・フッター・利用後カード）
 *  2. Xでシェア（聴いている番組と国 / 雑談のテーマと相手の国 を自動で本文へ）
 *  3. ユースケースのキャッチコピー（いまの時刻に合う使い方を強調＋世界時計）
 *
 *  <script src="growth.js" data-site="radio|zatsudan"></script>
 *  既存の app.js には手を入れず、DOM を読むだけで動きます。
 */
(function () {
  'use strict';

  const SCRIPT = document.currentScript;
  const SITE = (SCRIPT && SCRIPT.dataset.site) || 'radio';

  const SITES = {
    radio: {
      name: 'せかいつなぐラジオ',
      url: 'https://kenken6291.github.io/sekai-tsunagu-radio/',
      tag: 'せかいつなぐラジオ',
      icon: '📻'
    },
    zatsudan: {
      name: 'せかいザツダン',
      url: 'https://kenken6291.github.io/sekai-zatsudan/',
      tag: 'せかいザツダン',
      icon: '🌏'
    }
  };
  const ME = SITES[SITE];
  const MIN_SESSION_SEC = 60; // これ以上いたら「利用後カード」を出す

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const txt = (s) => { const e = $(s); return e ? e.textContent.trim() : ''; };

  /* =========================================================
   * 共通：シェアURL・X投稿
   * ========================================================= */
  function shareUrl(medium) {
    return ME.url + '?utm_source=x&utm_medium=' + encodeURIComponent(medium || 'share');
  }
  function openX(text, medium) {
    const u = 'https://x.com/intent/post?text=' + encodeURIComponent(text) +
      '&url=' + encodeURIComponent(shareUrl(medium));
    window.open(u, '_blank', 'noopener,width=600,height=520');
  }

  /* =========================================================
   * 画面（view）の判定
   * ========================================================= */
  function isShown(v) {
    if (!v || v.hidden) return false;
    return getComputedStyle(v).display !== 'none';
  }
  function currentView() {
    const v = $$('.view').find(isShown);
    return v ? v.id.replace(/^view-/, '') : '';
  }

  /* =========================================================
   * シェア本文（DOMから自動生成）
   * ========================================================= */
  function radioRoomInfo() {
    const title = txt('#room-title');
    let conn = txt('#room-conn');
    if (!conn || conn === '🌏' || conn.indexOf('↔') < 0) conn = '';
    return { title, conn };
  }
  function zatsuInfo() {
    const theme = txt('#room-theme');
    let flag = txt('#partner-flag');
    let country = '';
    if (flag && flag !== '⏳' && flag !== '🌐') {
      country = (txt('#partner-meta').split('・')[0] || '').trim();
    } else {
      flag = '';
    }
    return { theme, flag, country };
  }

  const TEXT = {
    radio: {
      app: () => `🌙 眠れない夜も、💻 作業中も。\n世界の人の声を、翻訳字幕つきで聴けるコミュニティラジオ📻\n#${ME.tag}`,
      room: () => {
        const r = radioRoomInfo();
        if (!r.title) return TEXT.radio.app();
        return `📻 いま「${r.title}」を聴いています\n` +
          (r.conn ? `${r.conn} の声が、翻訳字幕つきで届く🌏\n` : '世界の声が、翻訳字幕つきで届く🌏\n') +
          `#${ME.tag}`;
      },
      after: (s) => `📻「${s.title}」を${s.min}分聴きました\n` +
        (s.conn ? `${s.conn} の会話を、翻訳字幕つきで🌏\n` : '世界の会話を、翻訳字幕つきで🌏\n') +
        `#${ME.tag}`
    },
    zatsudan: {
      app: () => `🌙 眠れない夜に、地球の裏側の誰かと母国語のままおしゃべり。\nAIがリアルタイム通訳する音声雑談🌏\n#${ME.tag}`,
      room: () => {
        const z = zatsuInfo();
        const theme = z.theme ? `「${z.theme}」` : '';
        if (z.country) {
          return `🌏 ${z.flag}${z.country}の人と${theme}の話で雑談中！\nお互い母国語のまま、AIがリアルタイム通訳🗣️\n#${ME.tag}`;
        }
        return `🌏 ${theme ? theme + 'の話ができる' : ''}世界の誰かを待っています…\n言葉の壁なしで雑談できる🗣️\n#${ME.tag}`;
      },
      after: (s) => {
        const who = s.country ? `${s.flag}${s.country}の人と` : '世界の誰かと';
        const theme = s.theme ? `「${s.theme}」の話を` : '';
        return `🌏 ${who}${theme}${s.min}分おしゃべりしました！\n母国語のままで通じた🗣️\n#${ME.tag}`;
      }
    }
  };

  /* =========================================================
   * ① 世界時計 ＋ いまの時間帯に合うユースケースを強調
   * ========================================================= */
  const CLOCKS = [
    { tz: 'Asia/Tokyo', label: '🇯🇵 東京' },
    { tz: 'America/New_York', label: '🇺🇸 NY' },
    { tz: 'Europe/London', label: '🇬🇧 ロンドン' },
    { tz: 'America/Sao_Paulo', label: '🇧🇷 サンパウロ' }
  ];
  function hourIn(tz) {
    try {
      return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    } catch (e) { return new Date().getHours(); }
  }
  function timeIn(tz) {
    try {
      return new Intl.DateTimeFormat('ja-JP', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    } catch (e) { return ''; }
  }
  function moodNow() {
    const h = new Date().getHours(); // 利用者の端末時刻
    if (h >= 22 || h < 5) return 'night';
    if (h >= 9 && h < 18) return 'work';
    return 'travel';
  }
  function renderClock() {
    const box = $('#gw-clock');
    if (!box) return;
    box.innerHTML = CLOCKS.map((c) => {
      const h = hourIn(c.tz);
      const sun = h >= 6 && h < 18 ? '☀️' : '🌙';
      return `<span class="gw-clock-item">${c.label} <b>${timeIn(c.tz)}</b> ${sun}</span>`;
    }).join('');
    const mood = moodNow();
    $$('.gw-case').forEach((c) => c.classList.toggle('gw-now', c.dataset.mood === mood));
    const note = $('#gw-now-note');
    if (note) {
      const msg = (SITE === 'radio' ? {
        night: '🌙 いまは深夜。でも地球の反対側は ☀️ お昼です',
        work: '💻 作業中のおともに、世界の声をどうぞ',
        travel: '✈️ ちょっと海外旅行気分、味わってみませんか'
      } : {
        night: '🌙 日本は深夜。でも地球の反対側は ☀️ お昼。起きている誰かがいます',
        work: '☕ 休憩がてら、5分だけ世界とおしゃべりしませんか',
        travel: '✈️ 行ってみたい国の人に、話しかけてみませんか'
      })[mood];
      note.textContent = msg;
    }
  }

  /* =========================================================
   * ② ヒーロー（キャッチコピー）の表示切り替え
   *    ログイン前＝大きく / ホーム＝コンパクト / 会話中＝隠す
   * ========================================================= */
  function updateHero(view) {
    const hero = $('#gw-hero');
    if (!hero) return;
    const showFull = view === '' || view === 'auth';
    const showCompact = view === 'home';
    hero.hidden = !(showFull || showCompact);
    hero.classList.toggle('gw-compact', showCompact);
  }

  /* =========================================================
   * ③ 利用後カード（シェア ＋ 姉妹サイトへの誘導）
   * ========================================================= */
  let session = null; // { start, ...info }
  function snapshot() {
    if (!session) return;
    if (SITE === 'radio') {
      const r = radioRoomInfo();
      if (r.title) session.title = r.title;
      if (r.conn) session.conn = r.conn;
    } else {
      const z = zatsuInfo();
      if (z.theme) session.theme = z.theme;
      if (z.country) { session.country = z.country; session.flag = z.flag; }
    }
  }
  function showAfterCard(s) {
    const card = $('#gw-after');
    if (!card) return;
    const line = SITE === 'radio'
      ? `「${s.title || '番組'}」を${s.min}分聴きました。`
      : `${s.country ? s.flag + s.country + 'の人と' : ''}${s.theme ? '「' + s.theme + '」の話を' : ''}${s.min}分おしゃべりしました。`;
    $('#gw-after-text').textContent = line;
    card.hidden = false;
    $('#gw-after-x').onclick = () => { openX(TEXT[SITE].after(s), 'after_session'); card.hidden = true; };
  }

  let lastView = null;
  function onViewChange() {
    const view = currentView();
    if (view === lastView) return;
    const prev = lastView;
    lastView = view;
    updateHero(view);

    if (view === 'room' && !session) {
      session = { start: Date.now() };
      setTimeout(snapshot, 1500);
    }
    if (prev === 'room' && view !== 'room' && session) {
      snapshot();
      const sec = (Date.now() - session.start) / 1000;
      const s = Object.assign({}, session, { min: Math.max(1, Math.round(sec / 60)) });
      session = null;
      if (sec >= MIN_SESSION_SEC) showAfterCard(s);
    }
  }

  /* =========================================================
   * 起動
   * ========================================================= */
  function bind() {
    // Xでシェア（data-gw-x="app|room"）
    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-gw-x]');
      if (!b) return;
      e.preventDefault();
      const kind = b.dataset.gwX;
      const fn = TEXT[SITE][kind] || TEXT[SITE].app;
      openX(fn(), kind);
    });

    // ユースケースのチップ → テーマを選択（ザツダンのホーム画面）
    document.addEventListener('click', (e) => {
      const c = e.target.closest('.gw-case[data-theme]');
      if (!c || currentView() !== 'home') return;
      const t = $(`.theme-btn[data-theme="${c.dataset.theme}"]`);
      if (t) { t.click(); t.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    });

    // 利用後カードを閉じる
    const close = $('#gw-after-close');
    if (close) close.onclick = () => { $('#gw-after').hidden = true; };

    // 画面切り替えを監視
    const mo = new MutationObserver(onViewChange);
    $$('.view').forEach((v) => mo.observe(v, { attributes: true, attributeFilter: ['hidden', 'class'] }));
    setInterval(() => { if (session) snapshot(); }, 5000);

    renderClock();
    setInterval(renderClock, 30 * 1000);
    onViewChange();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
