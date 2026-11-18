'use strict';
// WiFiShare mobile: two phones connect directly with WebRTC. There is no server:
// the connection details travel between the phones as QR codes, and because those
// details include each side's encryption fingerprint, nobody else can join or listen.

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let pc = null, dc = null, role = null, stream = null;
let scanRun = 0, handling = false, connectTimer = 0, wakeLock = null;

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
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  $('video').srcObject = null;
}

async function scanLoop() {
  const run = ++scanRun, video = $('video');
  $('cam').hidden = false;
  if (!await openCamera()) {
    $('cam').hidden = true;
    $('scanMsg').textContent = 'Camera not available. Use “Can’t scan?” below.';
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
    if (mine !== pc) return;
    if (pc.connectionState === 'failed') dropped('Could not connect. Check both phones are on the same Wi-Fi, then try again.');
  };
}

function gathered() {
  return new Promise(res => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, 3000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); }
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

function preparing() {
  $('qr').hidden = true;
  $('btnNext').hidden = true;
  $('showManual').hidden = true;
  $('showTitle').textContent = 'Preparing…';
  $('showMsg').textContent = '';
  view('show');
}

async function startHost() {
  reset();
  role = 'host';
  preparing();
  // Camera permission first: browsers only reveal the phone's real Wi-Fi address to pages allowed to use the camera.
  await openCamera();
  newPeer();
  attach(pc.createDataChannel('wifishare'));
  await pc.setLocalDescription(await pc.createOffer());
  await gathered();
  if (role !== 'host') return;
  showCode(await pack(pc.localDescription), 'Step 1 of 3', 'On the other phone tap “Scan a code” and scan this.', true);
}

function startScan(title) {
  $('scanTitle').textContent = title;
  $('scanMsg').textContent = 'Point the camera at the other phone’s code.';
  $('codeIn').value = '';
  view('scan');
  scanLoop();
}

function startGuest() {
  reset();
  role = 'guest';
  startScan('Step 2 of 3: scan the first phone');
}

// Returns after the code has been accepted or rejected; scanning continues on rejection.
async function useCode(text) {
  if (handling) return;
  handling = true;
  try {
    let desc;
    try { desc = await unpack(text); }
    catch (e) { $('scanMsg').textContent = 'That is not a WiFiShare code.'; return; }
    const want = role === 'host' ? 'answer' : 'offer';
    if (desc.type !== want) {
      $('scanMsg').textContent = role === 'host'
        ? 'That is a starting code. Scan the code the other phone shows after scanning yours.'
        : 'That code is a reply. Scan the first phone’s starting code.';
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
      showCode(await pack(pc.localDescription), 'Step 3 of 3', 'On the first phone tap “Next” and scan this. Waiting for it to connect…', false);
    } else {
      await pc.setRemoteDescription(desc);
      closeCamera();
      $('cam').hidden = true;
      $('scanMsg').textContent = 'Connecting…';
      connectTimer = setTimeout(() => dropped('Could not connect. Check both phones are on the same Wi-Fi, then try again.'), 20000);
    }
  } catch (e) {
    dropped('That code did not work. Start again on both phones.');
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
  incoming = null; queue = []; sending = false;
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

// ---------- connected: files and text ----------

let incoming = null, queue = [], sending = false, waiter = null;
const CHUNK = 32 * 1024;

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
  };
  dc.onclose = () => dropped('');
  dc.onmessage = onMessage;
}

function setLive(live) {
  $('status').textContent = live ? '● Connected privately, encrypted' : 'Disconnected';
  $('status').className = live ? 'ok' : 'bad';
  $('btnEnd').textContent = live ? 'Disconnect' : 'Close';
  $('pick').classList.toggle('off', !live);
  $('btnText').disabled = !live;
}

function size(n) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return (i ? n.toFixed(1) : n) + ' ' + u[i];
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function addRow(who, text, isNote) {
  $('feedEmpty').hidden = true;
  const row = el('div', 'row'), body = el('div', 'body');
  body.appendChild(el('span', 'who', who));
  const label = el('span', isNote ? 'note' : '', text);
  body.appendChild(label);
  row.appendChild(body);
  $('feed').insertBefore(row, $('feed').firstChild);
  return { row, body, label };
}

function addFileRow(who, name, bytes) {
  const r = addRow(who, name + ' · ' + size(bytes), false);
  r.bar = el('progress');
  r.bar.max = 1; r.bar.value = 0;
  r.body.appendChild(r.bar);
  return r;
}

function onMessage(e) {
  if (typeof e.data !== 'string') {
    if (!incoming) return;
    incoming.chunks.push(e.data);
    incoming.got += e.data.byteLength;
    incoming.ui.bar.value = incoming.size ? incoming.got / incoming.size : 1;
    return;
  }
  let m;
  try { m = JSON.parse(e.data); } catch (err) { return; }
  if (m.t === 'text') {
    const r = addRow('From the other phone', String(m.text), true);
    const b = el('button', 'small', 'Copy');
    b.onclick = () => navigator.clipboard.writeText(String(m.text)).then(() => {
      b.textContent = 'Copied';
      setTimeout(() => { b.textContent = 'Copy'; }, 1200);
    });
    r.row.appendChild(b);
  } else if (m.t === 'file') {
    const name = String(m.name || 'file'), bytes = Number(m.size) || 0;
    incoming = { name, size: bytes, mime: String(m.mime || ''), chunks: [], got: 0, ui: addFileRow('Receiving', name, bytes) };
  } else if (m.t === 'end' && incoming) {
    const f = incoming;
    incoming = null;
    const file = new File(f.chunks, f.name, { type: f.mime || 'application/octet-stream' });
    f.ui.bar.remove();
    f.ui.body.firstChild.textContent = 'Received';
    const b = el('button', 'small', 'Save');
    b.onclick = () => save(file);
    f.ui.row.appendChild(b);
  }
}

// iPhone has no plain "download to disk": the share sheet is what offers Save Image / Save to Files.
function save(file) {
  if (isIos && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const a = el('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function pump() {
  if (sending) return;
  sending = true;
  while (queue.length && dc && dc.readyState === 'open') {
    const { file, ui } = queue.shift(), channel = dc;
    try {
      channel.send(JSON.stringify({ t: 'file', name: file.name, size: file.size, mime: file.type }));
      for (let off = 0; off < file.size; ) {
        const block = await file.slice(off, off + 16 * CHUNK).arrayBuffer();
        for (let p = 0; p < block.byteLength; p += CHUNK) {
          if (channel.bufferedAmount > 4 << 20) await new Promise(r => { waiter = r; });
          if (channel !== dc || channel.readyState !== 'open') throw new Error('closed');
          channel.send(block.slice(p, p + CHUNK));
        }
        off += block.byteLength;
        ui.bar.value = off / file.size;
      }
      channel.send(JSON.stringify({ t: 'end' }));
      ui.bar.remove();
      ui.body.firstChild.textContent = 'Sent ✓';
    } catch (e) {
      ui.bar.remove();
      ui.body.firstChild.textContent = 'Not sent';
      ui.body.firstChild.className = 'who bad';
    }
  }
  sending = false;
}

// ---------- buttons ----------

$('btnHost').onclick = () => startHost().catch(() => dropped('Could not start. Reload the page and try again.'));
$('btnGuest').onclick = startGuest;
$('btnNext').onclick = () => startScan('Step 3 of 3: scan the other phone');
$('btnPaste').onclick = () => { if ($('codeIn').value.trim()) useCode($('codeIn').value); };
$('btnCopy').onclick = () => {
  $('codeOut').select();
  (navigator.clipboard ? navigator.clipboard.writeText($('codeOut').value) : Promise.reject()).catch(() => document.execCommand('copy'));
  $('btnCopy').textContent = 'Copied';
  setTimeout(() => { $('btnCopy').textContent = 'Copy code'; }, 1200);
};
document.querySelectorAll('[data-cancel]').forEach(b => { b.onclick = () => { reset(); view('home'); }; });
$('btnEnd').onclick = () => {
  const live = dc && dc.readyState === 'open';
  if (live && !confirm('Disconnect? Files you have not saved will be lost.')) return;
  reset();
  $('feed').querySelectorAll('.row').forEach(r => r.remove());
  $('feedEmpty').hidden = false;
  view('home');
};
$('file').onchange = function () {
  for (const file of this.files) queue.push({ file, ui: addFileRow('Sending', file.name, file.size) });
  this.value = '';
  pump();
};
$('btnText').onclick = () => {
  const v = $('text').value.trim();
  if (!v || !dc || dc.readyState !== 'open') return;
  dc.send(JSON.stringify({ t: 'text', text: v }));
  addRow('You sent', v, true);
  $('text').value = '';
};

// ---------- install ----------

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
if (!window.RTCPeerConnection) {
  $('homeMsg').textContent = 'This browser cannot make direct connections. Open WiFiShare in Safari or Chrome.';
  $('homeMsg').hidden = false;
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
