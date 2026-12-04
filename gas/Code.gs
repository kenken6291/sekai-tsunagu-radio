/**
 * せかいつなぐラジオ - バックエンド (Google Apps Script)
 * v1.1.0
 *   v1.1.0 字幕の種類に「music」（みんなのラジオ局の曲のお知らせ）を追加
 *
 * 初回セットアップ：
 *   1. スプレッドシートを新規作成 → 拡張機能 → Apps Script でこのファイルを貼り付け
 *   2. エディタ上で setup() を1回実行（シート・Driveフォルダ・PEPPERを自動作成）
 *   3. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *        実行ユーザー：自分 / アクセスできるユーザー：全員
 *   4. 発行された /exec URL をフロントの config.js（または設定画面）に設定
 *   5. プロジェクトの設定（⚙）→ スクリプト プロパティ に Gemini APIキーを登録
 *        GEMINI_API_KEY_1（第1優先） / GEMINI_API_KEY_2（第2優先） / GEMINI_API_KEY_3（第3優先）
 *      ※ または setGeminiKeys() にキーを書いて1回実行 → 実行後はキーを消して保存
 *   ※ コードを変更したら「デプロイを管理 → 編集 → バージョン：新バージョン」で再デプロイが必要
 */

const APP_VERSION = '1.1.0';
const APP_NAME = 'せかいつなぐラジオ';
const SESSION_TTL_SEC = 6 * 60 * 60;      // 6時間
const MAX_FAIL = 5;                        // ログイン失敗でロック
const LOCK_MINUTES = 15;
const LINES_SCAN_ROWS = 600;               // 字幕取得時に走査する末尾行数
const MAX_UPLOAD_BYTES = 45 * 1024 * 1024; // アーカイブ1件の上限目安
const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const GEMINI_RATE_PER_10MIN = 300;         // 1会員あたり10分間のGemini呼び出し上限（キーの使いすぎ防止）
const GEMINI_RETRY_STATUS = [401, 403, 429, 500, 502, 503, 504];

const SH = {
  USERS: 'Users',
  ROOMS: 'Rooms',
  MEMBERS: 'RoomMembers',
  LINES: 'Lines',
  ARCHIVES: 'Archives',
  ASSETS: 'Assets',
  LOG: 'AccessLog'
};

const HEADERS = {
  Users: ['userId', 'email', 'nickname', 'passHash', 'salt', 'mustChange', 'country', 'lang',
          'createdAt', 'updatedAt', 'failCount', 'lockedUntil', 'status', 'agreedAt'],
  Rooms: ['roomId', 'ownerId', 'title', 'description', 'visibility', 'langs', 'country',
          'createdAt', 'updatedAt', 'status', 'onAir'],
  RoomMembers: ['roomId', 'userId', 'nickname', 'enabled', 'addedAt'],
  Lines: ['lineId', 'roomId', 'userId', 'nickname', 'country', 'srcLang', 'srcText',
          'translationsJson', 'kind', 'createdAt'],
  Archives: ['archiveId', 'roomId', 'ownerId', 'title', 'fileId', 'mimeType', 'sizeBytes',
             'durationSec', 'transcriptFileId', 'summary', 'createdAt'],
  Assets: ['key', 'label', 'driveFileId', 'videoUrl', 'note'],
  AccessLog: ['ts', 'action', 'userId', 'detail']
};

/* ============================================================
 * セットアップ
 * ============================================================ */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HEADERS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const h = HEADERS[name];
    sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  });
  const def = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PEPPER')) props.setProperty('PEPPER', Utilities.getUuid() + Utilities.getUuid());
  if (!props.getProperty('DRIVE_FOLDER_ID')) {
    const folder = DriveApp.createFolder(APP_NAME + '_archives');
    props.setProperty('DRIVE_FOLDER_ID', folder.getId());
  }
  if (!props.getProperty('ASSET_FOLDER_ID')) {
    const af = DriveApp.createFolder(APP_NAME + '_earth_assets');
    props.setProperty('ASSET_FOLDER_ID', af.getId());
  }
  // サンプルのアセット行（default）
  const as = ss.getSheetByName(SH.ASSETS);
  if (as.getLastRow() < 2) {
    as.appendRow(['default', '世界一周（既定）', '', '', 'Earth Studioで書き出した動画のDriveファイルIDまたはURLを入れる']);
  }
  Logger.log('セットアップ完了。DRIVE_FOLDER_ID=' + props.getProperty('DRIVE_FOLDER_ID') +
             ' / ASSET_FOLDER_ID=' + props.getProperty('ASSET_FOLDER_ID'));
}

/** メール送信の権限承認用（エディタで1回実行） */
function testMail() {
  MailApp.sendEmail(Session.getActiveUser().getEmail(), APP_NAME + ' テストメール', 'メール送信の承認テストです。');
}

/* ============================================================
 * エントリポイント
 * ============================================================ */
function doGet(e) {
  return json_({ ok: true, app: APP_NAME, version: APP_VERSION, time: new Date().toISOString() });
}

function doPost(e) {
  let req = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'リクエスト形式が不正です' });
  }
  const action = String(req.action || '');
  try {
    // 認証不要アクション
    const open = {
      ping: () => ({ version: APP_VERSION, geminiKeys: geminiKeys_().length }),
      register: register_,
      login: login_,
      forgotPassword: forgotPassword_
    };
    if (open[action]) return json_(Object.assign({ ok: true }, open[action](req)));

    // 要ログイン
    const sess = requireSession_(req.token);
    const allowedWhileMustChange = { changePassword: 1, logout: 1, me: 1 };
    if (sess.mustChange && !allowedWhileMustChange[action]) {
      return json_({ ok: false, error: 'パスワード変更が必要です', code: 'MUST_CHANGE' });
    }
    const auth = {
      me: me_,
      logout: logout_,
      changePassword: changePassword_,
      updateProfile: updateProfile_,
      searchUsers: searchUsers_,
      createRoom: createRoom_,
      listRooms: listRooms_,
      getRoom: getRoom_,
      updateRoom: updateRoom_,
      deleteRoom: deleteRoom_,
      setVisibility: setVisibility_,
      setOnAir: setOnAir_,
      listMembers: listMembers_,
      addMember: addMember_,
      removeMember: removeMember_,
      toggleMember: toggleMember_,
      postLine: postLine_,
      getLines: getLines_,
      uploadArchive: uploadArchive_,
      listArchives: listArchives_,
      getArchiveAudio: getArchiveAudio_,
      deleteArchive: deleteArchive_,
      getAssets: getAssets_,
      gemini: geminiProxy_,
      liveToken: liveToken_
    };
    if (!auth[action]) return json_({ ok: false, error: '不明な操作です: ' + action });
    return json_(Object.assign({ ok: true }, auth[action](req, sess)));
  } catch (err) {
    const msg = (err && err.message) ? err.message : String(err);
    if (msg.indexOf('SESSION') === 0) return json_({ ok: false, error: 'ログインの有効期限が切れました。再ログインしてください', code: 'SESSION' });
    const out = { ok: false, error: msg };
    if (err && err.geminiStatus !== undefined) { out.code = 'GEMINI'; out.status = err.geminiStatus; out.fallbacks = err.fallbacks; }
    return json_(out);
  }
}

/* ============================================================
 * 会員・認証
 * ============================================================ */
function register_(req) {
  const email = normEmail_(req.email);
  const nickname = clean_(req.nickname, 30);
  const a = req.agree || {};
  if (!a.terms || !a.disclaimer || !a.selfResponsibility || !a.partiesResolve) {
    throw new Error('すべての同意項目にチェックが必要です');
  }
  if (!isEmail_(email)) throw new Error('メールアドレスの形式が正しくありません');
  if (!nickname) throw new Error('ニックネームを入力してください');

  return withLock_(() => {
    const sh = sheet_(SH.USERS);
    const rows = values_(sh);
    if (rows.some(r => r.email === email)) throw new Error('このメールアドレスは既に登録されています');
    if (rows.some(r => r.nickname === nickname)) throw new Error('このニックネームは既に使われています');

    const temp = tempPassword_();
    const salt = Utilities.getUuid();
    const now = new Date().toISOString();
    appendObj_(sh, {
      userId: 'U' + Utilities.getUuid().replace(/-/g, '').slice(0, 12),
      email, nickname,
      passHash: hash_(temp, salt), salt,
      mustChange: true,
      country: clean_(req.country, 8) || 'JP',
      lang: clean_(req.lang, 8) || 'ja',
      createdAt: now, updatedAt: now,
      failCount: 0, lockedUntil: '', status: 'active', agreedAt: now
    });
    sendTempMail_(email, nickname, temp, false);
    log_('register', '', email);
    return { message: '仮パスワードをメールで送信しました' };
  });
}

function login_(req) {
  const email = normEmail_(req.email);
  const pass = String(req.password || '');
  const sh = sheet_(SH.USERS);
  const found = findRow_(sh, 'email', email);
  if (!found) throw new Error('メールアドレスまたはパスワードが違います');
  const u = found.obj;
  if (u.status !== 'active') throw new Error('このアカウントは利用停止中です');
  if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) {
    throw new Error('ログイン失敗が続いたためロック中です。' + LOCK_MINUTES + '分後に再度お試しください');
  }
  if (hash_(pass, u.salt) !== u.passHash) {
    const fail = Number(u.failCount || 0) + 1;
    const patch = { failCount: fail };
    if (fail >= MAX_FAIL) {
      patch.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000).toISOString();
      patch.failCount = 0;
    }
    updateRow_(sh, found.row, patch);
    log_('loginFail', u.userId, String(fail));
    throw new Error('メールアドレスまたはパスワードが違います');
  }
  updateRow_(sh, found.row, { failCount: 0, lockedUntil: '' });
  const mustChange = isTrue_(u.mustChange);
  const token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  putSession_(token, { userId: u.userId, mustChange });
  log_('login', u.userId, '');
  return { token, mustChange, user: publicUser_(u), geminiKeys: geminiKeys_().length };
}

function forgotPassword_(req) {
  const email = normEmail_(req.email);
  const generic = { message: '登録済みのメールアドレスであれば、新しい仮パスワードを送信しました' };
  if (!isEmail_(email)) return generic;
  return withLock_(() => {
    const sh = sheet_(SH.USERS);
    const found = findRow_(sh, 'email', email);
    if (!found || found.obj.status !== 'active') return generic;
    const temp = tempPassword_();
    const salt = Utilities.getUuid();
    updateRow_(sh, found.row, {
      passHash: hash_(temp, salt), salt, mustChange: true,
      failCount: 0, lockedUntil: '', updatedAt: new Date().toISOString()
    });
    sendTempMail_(email, found.obj.nickname, temp, true);
    log_('forgot', found.obj.userId, '');
    return generic;
  });
}

function changePassword_(req, sess) {
  const cur = String(req.currentPassword || '');
  const np = String(req.newPassword || '');
  if (np.length < 8 || !/[A-Za-z]/.test(np) || !/[0-9]/.test(np)) {
    throw new Error('新しいパスワードは8文字以上で、英字と数字を両方含めてください');
  }
  if (cur === np) throw new Error('現在のパスワードと異なるパスワードを設定してください');
  return withLock_(() => {
    const sh = sheet_(SH.USERS);
    const found = findRow_(sh, 'userId', sess.userId);
    if (!found) throw new Error('ユーザーが見つかりません');
    if (hash_(cur, found.obj.salt) !== found.obj.passHash) throw new Error('現在のパスワードが違います');
    const salt = Utilities.getUuid();
    updateRow_(sh, found.row, { passHash: hash_(np, salt), salt, mustChange: false, updatedAt: new Date().toISOString() });
    sess.mustChange = false;
    putSession_(sess.token, { userId: sess.userId, mustChange: false });
    log_('changePassword', sess.userId, '');
    return { message: 'パスワードを変更しました', user: publicUser_(Object.assign({}, found.obj, { mustChange: false })) };
  });
}

function me_(req, sess) {
  const found = findRow_(sheet_(SH.USERS), 'userId', sess.userId);
  if (!found) throw new Error('SESSION');
  return { user: publicUser_(found.obj), mustChange: sess.mustChange, geminiKeys: geminiKeys_().length };
}

function logout_(req, sess) {
  CacheService.getScriptCache().remove('S_' + sess.token);
  return { message: 'ログアウトしました' };
}

function updateProfile_(req, sess) {
  return withLock_(() => {
    const sh = sheet_(SH.USERS);
    const found = findRow_(sh, 'userId', sess.userId);
    const patch = { updatedAt: new Date().toISOString() };
    if (req.country) patch.country = clean_(req.country, 8);
    if (req.lang) patch.lang = clean_(req.lang, 8);
    if (req.nickname) {
      const nn = clean_(req.nickname, 30);
      const dup = values_(sh).some(r => r.nickname === nn && r.userId !== sess.userId);
      if (dup) throw new Error('このニックネームは既に使われています');
      patch.nickname = nn;
    }
    updateRow_(sh, found.row, patch);
    return { user: publicUser_(Object.assign({}, found.obj, patch)) };
  });
}

/** 公開メンバー指定用のユーザー検索（ニックネーム部分一致 or メール完全一致） */
function searchUsers_(req, sess) {
  const q = String(req.q || '').trim().toLowerCase();
  if (q.length < 2) throw new Error('2文字以上で検索してください');
  const rows = values_(sheet_(SH.USERS)).filter(u =>
    u.status === 'active' && u.userId !== sess.userId &&
    (String(u.nickname).toLowerCase().indexOf(q) >= 0 || u.email === q));
  return { users: rows.slice(0, 20).map(u => ({ userId: u.userId, nickname: u.nickname, country: u.country, emailMasked: maskEmail_(u.email) })) };
}

/* ============================================================
 * ルーム（配信）
 * ============================================================ */
function createRoom_(req, sess) {
  const title = clean_(req.title, 60);
  if (!title) throw new Error('番組名を入力してください');
  const now = new Date().toISOString();
  const room = {
    roomId: 'R' + Utilities.getUuid().replace(/-/g, '').slice(0, 10),
    ownerId: sess.userId,
    title,
    description: clean_(req.description, 300),
    visibility: 'private',            // ★デフォルトは必ず非公開
    langs: cleanLangs_(req.langs),
    country: clean_(req.country, 8),
    createdAt: now, updatedAt: now, status: 'active', onAir: false
  };
  withLock_(() => appendObj_(sheet_(SH.ROOMS), room));
  log_('createRoom', sess.userId, room.roomId);
  return { room: roomOut_(room, sess.userId) };
}

function listRooms_(req, sess) {
  const rooms = values_(sheet_(SH.ROOMS)).filter(r => r.status === 'active');
  const mem = values_(sheet_(SH.MEMBERS)).filter(m => m.userId === sess.userId && isTrue_(m.enabled));
  const memIds = {};
  mem.forEach(m => memIds[m.roomId] = true);
  const owned = rooms.filter(r => r.ownerId === sess.userId);
  const shared = rooms.filter(r => r.ownerId !== sess.userId && r.visibility === 'limited' && memIds[r.roomId]);
  const nick = nickMap_();
  return {
    owned: owned.map(r => roomOut_(r, sess.userId, nick)),
    shared: shared.map(r => roomOut_(r, sess.userId, nick))
  };
}

function getRoom_(req, sess) {
  const r = mustRoom_(req.roomId);
  if (!canView_(r, sess.userId)) throw new Error('この番組を見る権限がありません（非公開、または公開メンバーに含まれていません）');
  return { room: roomOut_(r, sess.userId, nickMap_()) };
}

function updateRoom_(req, sess) {
  return withLock_(() => {
    const f = ownedRoomRow_(req.roomId, sess.userId);
    const patch = { updatedAt: new Date().toISOString() };
    if (req.title != null) patch.title = clean_(req.title, 60) || f.obj.title;
    if (req.description != null) patch.description = clean_(req.description, 300);
    if (req.langs != null) patch.langs = cleanLangs_(req.langs);
    if (req.country != null) patch.country = clean_(req.country, 8);
    updateRow_(sheet_(SH.ROOMS), f.row, patch);
    return { room: roomOut_(Object.assign({}, f.obj, patch), sess.userId) };
  });
}

function deleteRoom_(req, sess) {
  return withLock_(() => {
    const f = ownedRoomRow_(req.roomId, sess.userId);
    updateRow_(sheet_(SH.ROOMS), f.row, { status: 'deleted', visibility: 'private', onAir: false, updatedAt: new Date().toISOString() });
    return { message: '削除しました' };
  });
}

function setVisibility_(req, sess) {
  const v = req.visibility === 'limited' ? 'limited' : 'private';
  return withLock_(() => {
    const f = ownedRoomRow_(req.roomId, sess.userId);
    updateRow_(sheet_(SH.ROOMS), f.row, { visibility: v, updatedAt: new Date().toISOString() });
    log_('visibility', sess.userId, req.roomId + ':' + v);
    return { visibility: v };
  });
}

function setOnAir_(req, sess) {
  return withLock_(() => {
    const f = ownedRoomRow_(req.roomId, sess.userId);
    updateRow_(sheet_(SH.ROOMS), f.row, { onAir: !!req.onAir, updatedAt: new Date().toISOString() });
    return { onAir: !!req.onAir };
  });
}

/* ---------- 公開メンバー管理 ---------- */
function listMembers_(req, sess) {
  ownedRoomRow_(req.roomId, sess.userId);
  const users = {};
  values_(sheet_(SH.USERS)).forEach(u => users[u.userId] = u);
  const list = values_(sheet_(SH.MEMBERS)).filter(m => m.roomId === req.roomId).map(m => {
    const u = users[m.userId] || {};
    return { userId: m.userId, nickname: u.nickname || m.nickname, country: u.country || '', enabled: isTrue_(m.enabled), addedAt: m.addedAt };
  });
  return { members: list };
}

function addMember_(req, sess) {
  return withLock_(() => {
    ownedRoomRow_(req.roomId, sess.userId);
    if (req.userId === sess.userId) throw new Error('自分自身は追加不要です');
    const u = findRow_(sheet_(SH.USERS), 'userId', req.userId);
    if (!u || u.obj.status !== 'active') throw new Error('会員が見つかりません');
    const sh = sheet_(SH.MEMBERS);
    const exists = values_(sh).some(m => m.roomId === req.roomId && m.userId === req.userId);
    if (exists) throw new Error('既に追加されています');
    appendObj_(sh, { roomId: req.roomId, userId: req.userId, nickname: u.obj.nickname, enabled: true, addedAt: new Date().toISOString() });
    return listMembers_(req, sess);
  });
}

function removeMember_(req, sess) {
  return withLock_(() => {
    ownedRoomRow_(req.roomId, sess.userId);
    const sh = sheet_(SH.MEMBERS);
    const data = sh.getDataRange().getValues();
    const h = data[0];
    const ri = h.indexOf('roomId'), ui = h.indexOf('userId');
    for (let i = data.length - 1; i >= 1; i--) {
      if (data[i][ri] === req.roomId && data[i][ui] === req.userId) sh.deleteRow(i + 1);
    }
    return listMembers_(req, sess);
  });
}

function toggleMember_(req, sess) {
  return withLock_(() => {
    ownedRoomRow_(req.roomId, sess.userId);
    const sh = sheet_(SH.MEMBERS);
    const data = sh.getDataRange().getValues();
    const h = data[0];
    const ri = h.indexOf('roomId'), ui = h.indexOf('userId'), ei = h.indexOf('enabled');
    for (let i = 1; i < data.length; i++) {
      if (data[i][ri] === req.roomId && data[i][ui] === req.userId) {
        sh.getRange(i + 1, ei + 1).setValue(!!req.enabled);
      }
    }
    return listMembers_(req, sess);
  });
}

/* ---------- 字幕（翻訳ライン）配信 ---------- */
function postLine_(req, sess) {
  const r = mustRoom_(req.roomId);
  if (!canView_(r, sess.userId)) throw new Error('この番組に発言する権限がありません');
  const text = clean_(req.srcText, 2000);
  if (!text) throw new Error('本文が空です');
  const u = findRow_(sheet_(SH.USERS), 'userId', sess.userId).obj;
  let tr = {};
  if (req.translations && typeof req.translations === 'object') {
    Object.keys(req.translations).slice(0, 16).forEach(k => tr[clean_(k, 8)] = clean_(req.translations[k], 2000));
  }
  const line = {
    lineId: 'L' + Date.now() + Math.floor(Math.random() * 1000),
    roomId: r.roomId, userId: sess.userId, nickname: u.nickname, country: u.country,
    srcLang: clean_(req.srcLang, 8), srcText: text,
    translationsJson: JSON.stringify(tr),
    kind: ['speech', 'narration', 'ai', 'system', 'music'].indexOf(req.kind) >= 0 ? req.kind : 'speech',
    createdAt: Date.now()
  };
  withLock_(() => appendObj_(sheet_(SH.LINES), line));
  return { line: lineOut_(line) };
}

function getLines_(req, sess) {
  const r = mustRoom_(req.roomId);
  if (!canView_(r, sess.userId)) throw new Error('この番組を見る権限がありません');
  const since = Number(req.since || 0);
  const sh = sheet_(SH.LINES);
  const last = sh.getLastRow();
  if (last < 2) return { lines: [], onAir: isTrue_(r.onAir), now: Date.now() };
  const start = Math.max(2, last - LINES_SCAN_ROWS + 1);
  const h = HEADERS.Lines;
  const data = sh.getRange(start, 1, last - start + 1, h.length).getValues();
  const out = [];
  data.forEach(row => {
    const o = {};
    h.forEach((k, i) => o[k] = row[i]);
    if (o.roomId === r.roomId && Number(o.createdAt) > since) out.push(lineOut_(o));
  });
  return { lines: out.slice(-150), onAir: isTrue_(r.onAir), now: Date.now() };
}

/* ---------- アーカイブ（Google Drive） ---------- */
function uploadArchive_(req, sess) {
  ownedRoomRow_(req.roomId, sess.userId);
  const b64 = String(req.base64 || '');
  if (!b64) throw new Error('音声データがありません');
  const bytes = Utilities.base64Decode(b64);
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error('音声が大きすぎます（約45MBまで）。録音を分けてください');
  const mime = clean_(req.mimeType, 60) || 'audio/webm';
  const ext = mime.indexOf('ogg') >= 0 ? 'ogg' : mime.indexOf('mp4') >= 0 ? 'm4a' : mime.indexOf('wav') >= 0 ? 'wav' : 'webm';
  const folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID'));
  const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmmss');
  const title = clean_(req.title, 80) || '配信アーカイブ';
  const file = folder.createFile(Utilities.newBlob(bytes, mime, stamp + '_' + req.roomId + '.' + ext));
  // ★ファイル自体は非公開のまま（再生はGAS経由で権限チェック後に配信）
  let tFileId = '';
  if (req.transcript) {
    tFileId = folder.createFile(stamp + '_' + req.roomId + '_transcript.txt', String(req.transcript).slice(0, 500000), MimeType.PLAIN_TEXT).getId();
  }
  const rec = {
    archiveId: 'A' + Utilities.getUuid().replace(/-/g, '').slice(0, 10),
    roomId: req.roomId, ownerId: sess.userId, title,
    fileId: file.getId(), mimeType: mime, sizeBytes: bytes.length,
    durationSec: Number(req.durationSec || 0),
    transcriptFileId: tFileId,
    summary: clean_(req.summary, 3000),
    createdAt: new Date().toISOString()
  };
  withLock_(() => appendObj_(sheet_(SH.ARCHIVES), rec));
  return { archive: archiveOut_(rec) };
}

function listArchives_(req, sess) {
  const r = mustRoom_(req.roomId);
  if (!canView_(r, sess.userId)) throw new Error('閲覧権限がありません');
  const list = values_(sheet_(SH.ARCHIVES)).filter(a => a.roomId === r.roomId).reverse();
  return { archives: list.map(archiveOut_) };
}

function getArchiveAudio_(req, sess) {
  const f = findRow_(sheet_(SH.ARCHIVES), 'archiveId', req.archiveId);
  if (!f) throw new Error('アーカイブが見つかりません');
  const r = mustRoom_(f.obj.roomId);
  if (!canView_(r, sess.userId)) throw new Error('閲覧権限がありません');
  const blob = DriveApp.getFileById(f.obj.fileId).getBlob();
  let transcript = '';
  if (f.obj.transcriptFileId) {
    try { transcript = DriveApp.getFileById(f.obj.transcriptFileId).getBlob().getDataAsString(); } catch (e) {}
  }
  return { mimeType: f.obj.mimeType, base64: Utilities.base64Encode(blob.getBytes()), transcript };
}

function deleteArchive_(req, sess) {
  return withLock_(() => {
    const sh = sheet_(SH.ARCHIVES);
    const f = findRow_(sh, 'archiveId', req.archiveId);
    if (!f) throw new Error('アーカイブが見つかりません');
    if (f.obj.ownerId !== sess.userId) throw new Error('削除権限がありません');
    try { DriveApp.getFileById(f.obj.fileId).setTrashed(true); } catch (e) {}
    if (f.obj.transcriptFileId) { try { DriveApp.getFileById(f.obj.transcriptFileId).setTrashed(true); } catch (e) {} }
    sh.deleteRow(f.row);
    return { message: '削除しました（Driveのゴミ箱へ移動）' };
  });
}

/* ---------- 背景アセット（Google Earth Studio 動画） ---------- */
function getAssets_() {
  const list = values_(sheet_(SH.ASSETS)).filter(a => a.key).map(a => {
    const id = String(a.driveFileId || '').trim();
    return {
      key: String(a.key).trim(),
      label: a.label,
      videoUrl: String(a.videoUrl || '').trim() ||
        (id ? 'https://drive.usercontent.google.com/download?id=' + id + '&export=download' : ''),
      previewUrl: id ? 'https://drive.google.com/file/d/' + id + '/preview' : ''
    };
  });
  return { assets: list };
}

/* ============================================================
 * Gemini プロキシ（APIキーはスクリプトプロパティにのみ保存）
 * ============================================================ */
function geminiKeys_() {
  const p = PropertiesService.getScriptProperties();
  return ['GEMINI_API_KEY_1', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3']
    .map(k => String(p.getProperty(k) || '').trim()).filter(Boolean);
}

function rateLimit_(userId) {
  const c = CacheService.getScriptCache();
  const k = 'RL_' + userId + '_' + Math.floor(Date.now() / 600000);
  const n = Number(c.get(k) || 0) + 1;
  c.put(k, String(n), 700);
  if (n > GEMINI_RATE_PER_10MIN) throw new Error('AIの利用回数が上限に達しました。10分ほど待ってからお試しください');
}

function validModel_(m) {
  const s = String(m || '');
  if (!/^gemini-[a-z0-9.\-]{2,80}$/i.test(s)) throw new Error('モデルIDが不正です: ' + s);
  return s;
}

/** generateContent を第1→第2→第3優先キーで自動フォールバックして中継 */
function geminiProxy_(req, sess) {
  const model = validModel_(req.model);
  const body = req.body;
  if (!body || typeof body !== 'object') throw new Error('リクエスト本文がありません');
  rateLimit_(sess.userId);
  const keys = geminiKeys_();
  if (!keys.length) throw new Error('サーバーにGemini APIキーが未設定です（スクリプトプロパティ GEMINI_API_KEY_1〜3）');
  const url = GEMINI_BASE + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
  let last = { status: 0, text: '' };
  const fallbacks = [];
  for (let i = 0; i < keys.length; i++) {
    let res;
    try {
      res = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'application/json',
        headers: { 'x-goog-api-key': keys[i] },
        payload: JSON.stringify(body), muteHttpExceptions: true
      });
    } catch (e) {
      last = { status: 0, text: String(e) }; fallbacks.push({ index: i, status: 'network' }); continue;
    }
    const code = res.getResponseCode();
    const text = res.getContentText();
    if (code === 200) return { keyIndex: i, fallbacks, data: JSON.parse(text) };
    last = { status: code, text };
    const keyIssue = code === 400 && /API_KEY|api key/i.test(text);
    if (GEMINI_RETRY_STATUS.indexOf(code) >= 0 || keyIssue) {
      fallbacks.push({ index: i, status: code });
      if (code === 429 || code >= 500) Utilities.sleep(400);
      continue;
    }
    break; // 404（モデル不在）や400（パラメータ不正）はキーを替えても同じ
  }
  log_('geminiFail', sess.userId, model + ':' + last.status);
  const err = new Error('Gemini ' + last.status + ': ' + String(last.text).slice(0, 300));
  err.geminiStatus = last.status;
  err.fallbacks = fallbacks;
  throw err;
}

/** Live API 用のエフェメラル（一時）トークンを発行。ブラウザへ本物のキーは渡さない */
function liveToken_(req, sess) {
  validModel_(req.model);
  rateLimit_(sess.userId);
  const keys = geminiKeys_();
  if (!keys.length) throw new Error('サーバーにGemini APIキーが未設定です');
  const start = Math.max(0, Math.min(keys.length - 1, Number(req.startIndex || 0)));
  const now = Date.now();
  const payload = {
    uses: 1,
    expireTime: new Date(now + 30 * 60000).toISOString(),       // セッション最長30分
    newSessionExpireTime: new Date(now + 2 * 60000).toISOString() // 2分以内に接続開始
  };
  let last = '';
  for (let i = start; i < keys.length; i++) {
    const res = UrlFetchApp.fetch(GEMINI_BASE + '/v1alpha/auth_tokens', {
      method: 'post', contentType: 'application/json',
      headers: { 'x-goog-api-key': keys[i] },
      payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    if (code === 200) {
      const j = JSON.parse(res.getContentText());
      return { token: j.name, keyIndex: i, keyCount: keys.length };
    }
    last = code + ' ' + res.getContentText().slice(0, 200);
  }
  throw new Error('Live用トークンを発行できませんでした: ' + last);
}

/** エディタから1回だけ実行してキーを保存する用（実行後はキーを消してから保存すること） */
function setGeminiKeys() {
  const KEYS = ['', '', '']; // ← 第1, 第2, 第3優先のキーを入れて実行
  const p = PropertiesService.getScriptProperties();
  KEYS.forEach((k, i) => { if (k) p.setProperty('GEMINI_API_KEY_' + (i + 1), k.trim()); });
  Logger.log('登録済みキー数: ' + geminiKeys_().length + '（この関数内のキーは消して保存してください）');
}

/* ============================================================
 * 権限・整形ヘルパー
 * ============================================================ */
function canView_(room, userId) {
  if (!room || room.status !== 'active') return false;
  if (room.ownerId === userId) return true;
  if (room.visibility !== 'limited') return false; // 非公開は本人のみ
  return values_(sheet_(SH.MEMBERS)).some(m => m.roomId === room.roomId && m.userId === userId && isTrue_(m.enabled));
}

function mustRoom_(roomId) {
  const f = findRow_(sheet_(SH.ROOMS), 'roomId', String(roomId || ''));
  if (!f || f.obj.status !== 'active') throw new Error('番組が見つかりません');
  return f.obj;
}

function ownedRoomRow_(roomId, userId) {
  const f = findRow_(sheet_(SH.ROOMS), 'roomId', String(roomId || ''));
  if (!f || f.obj.status !== 'active') throw new Error('番組が見つかりません');
  if (f.obj.ownerId !== userId) throw new Error('この操作は番組の作成者のみ可能です');
  return f;
}

function roomOut_(r, userId, nick) {
  return {
    roomId: r.roomId, title: r.title, description: r.description,
    visibility: r.visibility || 'private',
    langs: String(r.langs || 'ja,en').split(',').filter(Boolean),
    country: r.country, onAir: isTrue_(r.onAir),
    isOwner: r.ownerId === userId,
    ownerNickname: nick ? (nick[r.ownerId] || '') : '',
    createdAt: r.createdAt, updatedAt: r.updatedAt
  };
}

function lineOut_(o) {
  let tr = {};
  try { tr = JSON.parse(o.translationsJson || '{}'); } catch (e) {}
  return { lineId: o.lineId, userId: o.userId, nickname: o.nickname, country: o.country,
           srcLang: o.srcLang, srcText: o.srcText, translations: tr, kind: o.kind, createdAt: Number(o.createdAt) };
}

function archiveOut_(a) {
  return { archiveId: a.archiveId, roomId: a.roomId, title: a.title, mimeType: a.mimeType,
           sizeBytes: Number(a.sizeBytes || 0), durationSec: Number(a.durationSec || 0),
           summary: a.summary, createdAt: a.createdAt };
}

function publicUser_(u) {
  return { userId: u.userId, email: u.email, nickname: u.nickname, country: u.country, lang: u.lang };
}

function nickMap_() {
  const m = {};
  values_(sheet_(SH.USERS)).forEach(u => m[u.userId] = u.nickname);
  return m;
}

/* ============================================================
 * セッション・暗号・メール
 * ============================================================ */
function putSession_(token, data) {
  CacheService.getScriptCache().put('S_' + token, JSON.stringify(data), SESSION_TTL_SEC);
}

function requireSession_(token) {
  if (!token) throw new Error('SESSION');
  const c = CacheService.getScriptCache();
  const raw = c.get('S_' + token);
  if (!raw) throw new Error('SESSION');
  c.put('S_' + token, raw, SESSION_TTL_SEC); // スライド延長
  const s = JSON.parse(raw);
  s.token = token;
  return s;
}

function hash_(pass, salt) {
  const pepper = PropertiesService.getScriptProperties().getProperty('PEPPER') || '';
  let v = salt + ':' + pass + ':' + pepper;
  let bytes;
  for (let i = 0; i < 500; i++) {
    bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v, Utilities.Charset.UTF_8);
    v = Utilities.base64Encode(bytes) + salt;
  }
  return Utilities.base64Encode(bytes);
}

function tempPassword_() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let p = '';
  for (let i = 0; i < 10; i++) p += chars.charAt(Math.floor(Math.random() * chars.length));
  if (!/[0-9]/.test(p)) p = p.slice(0, 9) + '7';
  return p;
}

function sendTempMail_(email, nickname, temp, isReset) {
  const subject = '【' + APP_NAME + '】' + (isReset ? 'パスワード再発行' : '会員登録') + ' 仮パスワードのお知らせ';
  const body = [
    nickname + ' 様',
    '',
    APP_NAME + ' をご利用いただきありがとうございます。',
    isReset ? 'パスワード再発行のご依頼を受け付けました。' : '会員登録を受け付けました。',
    '',
    '仮パスワード： ' + temp,
    '',
    'ログイン後、パスワードの変更画面が表示されます。',
    '新しいパスワードに変更するまでサービスはご利用いただけません。',
    '',
    '※ お心当たりのない場合は、このメールを破棄してください。',
    '────────────',
    APP_NAME + ' v' + APP_VERSION
  ].join('\n');
  MailApp.sendEmail({ to: email, subject, body, name: APP_NAME });
}

/* ============================================================
 * シート汎用
 * ============================================================ */
function sheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('シート「' + name + '」がありません。setup() を実行してください');
  return sh;
}

function values_(sh) {
  const data = sh.getDataRange().getValues();
  if (data.length < 2) return [];
  const h = data[0];
  return data.slice(1).map(r => { const o = {}; h.forEach((k, i) => o[k] = r[i]); return o; });
}

function findRow_(sh, key, val) {
  const data = sh.getDataRange().getValues();
  const h = data[0];
  const idx = h.indexOf(key);
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idx]) === String(val)) {
      const o = {}; h.forEach((k, j) => o[k] = data[i][j]);
      return { row: i + 1, obj: o };
    }
  }
  return null;
}

function appendObj_(sh, obj) {
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(h.map(k => (obj[k] === undefined ? '' : obj[k])));
}

function updateRow_(sh, row, patch) {
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(patch).forEach(k => {
    const c = h.indexOf(k);
    if (c >= 0) sh.getRange(row, c + 1).setValue(patch[k]);
  });
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function log_(action, userId, detail) {
  try { sheet_(SH.LOG).appendRow([new Date().toISOString(), action, userId, String(detail).slice(0, 200)]); } catch (e) {}
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clean_(v, max) {
  if (v === null || v === undefined) return '';
  // 先頭の = + - @ は数式インジェクション対策でエスケープ
  let s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s.slice(0, max || 500);
}

function cleanLangs_(v) {
  const arr = Array.isArray(v) ? v : String(v || 'ja,en').split(',');
  const ok = arr.map(x => String(x).trim()).filter(x => /^[a-z]{2}(-[A-Z]{2})?$/.test(x));
  return (ok.length ? ok : ['ja', 'en']).slice(0, 8).join(',');
}

function normEmail_(v) { return String(v || '').trim().toLowerCase(); }
function isEmail_(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }
function isTrue_(v) { return v === true || v === 'TRUE' || v === 'true' || v === 1; }
function maskEmail_(e) {
  const p = String(e).split('@');
  if (p.length !== 2) return '***';
  return p[0].slice(0, 2) + '***@' + p[1];
}
