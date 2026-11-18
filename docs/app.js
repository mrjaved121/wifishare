'use strict';
// WiFiShare mobile: two phones connect directly with WebRTC. There is no server:
// the connection details travel between the phones as QR codes, and because those
// details include each side's encryption fingerprint, nobody else can join or listen.

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// localStorage can throw in private browsing; nothing here is essential.
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
};

// ---------- languages ----------

const STR = {
  en: {
    appSub: 'Private phone-to-phone sharing on the same Wi-Fi',
    showCode: 'Show my code', firstPhone: 'Tap this on the first phone',
    scanCode: 'Scan a code', secondPhone: 'Tap this on the second phone',
    install: 'Install app',
    iosHint: 'To install on iPhone: tap the Share button, then “Add to Home Screen”.',
    privacy: 'Files go directly between the two phones, encrypted. Nothing is uploaded to the internet.',
    cancel: 'Cancel', next: 'Next: scan their code',
    cantScanCopy: 'Can’t scan? Copy the code instead', copyCode: 'Copy code', copied: 'Copied', copy: 'Copy',
    cantScanPaste: 'Can’t scan? Paste the code instead', pastePh: 'Paste the code from the other device', useCode: 'Use this code',
    preparing: 'Preparing…', step1: 'Step 1 of 3',
    step1msg: 'On the other phone tap “Scan a code” and scan this.',
    step2: 'Step 2 of 3: scan the first phone', step3: 'Step 3 of 3',
    step3msg: 'On the first phone tap “Next” and scan this. Waiting for it to connect…',
    step3scan: 'Step 3 of 3: scan the other phone',
    point: 'Point the camera at the other phone’s code.',
    noCam: 'Camera not available. Use “Can’t scan?” below.',
    notOurs: 'That is not a WiFiShare code.',
    wrongStart: 'That is a starting code. Scan the code the other phone shows after scanning yours.',
    wrongReply: 'That code is a reply. Scan the first phone’s starting code.',
    connecting: 'Connecting…',
    failConnect: 'Could not connect. Check both phones are on the same Wi-Fi, then try again.',
    badCode: 'That code did not work. Start again on both phones.',
    cantStart: 'Could not start. Reload the page and try again.',
    connected: '● Connected privately, encrypted', disconnected: 'Disconnected', disconnect: 'Disconnect', close: 'Close',
    sendFiles: 'Send files', textPh: 'Or type text, a link, a code…', sendText: 'Send text', sendClip: 'Send clipboard',
    clipFail: 'Could not read the clipboard. Paste into the box instead.',
    nothing: 'Nothing shared yet.', saveAll: 'Save all', save: 'Save',
    sending: 'Sending', receiving: 'Receiving', waiting: 'Waiting', sent: 'Sent ✓', received: 'Received',
    notSent: 'Not sent', cancelled: 'Cancelled',
    interrupted: 'Interrupted. Reconnect and send the same file again to continue where it stopped.',
    youSent: 'You sent', fromOther: 'From the other phone',
    confirmEnd: 'Disconnect? Files you have not saved will be lost.',
    history: 'History', clear: 'Clear', noHistory: 'No transfers yet.', textMsg: 'Text message',
    pendingShare: '{0} file(s) ready. Connect to the other phone to send them.',
    noRtc: 'This browser cannot make direct connections. Open WiFiShare in Safari or Chrome.',
    storageFull: 'Not enough storage on this phone.'
  },
  ur: {
    appSub: 'ایک ہی وائی فائی پر فون سے فون تک نجی شیئرنگ',
    showCode: 'میرا کوڈ دکھائیں', firstPhone: 'پہلے فون پر یہ دبائیں',
    scanCode: 'کوڈ اسکین کریں', secondPhone: 'دوسرے فون پر یہ دبائیں',
    install: 'ایپ انسٹال کریں',
    iosHint: 'آئی فون پر انسٹال کرنے کے لیے: شیئر بٹن دبائیں، پھر ”ہوم اسکرین میں شامل کریں“۔',
    privacy: 'فائلیں براہِ راست دونوں فونز کے درمیان خفیہ (انکرپٹڈ) جاتی ہیں۔ انٹرنیٹ پر کچھ اپ لوڈ نہیں ہوتا۔',
    cancel: 'منسوخ کریں', next: 'آگے: ان کا کوڈ اسکین کریں',
    cantScanCopy: 'اسکین نہیں ہو رہا؟ کوڈ کاپی کریں', copyCode: 'کوڈ کاپی کریں', copied: 'کاپی ہو گیا', copy: 'کاپی',
    cantScanPaste: 'اسکین نہیں ہو رہا؟ کوڈ پیسٹ کریں', pastePh: 'دوسرے آلے کا کوڈ یہاں پیسٹ کریں', useCode: 'یہ کوڈ استعمال کریں',
    preparing: 'تیاری ہو رہی ہے…', step1: 'مرحلہ 1 از 3',
    step1msg: 'دوسرے فون پر ”کوڈ اسکین کریں“ دبائیں اور یہ اسکین کریں۔',
    step2: 'مرحلہ 2 از 3: پہلے فون کو اسکین کریں', step3: 'مرحلہ 3 از 3',
    step3msg: 'پہلے فون پر ”آگے“ دبائیں اور یہ اسکین کریں۔ کنکشن کا انتظار ہے…',
    step3scan: 'مرحلہ 3 از 3: دوسرے فون کو اسکین کریں',
    point: 'کیمرہ دوسرے فون کے کوڈ کی طرف کریں۔',
    noCam: 'کیمرہ دستیاب نہیں۔ نیچے ”اسکین نہیں ہو رہا؟“ استعمال کریں۔',
    notOurs: 'یہ WiFiShare کا کوڈ نہیں ہے۔',
    wrongStart: 'یہ ابتدائی کوڈ ہے۔ وہ کوڈ اسکین کریں جو دوسرا فون آپ کا کوڈ اسکین کرنے کے بعد دکھاتا ہے۔',
    wrongReply: 'یہ جوابی کوڈ ہے۔ پہلے فون کا ابتدائی کوڈ اسکین کریں۔',
    connecting: 'کنکٹ ہو رہا ہے…',
    failConnect: 'کنکٹ نہیں ہو سکا۔ دیکھیں کہ دونوں فون ایک ہی وائی فائی پر ہیں، پھر دوبارہ کوشش کریں۔',
    badCode: 'یہ کوڈ کام نہیں کیا۔ دونوں فونز پر دوبارہ شروع کریں۔',
    cantStart: 'شروع نہیں ہو سکا۔ صفحہ دوبارہ کھولیں اور کوشش کریں۔',
    connected: '● نجی اور خفیہ کنکشن قائم ہے', disconnected: 'کنکشن ختم ہو گیا', disconnect: 'کنکشن ختم کریں', close: 'بند کریں',
    sendFiles: 'فائلیں بھیجیں', textPh: 'یا متن، لنک یا کوڈ لکھیں…', sendText: 'متن بھیجیں', sendClip: 'کلپ بورڈ بھیجیں',
    clipFail: 'کلپ بورڈ نہیں پڑھا جا سکا۔ خانے میں پیسٹ کریں۔',
    nothing: 'ابھی تک کچھ شیئر نہیں ہوا۔', saveAll: 'سب محفوظ کریں', save: 'محفوظ کریں',
    sending: 'بھیجا جا رہا ہے', receiving: 'وصول ہو رہا ہے', waiting: 'انتظار میں', sent: 'بھیج دیا ✓', received: 'وصول ہو گیا',
    notSent: 'نہیں بھیجا گیا', cancelled: 'منسوخ',
    interrupted: 'رک گیا۔ دوبارہ کنکٹ کر کے یہی فائل پھر بھیجیں، وہیں سے جاری ہو گی۔',
    youSent: 'آپ نے بھیجا', fromOther: 'دوسرے فون سے',
    confirmEnd: 'کنکشن ختم کریں؟ جو فائلیں محفوظ نہیں کیں وہ ضائع ہو جائیں گی۔',
    history: 'ریکارڈ', clear: 'صاف کریں', noHistory: 'ابھی تک کوئی منتقلی نہیں۔', textMsg: 'متنی پیغام',
    pendingShare: '{0} فائل(یں) تیار ہیں۔ بھیجنے کے لیے دوسرے فون سے کنکٹ کریں۔',
    noRtc: 'یہ براؤزر براہِ راست کنکشن نہیں بنا سکتا۔ WiFiShare کو Safari یا Chrome میں کھولیں۔',
    storageFull: 'اس فون میں کافی جگہ نہیں ہے۔'
  }
};

let lang = ls.get('ws_lang', (navigator.language || '').startsWith('ur') ? 'ur' : 'en');
if (!STR[lang]) lang = 'en';

function t(key, ...args) {
  let s = STR[lang][key] || STR.en[key] || key;
  args.forEach((v, i) => { s = s.replace('{' + i + '}', v); });
  return s;
}

function applyLang() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach(e => { e.placeholder = t(e.dataset.i18nPh); });
  $('btnLang').textContent = lang === 'en' ? 'اردو' : 'English';
  setLive(isLive());
  renderHistory();
  showPending();
}

// ---------- state ----------

let pc = null, dc = null, role = null, stream = null;
let scanRun = 0, handling = false, connectTimer = 0, wakeLock = null;
let incoming = null, queue = [], current = null, sending = false, waiter = null, seq = 0;
let pendingShare = [], pendingText = '';
const receivedFiles = [];
const CHUNK = 64 * 1024;

const isLive = () => !!dc && dc.readyState === 'open';

function view(name) {
  ['home', 'show', 'scan', 'chat'].forEach(v => { $(v).hidden = v !== name; });
}

// ---------- connection code <-> QR text ----------

const PREFIX = 'WS:';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // all valid in QR alphanumeric mode

function toBase32(bytes) {
  let out = '', bits = 0, acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(acc >> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

function fromBase32(text) {
  const out = [];
  let bits = 0, acc = 0;
  for (const ch of text) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error('bad code');
    acc = ((acc << 5) | v) & 0xfff; bits += 5;
    if (bits >= 8) { out.push((acc >> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

async function pipe(bytes, transform) {
  const s = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// First byte: bit 0 = compressed, bit 1 = answer (else offer).
async function pack(desc) {
  const sdp = desc.sdp.split(/\r?\n/).filter(l => l && !/^a=candidate:\S+ \d+ tcp /i.test(l)).join('\n');
  let body = new TextEncoder().encode(sdp), flags = desc.type === 'answer' ? 2 : 0;
  if (window.CompressionStream) {
    try { body = await pipe(body, new CompressionStream('deflate-raw')); flags |= 1; } catch (e) { /* send uncompressed */ }
  }
  const out = new Uint8Array(body.length + 1);
  out[0] = flags;
  out.set(body, 1);
  return PREFIX + toBase32(out);
}

async function unpack(text) {
  text = text.replace(/\s+/g, '').toUpperCase();
  if (!text.startsWith(PREFIX)) throw new Error('not ours');
  const bytes = fromBase32(text.slice(PREFIX.length));
  let body = bytes.subarray(1);
  if (bytes[0] & 1) body = await pipe(body, new DecompressionStream('deflate-raw'));
  const sdp = new TextDecoder().decode(body).split('\n').join('\r\n') + '\r\n';
  return { type: bytes[0] & 2 ? 'answer' : 'offer', sdp };
}

function drawQr(text) {
  const q = qrcode(0, 'L');
  q.addData(text, 'Alphanumeric');
  q.make();
  const n = q.getModuleCount(), cv = $('qr'), scale = Math.max(3, Math.floor(1000 / (n + 8)));
  cv.width = cv.height = (n + 8) * scale;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#000';
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (q.isDark(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
}

// ---------- camera ----------

async function openCamera() {
  if (stream) return true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    return true;
  } catch (e) { return false; }
}

function closeCamera() {
  scanRun++;
  if (stream) stream.getTracks().forEach(tr => tr.stop());
  stream = null;
  $('video').srcObject = null;
}

async function scanLoop() {
  const run = ++scanRun, video = $('video');
  $('cam').hidden = false;
  if (!await openCamera()) {
    $('cam').hidden = true;
    $('scanMsg').textContent = t('noCam');
    $('scanManual').open = true;
    return;
  }
  if (run !== scanRun) return;
  video.srcObject = stream;
  try { await video.play(); } catch (e) { /* autoplay can be refused; frames still arrive after a tap */ }

  let detector = null;
  if ('BarcodeDetector' in window) {
    try { detector = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { detector = null; }
  }
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
  while (run === scanRun) {
    await sleep(120);
    if (video.readyState < 2 || !video.videoWidth) continue;
    let text = null;
    try {
      if (detector) {
        const found = await detector.detect(video);
        if (found.length) text = found[0].rawValue;
      } else {
        cv.width = video.videoWidth; cv.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const im = ctx.getImageData(0, 0, cv.width, cv.height);
        const found = jsQR(im.data, im.width, im.height, { inversionAttempts: 'dontInvert' });
        if (found) text = found.data;
      }
    } catch (e) { detector = null; } // native detector unusable on this phone: fall back to jsQR
    if (text && run === scanRun) await useCode(text);
  }
}

// ---------- pairing ----------

function newPeer() {
  // No STUN/TURN servers: only addresses on the local network are ever used.
  pc = new RTCPeerConnection({ iceServers: [] });
  const mine = pc;
  pc.onconnectionstatechange = () => {
    if (mine === pc && pc.connectionState === 'failed') dropped(t('failConnect'));
  };
}

function gathered() {
  return new Promise(res => {
    if (pc.iceGatheringState === 'complete') return res();
    const timer = setTimeout(res, 3000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(timer); res(); }
    });
  });
}

function showCode(code, title, msg, withNext) {
  drawQr(code);
  $('qr').hidden = false;
  $('codeOut').value = code;
  $('showManual').hidden = false;
  $('showTitle').textContent = title;
  $('showMsg').textContent = msg;
  $('btnNext').hidden = !withNext;
  view('show');
}

async function startHost() {
  reset();
  role = 'host';
  $('qr').hidden = true;
  $('btnNext').hidden = true;
  $('showManual').hidden = true;
  $('showTitle').textContent = t('preparing');
  $('showMsg').textContent = '';
  view('show');
  // Camera permission first: browsers only reveal the phone's real Wi-Fi address to pages allowed to use the camera.
  await openCamera();
  newPeer();
  attach(pc.createDataChannel('wifishare'));
  await pc.setLocalDescription(await pc.createOffer());
  await gathered();
  if (role !== 'host') return;
  showCode(await pack(pc.localDescription), t('step1'), t('step1msg'), true);
}

function startScan(title) {
  $('scanTitle').textContent = title;
  $('scanMsg').textContent = t('point');
  $('codeIn').value = '';
  view('scan');
  scanLoop();
}

function startGuest() {
  reset();
  role = 'guest';
  startScan(t('step2'));
}

// Returns after the code has been accepted or rejected; scanning continues on rejection.
async function useCode(text) {
  if (handling) return;
  handling = true;
  try {
    let desc;
    try { desc = await unpack(text); }
    catch (e) { $('scanMsg').textContent = t('notOurs'); return; }
    if (desc.type !== (role === 'host' ? 'answer' : 'offer')) {
      $('scanMsg').textContent = t(role === 'host' ? 'wrongStart' : 'wrongReply');
      return;
    }
    scanRun++; // stop the scan loop
    if (role === 'guest') {
      newPeer();
      pc.ondatachannel = e => attach(e.channel);
      await pc.setRemoteDescription(desc);
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered();
      closeCamera();
      showCode(await pack(pc.localDescription), t('step3'), t('step3msg'), false);
    } else {
      await pc.setRemoteDescription(desc);
      closeCamera();
      $('cam').hidden = true;
      $('scanMsg').textContent = t('connecting');
      connectTimer = setTimeout(() => dropped(t('failConnect')), 20000);
    }
  } catch (e) {
    dropped(t('badCode'));
  } finally {
    handling = false;
  }
}

function reset() {
  clearTimeout(connectTimer);
  closeCamera();
  if (dc) { dc.onclose = null; dc.onmessage = null; }
  if (pc) { try { pc.close(); } catch (e) { /* already closed */ } }
  pc = null; dc = null; role = null; handling = false;

  // Transfers in flight: a file being received keeps its partial data on disk so it can resume later.
  if (incoming) {
    const r = incoming;
    incoming = null;
    r.dead = true;
    if (r.store) storeClose(r.sid).catch(() => {});
    r.ui.finish(t('interrupted'), 'bad');
  }
  if (current) { current.dropped = true; if (current.fail) current.fail(new Error('closed')); }
  queue.forEach(it => it.ui.finish(t('notSent'), 'bad'));
  queue = [];
  if (waiter) { waiter(); waiter = null; }
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  $('homeMsg').hidden = true;
}

// Connection failed or ended. Before chat: back to the start. During chat: keep received files on screen.
function dropped(msg) {
  const inChat = !$('chat').hidden;
  reset();
  if (inChat) {
    setLive(false);
  } else {
    $('homeMsg').textContent = msg;
    $('homeMsg').hidden = false;
    view('home');
  }
}

function attach(channel) {
  dc = channel;
  dc.binaryType = 'arraybuffer';
  dc.bufferedAmountLowThreshold = 1 << 20;
  dc.onbufferedamountlow = () => { if (waiter) { waiter(); waiter = null; } };
  dc.onopen = () => {
    clearTimeout(connectTimer);
    closeCamera();
    setLive(true);
    view('chat');
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { wakeLock = l; }).catch(() => {});
    // Anything shared into WiFiShare from another app goes out as soon as there is a connection.
    if (pendingText) { $('text').value = pendingText; pendingText = ''; }
    if (pendingShare.length) { enqueue(pendingShare); pendingShare = []; showPending(); }
  };
  dc.onclose = () => dropped('');
  dc.onmessage = e => { onMessage(e).catch(() => {}); };
}

function setLive(live) {
  $('status').textContent = t(live ? 'connected' : 'disconnected');
  $('status').className = live ? 'ok' : 'bad';
  $('btnEnd').textContent = t(live ? 'disconnect' : 'close');
  $('pick').classList.toggle('off', !live);
  $('btnText').disabled = !live;
  $('btnClip').disabled = !live;
}

// ---------- storage for large incoming files ----------

let worker = null;
const storeWaits = new Map();
const canStore = !!(navigator.storage && navigator.storage.getDirectory && window.Worker && window.crypto && crypto.subtle);

function storeCall(msg) {
  if (!worker) {
    worker = new Worker('store.js');
    worker.onmessage = e => {
      const m = e.data, w = storeWaits.get(m.id + m.req);
      storeWaits.delete(m.id + m.req);
      if (w) { if (m.error) w.rej(new Error(m.error)); else w.res(m); }
      else if (m.error) storeFailed(m.id);
    };
  }
  return new Promise((res, rej) => {
    storeWaits.set(msg.id + msg.op, { res, rej });
    worker.postMessage(msg);
  });
}
const storeClose = sid => storeCall({ op: 'close', id: sid });
async function storeDelete(name) {
  try { await (await navigator.storage.getDirectory()).removeEntry(name); } catch (e) { /* not there */ }
}

// A write failed, almost always because the phone is out of space.
function storeFailed(sid) {
  if (!incoming || incoming.sid !== sid) return;
  cancelIncoming(incoming);
  incoming.ui.finish(t('storageFull'), 'bad');
}

function markPartial(name, on) {
  const list = ls.get('ws_partial', []).filter(n => n !== name);
  if (on) list.push(name);
  ls.set('ws_partial', list.slice(-20));
}

// On start, delete everything left in private storage except unfinished files that can still resume.
async function cleanStore() {
  if (!canStore) return;
  try {
    const root = await navigator.storage.getDirectory(), keep = ls.get('ws_partial', []), gone = [];
    for await (const name of root.keys()) if (!keep.includes(name)) gone.push(name);
    for (const name of gone) await root.removeEntry(name);
  } catch (e) { /* storage unavailable: files are kept in memory instead */ }
}

async function fileKey(name, bytes, mtime) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name + '|' + bytes + '|' + mtime));
  return 'f_' + Array.from(new Uint8Array(d).slice(0, 10), b => b.toString(16).padStart(2, '0')).join('');
}

// ---------- feed rows ----------

function size(n) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return (i ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
}

function dur(sec) {
  sec = Math.max(1, Math.round(sec));
  return sec < 60 ? sec + ' s' : sec < 3600 ? Math.round(sec / 60) + ' min' : (sec / 3600).toFixed(1) + ' h';
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function addRow(who, text, isNote) {
  $('feedEmpty').hidden = true;
  const row = el('div', 'row'), body = el('div', 'body'), whoEl = el('span', 'who', who);
  body.appendChild(whoEl);
  body.appendChild(el('span', isNote ? 'note' : '', text));
  row.appendChild(body);
  $('feed').insertBefore(row, $('feed').firstChild);
  return { row, body, who: whoEl };
}

function addFileRow(kind, name, bytes, onCancel) {
  const ui = addRow(t('waiting'), name + ' · ' + size(bytes), false);
  ui.bar = el('progress');
  ui.bar.max = 1; ui.bar.value = 0;
  ui.body.appendChild(ui.bar);
  ui.x = el('button', 'small', '✕');
  ui.x.setAttribute('aria-label', t('cancel'));
  ui.x.onclick = onCancel;
  ui.row.appendChild(ui.x);
  ui.finish = (text, cls) => {
    ui.bar.remove();
    ui.x.remove();
    ui.who.textContent = text;
    ui.who.className = 'who' + (cls ? ' ' + cls : '');
  };
  return ui;
}

function addThumb(ui, file) {
  if (!/^image\//.test(file.type)) return;
  const img = el('img', 'thumb');
  img.src = URL.createObjectURL(file);
  img.alt = '';
  img.onerror = () => img.remove();
  ui.row.insertBefore(img, ui.row.firstChild);
}

// tr: { ui, kind, total, base (bytes already there when resuming), t0, tick }
function progress(tr, done) {
  const now = performance.now();
  tr.ui.bar.value = tr.total ? done / tr.total : 1;
  if (now - (tr.tick || 0) < 300) return;
  tr.tick = now;
  const secs = (now - tr.t0) / 1000, rate = secs > 0.3 ? (done - tr.base) / secs : 0;
  let s = t(tr.kind) + ' · ' + Math.floor(100 * done / (tr.total || 1)) + '%';
  if (rate > 0) s += ' · ' + size(rate) + '/s · ' + dur((tr.total - done) / rate);
  tr.ui.who.textContent = s;
}

// ---------- history ----------

function addHistory(dir, name, bytes) {
  const list = ls.get('ws_history', []);
  list.unshift({ d: dir, n: name, s: bytes, t: Date.now() });
  ls.set('ws_history', list.slice(0, 100));
  renderHistory();
}

function renderHistory() {
  const box = $('histList'), list = ls.get('ws_history', []);
  box.textContent = '';
  if (!list.length) box.appendChild(el('p', 'empty', t('noHistory')));
  list.forEach(h => {
    const row = el('div', 'row'), body = el('div', 'body');
    const when = new Date(h.t).toLocaleString(lang === 'ur' ? 'ur-PK' : undefined, { dateStyle: 'medium', timeStyle: 'short' });
    body.appendChild(el('span', 'who', t(h.d === 'in' ? 'received' : 'sent') + ' · ' + when));
    body.appendChild(el('span', '', h.n == null ? t('textMsg') : h.n + ' · ' + size(h.s)));
    row.appendChild(body);
    box.appendChild(row);
  });
  $('btnClear').hidden = !list.length;
}

// ---------- receiving ----------

function send(obj) {
  if (isLive()) dc.send(JSON.stringify(obj));
}

async function onMessage(e) {
  if (typeof e.data !== 'string') {
    const r = incoming;
    if (!r || r.dead || !r.started) return;
    r.got += e.data.byteLength;
    if (r.store) worker.postMessage({ op: 'write', id: r.sid, buf: e.data }, [e.data]);
    else r.chunks.push(e.data);
    progress(r, r.got);
    return;
  }
  let m;
  try { m = JSON.parse(e.data); } catch (err) { return; }

  if (m.t === 'text') {
    const text = String(m.text), r = addRow(t('fromOther'), text, true), b = el('button', 'small', t('copy'));
    b.onclick = () => navigator.clipboard.writeText(text).then(() => {
      b.textContent = t('copied');
      setTimeout(() => { b.textContent = t('copy'); }, 1200);
    });
    r.row.appendChild(b);
    addHistory('in', null, 0);
  } else if (m.t === 'file') {
    await offerFile(m);
  } else if (m.t === 'end') {
    await endFile(m);
  } else if (m.t === 'cancel') {
    // The sender gave up on this file (possibly because we asked it to).
    const r = incoming;
    if (r && r.id === m.id) {
      incoming = null;
      if (!r.dead) r.ui.finish(t('cancelled'), 'bad'); // dead means we cancelled it ourselves and already said so
      await discard(r);
    }
  } else if (m.t === 'go') {
    if (current && current.id === m.id && current.go) current.go(Math.max(0, Math.min(Number(m.offset) || 0, current.file.size)));
  } else if (m.t === 'stop') {
    if (current && current.id === m.id) cancelOutgoing(current);
  }
}

async function offerFile(m) {
  const r = {
    id: m.id, sid: 'r' + (++seq), name: String(m.name || 'file').slice(0, 200), total: Math.max(0, Number(m.size) || 0),
    mime: String(m.mime || ''), kind: 'receiving', got: 0, base: 0, chunks: null, store: null, dead: false, started: false
  };
  incoming = r;
  r.ui = addFileRow('receiving', r.name, r.total, () => { cancelIncoming(r); r.ui.finish(t('cancelled'), 'bad'); });
  let offset = 0;
  if (canStore) {
    try {
      const name = await fileKey(r.name, r.total, Number(m.mtime) || 0);
      offset = Math.min((await storeCall({ op: 'open', id: r.sid, name, max: r.total })).size, r.total);
      r.store = name;
      markPartial(name, true);
    } catch (e) { r.store = null; offset = 0; }
  }
  if (!r.store) r.chunks = [];
  if (r.dead || incoming !== r) { await discard(r); return; }
  // Refuse up front if the rest of the file cannot fit, rather than failing gigabytes in.
  // Without disk storage the file has to fit in memory, so cap that at 1 GB.
  let room = r.store ? Infinity : 1 << 30;
  if (r.store && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (est.quota) room = est.quota - (est.usage || 0);
    } catch (e) { /* unknown: let the write itself fail if it must */ }
  }
  if (r.total - offset > room) {
    cancelIncoming(r);
    r.ui.finish(t('storageFull'), 'bad');
    return;
  }
  r.got = r.base = offset;
  r.t0 = performance.now();
  r.started = true;
  send({ t: 'go', id: r.id, offset }); // offset > 0: we already hold the first part from an interrupted transfer
}

async function endFile(m) {
  const r = incoming;
  if (!r || r.id !== m.id) return;
  incoming = null;
  if (r.dead) { await discard(r); return; }
  let file;
  try {
    if (r.store) {
      await storeClose(r.sid);
      const onDisk = await (await (await navigator.storage.getDirectory()).getFileHandle(r.store)).getFile();
      markPartial(r.store, false);
      file = new File([onDisk], r.name, { type: r.mime || 'application/octet-stream' }); // a reference, not a copy
    } else {
      file = new File(r.chunks, r.name, { type: r.mime || 'application/octet-stream' });
    }
  } catch (e) {
    r.ui.finish(t('notSent'), 'bad');
    return;
  }
  r.ui.finish(t('received'));
  addThumb(r.ui, file);
  const entry = { file }, b = el('button', 'small', t('save'));
  b.onclick = () => save([file]);
  r.ui.row.appendChild(b);
  receivedFiles.push(entry);
  $('btnSaveAll').hidden = receivedFiles.length < 2;
  addHistory('in', r.name, r.total);
}

// Throw away what was received of a cancelled file.
async function discard(r) {
  r.dead = true;
  r.chunks = null;
  if (r.store) {
    try { await storeClose(r.sid); } catch (e) { /* already closed */ }
    markPartial(r.store, false);
    await storeDelete(r.store);
  }
}

function cancelIncoming(r) {
  if (r.dead) return;
  r.dead = true;
  send({ t: 'stop', id: r.id }); // the sender answers with 'cancel', which frees the storage
}

// iPhone has no plain "download to disk": the share sheet is what offers Save Image / Save to Files.
function save(files) {
  if (isIos && navigator.canShare && navigator.canShare({ files })) {
    navigator.share({ files }).catch(() => {});
    return;
  }
  files.forEach((file, i) => setTimeout(() => {
    const a = el('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }, i * 400));
}

// ---------- sending ----------

function enqueue(files) {
  for (const file of files) {
    const it = { file, id: ++seq, kind: 'sending', total: file.size, base: 0, cancelled: false, dropped: false };
    it.ui = addFileRow('sending', file.name, file.size, () => cancelOutgoing(it));
    addThumb(it.ui, file);
    queue.push(it);
  }
  pump();
}

function cancelOutgoing(it) {
  if (it.cancelled) return;
  it.cancelled = true;
  if (it === current) { if (it.fail) it.fail(new Error('cancel')); }
  else it.ui.finish(t('cancelled'), 'bad'); // not started yet; pump() skips it
}

async function pump() {
  if (sending) return;
  sending = true;
  while (queue.length && isLive()) {
    const it = queue.shift(), channel = dc, file = it.file;
    if (it.cancelled) continue;
    current = it;
    try {
      channel.send(JSON.stringify({ t: 'file', id: it.id, name: file.name, size: file.size, mime: file.type, mtime: file.lastModified }));
      // The receiver replies with how much of this file it already has (0 unless resuming).
      let off = await new Promise((res, rej) => { it.go = res; it.fail = rej; });
      it.go = it.fail = null;
      it.base = off;
      it.t0 = performance.now();
      while (off < file.size) {
        const block = await file.slice(off, off + 16 * CHUNK).arrayBuffer();
        for (let p = 0; p < block.byteLength; p += CHUNK) {
          if (channel.bufferedAmount > 4 << 20) await new Promise(r => { waiter = r; });
          if (it.cancelled || it.dropped || channel !== dc || channel.readyState !== 'open') throw new Error('stop');
          channel.send(block.slice(p, p + CHUNK));
        }
        off += block.byteLength;
        progress(it, off);
      }
      channel.send(JSON.stringify({ t: 'end', id: it.id }));
      it.ui.finish(t('sent'));
      addHistory('out', file.name, file.size);
    } catch (e) {
      if (it.cancelled && !it.dropped && channel === dc && channel.readyState === 'open') {
        try { channel.send(JSON.stringify({ t: 'cancel', id: it.id })); } catch (e2) { /* closing */ }
        it.ui.finish(t('cancelled'), 'bad');
      } else {
        it.ui.finish(t('interrupted'), 'bad');
      }
    }
    current = null;
  }
  sending = false;
}

function sendText(v) {
  v = v.trim();
  if (!v || !isLive()) return false;
  send({ t: 'text', text: v });
  addRow(t('youSent'), v, true);
  addHistory('out', null, 0);
  return true;
}

// ---------- files shared into WiFiShare from another app (Android share menu) ----------

function showPending() {
  $('pending').hidden = !pendingShare.length;
  $('pending').textContent = t('pendingShare', pendingShare.length);
}

async function loadInbox() {
  if (!window.caches) return;
  try {
    const cache = await caches.open('wifishare-inbox');
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      if (res.headers.get('x-kind') === 'text') pendingText = await res.text();
      else {
        const blob = await res.blob();
        pendingShare.push(new File([blob], decodeURIComponent(res.headers.get('x-name') || 'file'), { type: blob.type }));
      }
      await cache.delete(req);
    }
  } catch (e) { /* nothing shared */ }
  showPending();
  if (!isLive()) return; // otherwise it all goes out when a phone connects
  if (pendingText) { $('text').value = pendingText; pendingText = ''; }
  if (pendingShare.length) { enqueue(pendingShare); pendingShare = []; showPending(); }
}

// ---------- buttons ----------

$('btnHost').onclick = () => startHost().catch(() => dropped(t('cantStart')));
$('btnGuest').onclick = startGuest;
$('btnNext').onclick = () => startScan(t('step3scan'));
$('btnPaste').onclick = () => { if ($('codeIn').value.trim()) useCode($('codeIn').value); };
$('btnCopy').onclick = () => {
  $('codeOut').select();
  (navigator.clipboard ? navigator.clipboard.writeText($('codeOut').value) : Promise.reject()).catch(() => document.execCommand('copy'));
  $('btnCopy').textContent = t('copied');
  setTimeout(() => { $('btnCopy').textContent = t('copyCode'); }, 1200);
};
document.querySelectorAll('[data-cancel]').forEach(b => { b.onclick = () => { reset(); view('home'); }; });
$('btnEnd').onclick = () => {
  if (isLive() && !confirm(t('confirmEnd'))) return;
  reset();
  $('feed').querySelectorAll('.row').forEach(r => r.remove());
  $('feedEmpty').hidden = false;
  receivedFiles.length = 0;
  $('btnSaveAll').hidden = true;
  cleanStore();
  view('home');
};
$('file').onchange = function () {
  enqueue(Array.from(this.files));
  this.value = '';
};
$('btnText').onclick = () => { if (sendText($('text').value)) $('text').value = ''; };
$('btnClip').onclick = async () => {
  try {
    const v = await navigator.clipboard.readText();
    if (!sendText(v)) throw new Error('empty');
  } catch (e) {
    $('clipMsg').textContent = t('clipFail');
    setTimeout(() => { $('clipMsg').textContent = ''; }, 4000);
  }
};
$('btnSaveAll').onclick = () => save(receivedFiles.map(r => r.file));
$('btnClear').onclick = () => { ls.set('ws_history', []); renderHistory(); };
$('btnLang').onclick = () => {
  lang = lang === 'en' ? 'ur' : 'en';
  ls.set('ws_lang', lang);
  applyLang();
};

// ---------- start ----------

let installEvent = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvent = e;
  $('btnInstall').hidden = false;
});
$('btnInstall').onclick = () => {
  if (installEvent) installEvent.prompt();
  $('btnInstall').hidden = true;
};
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (isIos && !standalone) $('iosHint').hidden = false;

applyLang();
if (!window.RTCPeerConnection) {
  $('homeMsg').textContent = t('noRtc');
  $('homeMsg').hidden = false;
}
cleanStore();
// Ask the browser not to evict stored data, so a half-received large file survives until it is resumed.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
loadInbox();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
