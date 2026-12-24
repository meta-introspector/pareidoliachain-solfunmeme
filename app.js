// Deterministic digest-to-art generators. Existing versions are immutable.
const A = ['ME', 'THE CHAIN', 'MY HASH', 'EVERY NODE', 'THE PSALM', 'A TORUS', 'THE SIEVE'];
const B = ['FINDS', 'PINS', 'CHANTS', 'FORKS', 'VERIFIES', 'SINGS', 'FACTORS'];
const C = ['A FACE IN NOISE', 'DEADBEEF', 'THE HOLE', 'ELEVEN AGAIN', 'ITS OWN ADDRESS', 'THE SHADOW', 'THE SECOND LOOP'];

// The vertical reflection is a rendering convention. The 16×8 source is
// split into independent top and bottom 8×8 blocks; no horizontal reflection
// is assumed. Each paired cell is retained as balanced synthesis + residual:
//   synthesis = top + bottom - 1 ∈ {-1, 0, +1}
//   residual  = top - bottom       ∈ {-1, 0, +1}
// Only four of the nine ternary pairs are admissible, and they reconstruct the
// original pair exactly. This is the producer fibre, not either input shape.
function sourcePairFromDigest(digest) {
  const top = Array.from({ length: 8 }, (_, y) => Array.from({ length: 8 }, (_, x) => {
    const byte = digest[y];
    return (byte >> x) & 1;
  }));
  const bottom = Array.from({ length: 8 }, (_, y) => Array.from({ length: 8 }, (_, x) => {
    const byte = digest[y + 8];
    return (byte >> x) & 1;
  }));
  return { top, bottom };
}

function balancedProducerFromPair(top, bottom) {
  return top.map((row, y) => row.map((value, x) => ({
    synthesis: value + bottom[y][x] - 1,
    residual: value - bottom[y][x]
  })));
}

function pairFromBalancedCell(cell) {
  const { synthesis, residual } = cell;
  if (![-1, 0, 1].includes(synthesis) || ![-1, 0, 1].includes(residual)) {
    throw new Error('balanced producer cell is outside F3');
  }
  const topNumerator = synthesis + residual + 1;
  const bottomNumerator = synthesis - residual + 1;
  if (topNumerator % 2 || bottomNumerator % 2) throw new Error('inadmissible balanced producer cell');
  const top = topNumerator / 2;
  const bottom = bottomNumerator / 2;
  if (![0, 1].includes(top) || ![0, 1].includes(bottom)) throw new Error('inadmissible balanced producer cell');
  return { top, bottom };
}

function producerRoundTrip(producer) {
  return producer.map(row => row.map(pairFromBalancedCell));
}

function producerPackedBytes(producer) {
  const bytes = new Uint8Array(16);
  producer.forEach((row, y) => row.forEach((cell, x) => {
    const pair = pairFromBalancedCell(cell);
    const code = (pair.top << 1) | pair.bottom;
    const index = y * 8 + x;
    bytes[index >> 2] |= code << ((index & 3) * 2);
  }));
  return bytes;
}

function swapProducer(producer) {
  return producer.map(row => row.map(cell => ({
    synthesis: cell.synthesis,
    residual: -cell.residual
  })));
}

const generators = {
  1: function(d) {
    const source = sourcePairFromDigest(d);
    const producer = balancedProducerFromPair(source.top, source.bottom);
    const grid = [];
    for (let y = 0; y < 16; y++) {
      const row = y < 8 ? source.top[y] : source.bottom[y - 8];
      grid.push(row.concat(row.slice().reverse()));
    }
    return {
      grid,
      source,
      producer,
      producerBytes: producerPackedBytes(producer),
      hue: d[16] * 360 / 256,
      hue2: null,
      top: A[d[17] % A.length] + ' ' + B[d[18] % B.length],
      bottom: C[d[19] % C.length]
    };
  },
  2: function(d) {
    const spec = generators[1](d);
    spec.hue2 = d[20] * 360 / 256;
    spec.grid[5][4] = spec.grid[5][11] = 1;
    spec.grid[6][4] = spec.grid[6][11] = 1;
    for (let x = 5; x <= 10; x++) spec.grid[11][x] = 1;
    spec.grid[10][5] = spec.grid[10][10] = 1;
    return spec;
  }
};
const generatorSource = version => Object.keys(generators).filter(key => +key <= version).map(key => String(generators[key])).join('\n');
const WORDS = ['deadbeef', 'cafebabe', 'c0ffee', 'facade', 'decade', 'feedface', 'badc0de', '0ddba11'];
const $ = id => document.getElementById(id);
const BOOK_KEY = 'pareidolia-chain-bookmarks-v1';
const chain = [];
let bookmarks = loadBookmarks();
let mining = false;
let tries = 0;
let nonce = 0;
let selected = -1;
let session = 0;
const DRAWING_BOOK_KEY = 'pareidolia-chain-drawings-v1';
let drawingTarget = Array.from({ length: 16 }, () => Array(8).fill(0));
let savedDrawings = loadDrawingBook();
let drawingBest = null;
let drawingTries = 0;
let drawingSearching = false;
let drawingSession = 0;
let drawingPaintValue = 1;

// Array.prototype.map on a Uint8Array coerces the returned hex strings back
// to bytes. Always materialize ordinary array values before joining.
function toHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function loadBookmarks() {
  try {
    const saved = JSON.parse(localStorage.getItem(BOOK_KEY) || '[]');
    return Array.isArray(saved) ? saved.map(normalizeBlock).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function normalizeBlock(value) {
  if (!value || !Array.isArray(value.digest) || value.digest.length !== 32) return null;
  const bytes = value.digest.map(Number);
  if (bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) return null;
  return {
    digest: bytes,
    hash: typeof value.hash === 'string' && /^[a-f0-9]{64}$/i.test(value.hash) ? value.hash.toLowerCase() : toHex(bytes),
    bits: Number.isFinite(Number(value.bits)) ? Number(value.bits) : 0,
    why: typeof value.why === 'string' ? value.why.slice(0, 80) : 'shared pattern',
    n: Number.isFinite(Number(value.n)) ? Number(value.n) : 0
  };
}

const textEncoder = new TextEncoder();
const HASH_CANDIDATE_SCHEMA = textEncoder.encode('pareidolia-chain-sha256-candidate-v2');

async function digestBytes(value) {
  const bytes = value instanceof Uint8Array ? value : textEncoder.encode(value);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function digest(text) {
  return [...await digestBytes(text)];
}

// Build the mining message once per candidate as a canonical binary record.
// This removes repeated string formatting and TextEncoder work while retaining
// the same SHA-256 random-oracle boundary: parent, seed and nonce all remain
// explicit inputs. The nonce is fixed-width so delimiter ambiguity disappears.
function miningCandidateMessage(parentDigest, seedBytes, nonceValue) {
  const message = new Uint8Array(
    HASH_CANDIDATE_SCHEMA.length + 1 + 32 + 4 + seedBytes.length + 8
  );
  const view = new DataView(message.buffer);
  let offset = 0;
  message.set(HASH_CANDIDATE_SCHEMA, offset); offset += HASH_CANDIDATE_SCHEMA.length;
  message[offset++] = 2;
  message.set(parentDigest, offset); offset += 32;
  view.setUint32(offset, seedBytes.length, true); offset += 4;
  message.set(seedBytes, offset); offset += seedBytes.length;
  view.setBigUint64(offset, BigInt(nonceValue), true);
  return message;
}

async function miningCandidateDigest(parentDigest, seedBytes, nonceValue) {
  return digestBytes(miningCandidateMessage(parentDigest, seedBytes, nonceValue));
}
const BALANCED_FIBRE_MODULUS = 1n << 128n;
const BALANCED_FIBRE_MULTIPLIER = 0x9e3779b97f4a7c15f39cc0605cedc835n;

function bytesToBigIntLE(bytes) {
  let value = 0n;
  for (let index = bytes.length - 1; index >= 0; index--) value = (value << 8n) | BigInt(bytes[index]);
  return value;
}

function bigIntToBytesLE(value, width) {
  const bytes = new Uint8Array(width);
  for (let index = 0; index < width; index++) {
    bytes[index] = Number(value & 255n);
    value >>= 8n;
  }
  return bytes;
}

function sourceBytesFromGrid(grid) {
  const bytes = new Uint8Array(16);
  grid.forEach((row, y) => row.forEach((value, x) => {
    if (value) bytes[y] |= 1 << x;
  }));
  return bytes;
}

// Exact producer map: the low half carries the raw source-pair bytes; the high
// half carries a keyed affine mix of the source address and packed residual.
// Top/bottom exchange preserves synthesis and negates residual, so it remains
// an explicit involution.
function exactBalancedProducerDigest(seedKey, grid) {
  const sourceBytes = sourceBytesFromGrid(grid);
  const source = sourcePairFromDigest(sourceBytes);
  const producer = balancedProducerFromPair(source.top, source.bottom);
  const producerBytes = producerPackedBytes(producer);
  const sourceAddress = bytesToBigIntLE(sourceBytes) ^ bytesToBigIntLE(seedKey.slice(0, 16));
  const residual = (bytesToBigIntLE(producerBytes) ^ bytesToBigIntLE(seedKey.slice(16, 32))) % BALANCED_FIBRE_MODULUS;
  const digestBytes = new Uint8Array([
    ...sourceBytes,
    ...bigIntToBytesLE((sourceAddress * BALANCED_FIBRE_MULTIPLIER + residual) % BALANCED_FIBRE_MODULUS, 16)
  ]);
  return { digestBytes, producer, sourceBytes, address: sourceAddress };
}

function score(hash) {
  let best = 0;
  let why = '';
  let repeats = 1;
  while (hash[repeats] === hash[0]) repeats++;
  if (repeats > 1 && 4 * (repeats - 1) > best) {
    best = 4 * (repeats - 1);
    why = repeats + ' repeats';
  }
  for (const word of WORDS) {
    if (hash.includes(word) && 4 * word.length - 6 > best) {
      best = 4 * word.length - 6;
      why = word;
    }
  }
  let longest = 0;
  for (let center = 0; center < hash.length; center++) {
    for (const offset of [0, 1]) {
      let left = center;
      let right = center + offset;
      while (left >= 0 && right < hash.length && hash[left] === hash[right]) {
        left--;
        right++;
      }
      longest = Math.max(longest, right - left - 1);
    }
  }
  if (4 * Math.floor(longest / 2) - 6 > best) {
    best = 4 * Math.floor(longest / 2) - 6;
    why = longest + '-digit palindrome';
  }
  return {
    bits: Math.max(0, best - Math.log2(3)),
    why: why || 'nothing'
  };
}

function draw(canvas, spec, small = false) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  ctx.fillStyle = `hsl(${spec.hue}, 42%, 15%)`;
  ctx.fillRect(0, 0, size, size);
  const cell = size * 0.7 / 16;
  const origin = size * 0.15;
  ctx.fillStyle = `hsl(${spec.hue2 ?? (spec.hue + 180)}, 78%, 63%)`;
  spec.grid.forEach((row, y) => row.forEach((value, x) => {
    if (value) ctx.fillRect(origin + x * cell, origin + y * cell, cell - (small ? 0 : 2), cell - (small ? 0 : 2));
  }));
  if (small) return;
  ctx.font = `700 ${Math.round(size * 0.092)}px Impact, "Arial Narrow", sans-serif`;
  ctx.textAlign = 'center';
  ctx.lineWidth = Math.max(4, size * 0.014);
  ctx.strokeStyle = '#05090f';
  ctx.fillStyle = '#fff9e9';
  ctx.lineJoin = 'round';
  [
    [spec.top, size * 0.125],
    [spec.bottom, size * 0.955]
  ].forEach(([text, y]) => {
    ctx.strokeText(text, size / 2, y, size - 36);
    ctx.fillText(text, size / 2, y, size - 36);
  });
}

function currentGenerator() {
  return generators[Number($('ver').value)] || generators[2];
}

function updateFingerprint() {
  const version = Number($('ver').value);
  digest(generatorSource(version)).then(bytes => {
    $('gcid').textContent = `SOURCE FINGERPRINT · SHA-256  ${toHex(bytes).slice(0, 16)}…`;
  });
}

function renderSelected() {
  const block = chain[selected];
  const version = Number($('ver').value);
  if (!block) {
    draw($('big'), currentGenerator()(new Array(32).fill(0)));
    $('addr').replaceChildren(Object.assign(document.createElement('span'), {
      className: 'hash-sub',
      textContent: 'No hash selected yet'
    }), Object.assign(document.createElement('span'), {
      className: 'hash-sub',
      textContent: 'Start mining to find your first pattern.'
    }));
    $('previewLabel').textContent = 'PREVIEW · GENESIS';
    $('figureNo').textContent = '00';
    $('specimenMood').textContent = 'WAITING FOR A PATTERN';
    $('copyHash').disabled = true;
    $('bookmarkFace').disabled = true;
    $('shareFace').disabled = true;
    $('sharePanel').hidden = true;
    return;
  }
  draw($('big'), generators[version](block.digest));
  $('addr').replaceChildren(document.createTextNode('0x' + block.hash));
  $('previewLabel').textContent = `BLOCK ${String(selected).padStart(2, '0')} · SELECTED`;
  $('figureNo').textContent = String(selected + 1).padStart(2, '0');
  $('specimenMood').textContent = block.why.toUpperCase();
  $('copyHash').disabled = false;
  $('bookmarkFace').disabled = false;
  $('shareFace').disabled = false;
  $('bookmarkFace').querySelector('span').textContent = bookmarks.some(item => item.hash === block.hash) ? 'Saved to book' : 'Save to book';
  $('bookmarkFace').firstChild.textContent = bookmarks.some(item => item.hash === block.hash) ? '★ ' : '☆ ';
  $('sharePanel').hidden = true;
}

function renderChain() {
  const list = $('chain');
  list.replaceChildren();
  $('emptyState').hidden = chain.length > 0;
  $('chainCount').textContent = chain.length;
  $('blockCount').textContent = chain.length;
  $('bestScore').innerHTML = chain.length ? `${chain[chain.length - 1].bits.toFixed(1)} <small>bits</small>` : '— <small>bits</small>';
  for (let index = chain.length - 1; index >= 0; index--) {
    const block = chain[index];
    const item = document.createElement('li');
    item.className = 'chain-item';
    item.tabIndex = 0;
    item.setAttribute('aria-label', `Block ${index}, ${block.bits.toFixed(1)} bits, ${block.why}. Select to view.`);
    if (index === selected) item.setAttribute('aria-current', 'true');
    const thumb = document.createElement('canvas');
    thumb.width = thumb.height = 112;
    thumb.setAttribute('aria-hidden', 'true');
    draw(thumb, currentGenerator()(block.digest), true);
    const meta = document.createElement('div');
    meta.className = 'chain-meta';
    const heading = document.createElement('div');
    heading.className = 'chain-meta-top';
    const title = document.createElement('strong');
    title.textContent = `BLOCK ${String(index).padStart(2, '0')}`;
    const scoreLabel = document.createElement('span');
    scoreLabel.textContent = `${block.bits.toFixed(1)} BITS`;
    const reason = document.createElement('span');
    reason.className = 'chain-why';
    reason.textContent = block.why;
    heading.append(title, scoreLabel, reason);
    const hash = document.createElement('span');
    hash.className = 'chain-hash';
    hash.textContent = '0x' + block.hash;
    meta.append(heading, hash);
    const nonceInfo = document.createElement('div');
    nonceInfo.className = 'chain-nonce';
    nonceInfo.innerHTML = `NONCE<b>${block.n.toLocaleString()}</b>`;
    const pick = () => {
      selected = index;
      renderChain();
      renderSelected();
    };
    item.addEventListener('click', pick);
    item.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        pick();
      }
    });
    item.append(thumb, meta, nonceInfo);
    list.append(item);
  }
}

function persistBookmarks() {
  try {
    localStorage.setItem(BOOK_KEY, JSON.stringify(bookmarks));
  } catch {
    $('loadMessage').textContent = 'This browser could not store the collection locally.';
  }
}

function renderBookmarks() {
  const list = $('savedList');
  list.replaceChildren();
  $('savedCount').textContent = bookmarks.length;
  $('savedEmpty').hidden = bookmarks.length > 0;
  bookmarks.forEach((block, index) => {
    const item = document.createElement('li');
    item.className = 'chain-item saved-item';
    item.tabIndex = 0;
    item.setAttribute('aria-label', `Saved face ${index + 1}, ${block.bits.toFixed(1)} bits. Select to view.`);
    const thumb = document.createElement('canvas');
    thumb.width = thumb.height = 112;
    thumb.setAttribute('aria-hidden', 'true');
    draw(thumb, currentGenerator()(block.digest), true);
    const meta = document.createElement('div');
    meta.className = 'chain-meta';
    const heading = document.createElement('div');
    heading.className = 'chain-meta-top';
    const title = document.createElement('strong');
    title.textContent = `SAVED FACE ${String(index + 1).padStart(2, '0')}`;
    const scoreLabel = document.createElement('span');
    scoreLabel.textContent = `${block.bits.toFixed(1)} BITS`;
    const reason = document.createElement('span');
    reason.className = 'chain-why';
    reason.textContent = block.why;
    heading.append(title, scoreLabel, reason);
    const hash = document.createElement('span');
    hash.className = 'chain-hash';
    hash.textContent = '0x' + block.hash;
    meta.append(heading, hash);
    const remove = document.createElement('button');
    remove.className = 'small-action remove-bookmark';
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove saved face ${index + 1}`);
    remove.addEventListener('click', event => {
      event.stopPropagation();
      bookmarks.splice(index, 1);
      persistBookmarks();
      renderBookmarks();
      renderSelected();
    });
    const pick = () => {
      chain.splice(0, chain.length, {
        ...block
      });
      selected = 0;
      renderChain();
      renderSelected();
      window.scrollTo({
        top: 0,
        behavior: 'smooth'
      });
    };
    item.addEventListener('click', pick);
    item.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        pick();
      }
    });
    item.append(thumb, meta, remove);
    list.append(item);
  });
}

function updateStats() {
  $('tries').textContent = tries.toLocaleString();
}

function setStatus(text, mode = '') {
  $('stat').textContent = text;
  $('statusDot').className = `status-dot${mode ? ` is-${mode}` : ''}`;
}

async function mine(runId) {
  while (mining && runId === session) {
    const previous = chain.length ? chain[chain.length - 1] : null;
    const floor = previous ? previous.bits : 0;
    const seedBytes = textEncoder.encode($('seed').value);
    const parentDigest = previous ? Uint8Array.from(previous.digest) : new Uint8Array(32);
    const batch = Array.from({
      length: 256
    }, () => nonce++);
    const results = await Promise.all(batch.map(async n => {
      const bytes = await miningCandidateDigest(parentDigest, seedBytes, n);
      return {
        n,
        digest: [...bytes],
        hash: toHex(bytes)
      };
    }));
    tries += results.length;
    let winner = null;
    for (const result of results) {
      const rating = score(result.hash);
      if (rating.bits > floor && (!winner || rating.bits > winner.bits)) winner = {
        ...result,
        ...rating
      };
    }
    if (winner) {
      chain.push(winner);
      selected = chain.length - 1;
      renderChain();
      renderSelected();
      setStatus(`New block found — ${winner.bits.toFixed(1)} bits from nonce ${winner.n.toLocaleString()}.`, 'found');
    } else {
      setStatus(`Searching · ${tries.toLocaleString()} hashes tried. Current target: ${floor.toFixed(1)} bits.`, 'running');
    }
    updateStats();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function setMining(next) {
  mining = next;
  session++;
  $('go').classList.toggle('is-mining', mining);
  $('go').querySelector('span:nth-child(2)').textContent = mining ? 'Stop mining' : 'Start mining';
  $('go').querySelector('.button-symbol').textContent = mining ? '■' : '▶';
  $('seed').disabled = mining;
  $('ver').disabled = mining;
  if (mining) {
    if (!window.crypto || !crypto.subtle) {
      setMining(false);
      setStatus('Secure hashing is unavailable in this browser. Try a modern browser over HTTPS.');
      return;
    }
    const runId = session;
    setStatus('Preparing the first batch…', 'running');
    mine(runId);
  } else {
    setStatus(`Stopped after ${tries.toLocaleString()} hashes.`, '');
  }
}

function encodePayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = '';
  bytes.forEach(byte => binary += String.fromCharCode(byte));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodePayload(encoded) {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function makeShareUrl(payload) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('share', encodePayload(payload));
  return url.toString();
}

function recordForShare(block) {
  return {
    hash: block.hash,
    digest: block.digest,
    bits: block.bits,
    why: block.why,
    n: block.n
  };
}

function makeQr(url, block) {
  const target = $('faceQr');
  target.replaceChildren();
  if (typeof QRCode === 'undefined') {
    target.textContent = 'QR unavailable';
    return;
  }
  try {
    new QRCode(target, {
      text: url,
      width: 106,
      height: 106,
      colorDark: '#10243a',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.H
    });
    if (block && $('qrFaceOverlay').checked) {
      const face = document.createElement('canvas');
      face.width = face.height = 32;
      face.className = 'qr-face';
      face.setAttribute('aria-hidden', 'true');
      draw(face, generators[Number($('ver').value)](block.digest), true);
      target.append(face);
    }
  } catch {
    target.textContent = 'This link is too large for a QR code.';
  }
}

async function exportFaceQr() {
  const url = $('faceUrl').value;
  if (!url || selected < 0 || !chain[selected]) return;
  if (typeof QRCode === 'undefined') {
    $('loadMessage').textContent = 'QR generator is unavailable. Try again after the page finishes loading.';
    return;
  }
  const block = chain[selected];
  const size = Number($('qrExportSize').value) || 512;
  const staging = document.createElement('div');
  staging.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;';
  document.body.append(staging);
  try {
    new QRCode(staging, {
      text: url,
      width: size,
      height: size,
      colorDark: '#10243a',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.H
    });
    let qrSource = staging.querySelector('canvas, img');
    if (!qrSource) throw new Error('QR could not be generated.');
    if (qrSource.tagName === 'IMG' && !qrSource.complete) {
      await new Promise((resolve, reject) => {
        qrSource.onload = resolve;
        qrSource.onerror = reject;
      });
    }

    const scale = size / 512;
    const margin = Math.round(28 * scale);
    const header = Math.round(82 * scale);
    const footer = Math.round(190 * scale);
    const canvas = document.createElement('canvas');
    canvas.width = size + margin * 2;
    canvas.height = header + size + footer;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f3efe6';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#10243a';
    ctx.font = `700 ${Math.round(20 * scale)}px Arial, sans-serif`;
    ctx.fillText('PAREIDOLIA / CHAIN', margin, Math.round(34 * scale));
    ctx.fillStyle = '#5a6b7c';
    ctx.font = `${Math.round(11 * scale)}px Arial, sans-serif`;
    ctx.fillText('A FACE FOUND IN THE NOISE', margin, Math.round(57 * scale));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(margin - Math.round(8 * scale), header - Math.round(8 * scale), size + Math.round(16 * scale), size + Math.round(16 * scale));
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(qrSource, margin, header, size, size);

    if ($('qrFaceOverlay').checked) {
      const faceSize = Math.round(size * 0.18);
      const centerX = margin + size / 2;
      const centerY = header + size / 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(centerX - faceSize / 2 - 5 * scale, centerY - faceSize / 2 - 5 * scale, faceSize + 10 * scale, faceSize + 10 * scale);
      const face = document.createElement('canvas');
      face.width = face.height = 64;
      draw(face, generators[Number($('ver').value)](block.digest), true);
      ctx.drawImage(face, centerX - faceSize / 2, centerY - faceSize / 2, faceSize, faceSize);
    }

    const address = `0x${block.hash}`;
    const addressY = header + size + Math.round(42 * scale);
    ctx.fillStyle = '#5a6b7c';
    ctx.font = `600 ${Math.round(10 * scale)}px Arial, sans-serif`;
    ctx.fillText('FACE ADDRESS · SHA-256', margin, addressY);
    ctx.fillStyle = '#10243a';
    ctx.font = `${Math.round(11 * scale)}px monospace`;
    const split = address.match(/.{1,34}/g) || [address];
    split.forEach((line, index) => ctx.fillText(line, margin, addressY + Math.round((22 + index * 17) * scale)));
    ctx.fillStyle = '#5a6b7c';
    ctx.font = `${Math.round(10 * scale)}px Arial, sans-serif`;
    ctx.fillText(`GENERATOR VERSION ${$('ver').value}  ·  SCAN TO OPEN THIS FACE`, margin, canvas.height - Math.round(20 * scale));

    const link = document.createElement('a');
    link.download = `pareidolia-face-${size}px.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    $('loadMessage').textContent = `Downloaded ${size}px QR PNG with the face address${$('qrFaceOverlay').checked ? ' and face pattern' : ''}.`;
  } catch (error) {
    $('loadMessage').textContent = error.message || 'Could not export this QR code.';
  } finally {
    staging.remove();
  }
}

async function copyText(text, button, defaultLabel = 'Copy') {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    setTimeout(() => {
      button.textContent = defaultLabel;
    }, 1500);
  } catch {
    setStatus('Could not copy automatically. Select the link text to copy it.');
  }
}

function shareSelected() {
  if (selected < 0 || !chain[selected]) return;
  const block = chain[selected];
  const url = makeShareUrl({
    type: 'face',
    seed: $('seed').value,
    version: Number($('ver').value),
    block: recordForShare(block)
  });
  $('faceUrl').value = url;
  $('sharePanel').hidden = false;
  makeQr(url, block);
}

function saveSelected() {
  if (selected < 0 || !chain[selected]) return;
  const block = chain[selected];
  if (bookmarks.some(item => item.hash === block.hash)) {
    $('loadMessage').textContent = 'That face is already in your saved book.';
    return;
  }
  bookmarks.unshift(recordForShare(block));
  persistBookmarks();
  renderBookmarks();
  renderSelected();
  $('loadMessage').textContent = 'Face saved to your book on this device.';
}

function applyShare(payload) {
  if (!payload || (payload.version !== undefined && !generators[Number(payload.version)])) throw new Error('Unknown face generator.');
  if (payload.type === 'drawing') {
    openDrawingPayload(payload);
    $('loadMessage').textContent = `Named pattern “${payload.name || 'Untitled pattern'}” opened.`;
    return 'drawing';
  }
  if (typeof payload.seed === 'string') $('seed').value = payload.seed.slice(0, 2000);
  if (payload.type === 'face') {
    const block = normalizeBlock(payload.block);
    if (!block) throw new Error('This face link is incomplete or damaged.');
    $('ver').value = String(Number(payload.version) || 2);
    chain.splice(0, chain.length, block);
    selected = 0;
    renderChain();
    renderSelected();
    updateFingerprint();
    renderBookmarks();
    $('loadMessage').textContent = 'Shared face opened. Save it to keep it in your book.';
    return 'face';
  }
  if (payload.type === 'drawings' && Array.isArray(payload.items)) {
    let added = 0;
    payload.items.slice(0, 100).forEach(item => {
      const normalized = normalizeDrawing(item);
      if (normalized && !savedDrawings.some(saved => saved.id === normalized.id)) {
        savedDrawings.unshift(normalized);
        added++;
      }
    });
    persistDrawingBook();
    renderDrawingBook();
    $('loadMessage').textContent = `Pattern book opened: ${added} named ${added === 1 ? 'pattern' : 'patterns'} added.`;
    return 'drawings';
  }
  if (payload.type === 'book' && Array.isArray(payload.items)) {
    const imported = payload.items.slice(0, 100).map(normalizeBlock).filter(Boolean);
    let added = 0;
    imported.forEach(item => {
      if (!bookmarks.some(saved => saved.hash === item.hash)) {
        bookmarks.push(item);
        added++;
      }
    });
    persistBookmarks();
    renderBookmarks();
    $('loadMessage').textContent = `Book opened: ${added} new ${added === 1 ? 'face' : 'faces'} added to your saved collection.`;
    return 'book';
  }
  throw new Error('This link does not contain a face or saved book.');
}

function openShareUrl(text) {
  const pasted = text.trim();
  const hash = pasted.replace(/^0x/i, '');
  if (/^[a-f0-9]{64}$/i.test(hash)) {
    const normalizedHash = hash.toLowerCase();
    const bytes = normalizedHash.match(/.{2}/g).map(pair => parseInt(pair, 16));
    const rating = score(normalizedHash);
    const block = {
      hash: normalizedHash,
      digest: bytes,
      bits: rating.bits,
      why: rating.why,
      n: 0
    };
    if (mining) setMining(false);
    chain.splice(0, chain.length, block);
    selected = 0;
    renderChain();
    renderSelected();
    $('loadMessage').textContent = 'Hash opened as a face. Save it to keep it in your book.';
    return;
  }
  try {
    const url = new URL(pasted, location.href);
    const encoded = url.searchParams.get('share');
    if (!encoded) throw new Error('Paste a share link or a 64-character SHA-256 hash.');
    if (mining) setMining(false);
    applyShare(decodePayload(encoded));
  } catch (error) {
    $('loadMessage').textContent = error.message || 'Could not open that shared link.';
  }
}

Object.keys(generators).forEach(version => {
  const option = document.createElement('option');
  option.value = version;
  option.textContent = version === '2' ? 'Version 2 — Face with eyes' : 'Version 1 — Mirrored grid';
  $('ver').append(option);
});
$('ver').value = '2';
$('ver').addEventListener('change', () => {
  updateFingerprint();
  renderChain();
  renderSelected();
  renderBookmarks();
});
$('go').addEventListener('click', () => setMining(!mining));
$('copyHash').addEventListener('click', async () => {
  if (selected < 0) return;
  try {
    await navigator.clipboard.writeText('0x' + chain[selected].hash);
    $('copyHash').querySelector('span').textContent = 'Copied';
    setTimeout(() => {
      $('copyHash').querySelector('span').textContent = 'Copy';
    }, 1400);
  } catch {
    setStatus('Could not copy automatically. Select the hash text to copy it.');
  }
});
$('bookmarkFace').addEventListener('click', saveSelected);
$('shareFace').addEventListener('click', shareSelected);
$('copyFaceUrl').addEventListener('click', () => copyText($('faceUrl').value, $('copyFaceUrl')));
$('qrFaceOverlay').addEventListener('change', () => {
  if ($('faceUrl').value && selected >= 0) makeQr($('faceUrl').value, chain[selected]);
});
$('exportQr').addEventListener('click', exportFaceQr);
$('loadUrl').addEventListener('click', () => openShareUrl($('pasteUrl').value));
$('pasteUrl').addEventListener('keydown', event => {
  if (event.key === 'Enter') openShareUrl($('pasteUrl').value);
});
$('shareBook').addEventListener('click', () => {
  if (!bookmarks.length) {
    $('loadMessage').textContent = 'Save at least one face before sharing your book.';
    document.querySelector('.paste-share').scrollIntoView({
      behavior: 'smooth',
      block: 'center'
    });
    return;
  }
  const url = makeShareUrl({
    type: 'book',
    items: bookmarks.map(recordForShare)
  });
  $('pasteUrl').value = url;
  copyText(url, $('shareBook').querySelector('span'), 'Share saved book');
  $('loadMessage').textContent = 'Book link copied. Paste it anywhere, or open it here to test.';
});

updateFingerprint();
renderSelected();
renderChain();
renderBookmarks();
const initialShare = new URL(location.href).searchParams.get('share');
if (initialShare) {
  $('pasteUrl').value = location.href;
  try {
    applyShare(decodePayload(initialShare));
  } catch (error) {
    $('loadMessage').textContent = error.message || 'Could not open this share link.';
  }
}

function loadDrawingBook() {
  try {
    const items = JSON.parse(localStorage.getItem(DRAWING_BOOK_KEY) || '[]');
    return Array.isArray(items) ? items.map(normalizeDrawing).filter(Boolean).slice(0, 100) : [];
  } catch {
    return [];
  }
}

function normalizeDrawing(value) {
  if (!value || !Array.isArray(value.grid) || value.grid.length !== 16 || value.grid.some(row => !Array.isArray(row) || row.length !== 8)) return null;
  const grid = value.grid.map(row => row.map(cell => cell ? 1 : 0));
  const best = normalizeBlock(value.best);
  if (best) {
    const rawMatch = Number(value.best?.match);
    best.match = Number.isFinite(rawMatch) ? rawMatch : 0;
    if (typeof value.best?.n === 'string') best.n = value.best.n.slice(0, 80);
  }
  return {
    id: typeof value.id === 'string' ? value.id.slice(0, 80) : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: typeof value.name === 'string' ? value.name.trim().slice(0, 48) || 'Untitled pattern' : 'Untitled pattern',
    grid,
    best
  };
}

function persistDrawingBook() {
  try {
    localStorage.setItem(DRAWING_BOOK_KEY, JSON.stringify(savedDrawings));
  } catch {
    $('drawingStatus').textContent = 'Could not save patterns in this browser storage.';
  }
}

function paintDrawingCanvas() {
  const canvas = $('drawingCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const cell = canvas.width / 16;
  ctx.fillStyle = '#0e1a27';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (drawingTarget[y][Math.min(x, 15 - x)]) {
        ctx.fillStyle = `hsl(${(28 + y * 3 + x * 1.4) % 360}, 76%, 62%)`;
        ctx.fillRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
      }
    }
  }
  ctx.strokeStyle = 'rgba(205,218,224,.1)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 16; i++) {
    const pos = Math.round(i * cell) + .5;
    ctx.beginPath(); ctx.moveTo(pos, 0); ctx.lineTo(pos, canvas.height); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, pos); ctx.lineTo(canvas.width, pos); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(233,155,99,.65)';
  ctx.beginPath(); ctx.moveTo(canvas.width / 2, 0); ctx.lineTo(canvas.width / 2, canvas.height); ctx.stroke();
}

function drawOnGrid(event) {
  const canvas = $('drawingCanvas');
  const bounds = canvas.getBoundingClientRect();
  const x = Math.max(0, Math.min(15, Math.floor((event.clientX - bounds.left) / bounds.width * 16)));
  const y = Math.max(0, Math.min(15, Math.floor((event.clientY - bounds.top) / bounds.height * 16)));
  const sourceX = Math.min(x, 15 - x);
  if (drawingTarget[y][sourceX] === drawingPaintValue) return;
  drawingTarget[y][sourceX] = drawingPaintValue;
  paintDrawingCanvas();
  invalidateDrawingResult('Pattern changed. Resolve its balanced-ternary producer again.');
}

function showDrawingBest() {
  const face = $('drawingFace');
  if (!drawingBest) {
    const ctx = face.getContext('2d');
    ctx.fillStyle = '#0e1a27'; ctx.fillRect(0, 0, face.width, face.height);
    $('drawingMatch').textContent = 'No match yet';
    $('drawingHash').textContent = 'Start a search to find a match.';
    return;
  }
  draw(face, generators[1](drawingBest.digest), true);
  $('drawingMatch').textContent = `${drawingBest.match.toFixed(1)}% similar`;
  $('drawingHash').textContent = `0x${drawingBest.hash}`;
}

function invalidateDrawingResult(message) {
  drawingSession++;
  drawingBest = null;
  drawingSearching = false;
  $('findDrawing').classList.remove('is-mining');
  $('findDrawing').querySelector('span:nth-child(2)').textContent = 'Find this pattern';
  $('findDrawing').querySelector('.button-symbol').textContent = '▶';
  $('drawingName').disabled = false;
  showDrawingBest();
  if (message) $('drawingStatus').textContent = message;
}

function drawingPayload(drawing) {
  return { type: 'drawing', name: drawing.name, grid: drawing.grid, best: drawing.best || null };
}

function openDrawingPayload(payload) {
  const normalized = normalizeDrawing({ name: payload.name, grid: payload.grid, best: payload.best, id: payload.id });
  if (!normalized) throw new Error('This drawing link is incomplete or damaged.');
  invalidateDrawingResult();
  drawingTarget = normalized.grid;
  $('drawingName').value = normalized.name;
  if (normalized.best) {
    const storedMatch = Number.isFinite(Number(normalized.best.match)) ? Number(normalized.best.match) : Number(payload.match);
    drawingBest = { ...normalized.best, match: Number.isFinite(storedMatch) ? storedMatch : 0 };
  } else {
    drawingBest = null;
  }
  paintDrawingCanvas();
  showDrawingBest();
  $('drawingSharePanel').hidden = true;
  $('drawingSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function currentDrawingRecord() {
  return normalizeDrawing({ name: $('drawingName').value, grid: drawingTarget, best: drawingBest, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` });
}

function renderDrawingBook() {
  const target = $('drawingBook');
  if (!target) return;
  target.replaceChildren();
  $('drawingCount').textContent = savedDrawings.length;
  savedDrawings.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'drawing-book-item';
    const thumb = document.createElement('canvas'); thumb.width = thumb.height = 64;
    const tctx = thumb.getContext('2d');
    tctx.fillStyle = '#0e1a27'; tctx.fillRect(0, 0, 64, 64);
    const size = 4;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (item.grid[y][Math.min(x, 15 - x)]) {
      tctx.fillStyle = '#e99b63'; tctx.fillRect(x * size, y * size, size - .5, size - .5);
    }
    const details = document.createElement('div');
    const name = document.createElement('strong'); name.textContent = item.name;
    const note = document.createElement('small'); note.textContent = item.best ? `${item.best.hash.slice(0, 12)}… · saved pattern` : 'Named mirrored drawing';
    details.append(name, note);
    const open = document.createElement('button'); open.className = 'small-action'; open.type = 'button'; open.textContent = 'Open';
    open.addEventListener('click', () => openDrawingPayload({ ...item, match: item.best?.match ?? 0 }));
    const share = document.createElement('button'); share.className = 'small-action'; share.type = 'button'; share.textContent = 'Share';
    share.addEventListener('click', () => shareNamedDrawing(item));
    const remove = document.createElement('button'); remove.className = 'small-action drawing-remove'; remove.type = 'button'; remove.textContent = 'Remove';
    remove.addEventListener('click', () => { savedDrawings.splice(index, 1); persistDrawingBook(); renderDrawingBook(); });
    row.append(thumb, details, open, share, remove);
    target.append(row);
  });
}

function shareNamedDrawing(drawing) {
  const payload = { ...drawingPayload(drawing), id: drawing.id, match: drawing.best?.match || 0 };
  const url = makeShareUrl(payload);
  $('drawingUrl').value = url;
  $('drawingSharePanel').hidden = false;
  $('drawingSharePanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function searchDrawing(runId) {
  if (!drawingSearching || runId !== drawingSession) return;
  const name = $('drawingName').value.trim() || 'Untitled pattern';
  const seedKey = Uint8Array.from(await digest(`balanced-producer-fibre-v1|${name}`));
  if (!drawingSearching || runId !== drawingSession) return;
  const mapped = exactBalancedProducerDigest(seedKey, drawingTarget);
  drawingBest = {
    n: mapped.address.toString(),
    digest: [...mapped.digestBytes],
    hash: toHex(mapped.digestBytes),
    match: 100
  };
  drawingTries = 1;
  showDrawingBest();
  drawingSearching = false;
  $('findDrawing').classList.remove('is-mining');
  $('findDrawing').querySelector('span:nth-child(2)').textContent = 'Find this pattern';
  $('findDrawing').querySelector('.button-symbol').textContent = '▶';
  $('drawingName').disabled = false;
  $('drawingStatus').textContent = 'Exact balanced-ternary producer resolved in 1 pass.';
}

function setDrawingSearching(next) {
  drawingSearching = next;
  drawingSession++;
  const button = $('findDrawing');
  button.classList.toggle('is-mining', next);
  button.querySelector('span:nth-child(2)').textContent = next ? 'Stop searching' : 'Find this pattern';
  button.querySelector('.button-symbol').textContent = next ? '■' : '▶';
  if (next) {
    if (!window.crypto || !crypto.subtle) { setDrawingSearching(false); $('drawingStatus').textContent = 'Secure hashing is unavailable. Try a modern browser over HTTPS.'; return; }
    drawingBest = null;
    drawingTries = 0;
    showDrawingBest();
    $('drawingName').disabled = true;
    searchDrawing(drawingSession);
  } else {
    $('drawingName').disabled = false;
    if (drawingBest) $('drawingStatus').textContent = `Search paused · ${drawingTries.toLocaleString()} hashes tried. Best match: ${drawingBest.match.toFixed(1)}%.`;
  }
}

$('drawingCanvas').addEventListener('pointerdown', event => { event.preventDefault(); $('drawingCanvas').setPointerCapture(event.pointerId); drawOnGrid(event); });
$('drawingCanvas').addEventListener('pointermove', event => { if (event.buttons) drawOnGrid(event); });
$('drawMode').addEventListener('click', () => {
  drawingPaintValue = drawingPaintValue ? 0 : 1;
  $('drawMode').textContent = drawingPaintValue ? '✦ Draw' : '⌫ Erase';
  $('drawMode').setAttribute('aria-pressed', String(Boolean(drawingPaintValue)));
});
$('clearDrawing').addEventListener('click', () => {
  drawingTarget = Array.from({ length: 16 }, () => Array(8).fill(0));
  paintDrawingCanvas();
  invalidateDrawingResult('Pattern cleared. Resolve its balanced-ternary producer again.');
});
$('findDrawing').addEventListener('click', () => setDrawingSearching(!drawingSearching));
$('saveDrawing').addEventListener('click', () => {
  const item = currentDrawingRecord();
  if (savedDrawings.some(saved => saved.name === item.name && JSON.stringify(saved.grid) === JSON.stringify(item.grid))) {
    $('drawingStatus').textContent = 'That named pattern is already in your collection.';
    return;
  }
  savedDrawings.unshift(item); persistDrawingBook(); renderDrawingBook();
  $('drawingStatus').textContent = `“${item.name}” saved to your pattern book on this device.`;
});
$('shareDrawing').addEventListener('click', () => shareNamedDrawing({ ...currentDrawingRecord(), best: drawingBest ? { ...drawingBest, match: drawingBest.match } : null }));
$('copyDrawingUrl').addEventListener('click', () => copyText($('drawingUrl').value, $('copyDrawingUrl')));
$('shareDrawingBook').addEventListener('click', () => {
  if (!savedDrawings.length) { $('drawingStatus').textContent = 'Save at least one named drawing before sharing your pattern book.'; return; }
  const url = makeShareUrl({ type: 'drawings', items: savedDrawings });
  $('drawingUrl').value = url;
  $('drawingSharePanel').hidden = false;
  $('drawingStatus').textContent = 'Your named pattern book link is ready to copy.';
  $('drawingSharePanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('drawingName').addEventListener('input', () => {
  invalidateDrawingResult('Name changed. Resolve its balanced-ternary producer again.');
});
paintDrawingCanvas();
showDrawingBest();
renderDrawingBook();
