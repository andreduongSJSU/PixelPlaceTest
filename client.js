const el = (id) => document.getElementById(id);

const statusEl = el('status');
const cooldownEl = el('cooldown');
const selectedColorEl = el('selectedColor');
const colorChipEl = el('colorChip');
const userIdEl = el('userId');
const logEl = el('log');
const paletteEl = el('palette');
const randomBtn = el('randomBtn');
const pixelCountEl = el('pixelCount');
const userCountEl = el('userCount');
const canvas = el('board');
const ctx = canvas.getContext('2d', { alpha: false });

let boardWidth = 200;
let boardHeight = 200;
let cooldownMs = 10000;
let cooldownUntil = 0;
let userId = null;
let selectedColor = '#ff4500';
let reconnectTimer = null;
let ws = null;
const pixelMap = new Map();

const palette = [
  '#6D001A', '#BE0039', '#FF4500', '#FFA800', '#FFD635', '#FFF8B8',
  '#00A368', '#00CC78', '#7EED56', '#00756F', '#009EAA', '#00CCC0',
  '#2450A4', '#3690EA', '#51E9F4', '#493AC1', '#6A5CFF', '#94B3FF',
  '#811E9F', '#B44AC0', '#E4ABFF', '#DE107F', '#FF3881', '#FF99AA',
  '#6D482F', '#9C6926', '#FFB470', '#000000', '#515252', '#898D90',
  '#D4D7D9', '#FFFFFF'
];

function log(line) {
  const t = new Date().toISOString().slice(11, 19);
  const div = document.createElement('div');
  div.textContent = `[${t}] ${line}`;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(ok, text) {
  statusEl.textContent = text;
  statusEl.classList.toggle('ok', ok);
  statusEl.classList.toggle('bad', !ok);
}

function setSelectedColor(color) {
  selectedColor = color.toLowerCase();
  selectedColorEl.textContent = selectedColor.toUpperCase();
  colorChipEl.style.background = selectedColor;
  for (const btn of paletteEl.querySelectorAll('button[data-color]')) {
    btn.classList.toggle('selected', btn.dataset.color === selectedColor);
  }
}

function renderPalette() {
  paletteEl.innerHTML = '';
  for (const color of palette) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch';
    btn.style.background = color;
    btn.dataset.color = color.toLowerCase();
    btn.title = color;
    btn.addEventListener('click', () => setSelectedColor(color));
    paletteEl.appendChild(btn);
  }
  setSelectedColor(selectedColor);
}

function clearBoard() {
  ctx.imageSmoothingEnabled = false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function drawPixel(x, y, color) {
  const scaleX = canvas.width / boardWidth;
  const scaleY = canvas.height / boardHeight;
  ctx.fillStyle = color;
  ctx.fillRect(Math.floor(x * scaleX), Math.floor(y * scaleY), Math.ceil(scaleX), Math.ceil(scaleY));
}

function redrawBoard() {
  clearBoard();
  for (const pixel of pixelMap.values()) {
    drawPixel(pixel.x, pixel.y, pixel.color);
  }
  pixelCountEl.textContent = String(pixelMap.size);
}

function applyPixel(pixel) {
  if (!pixel || typeof pixel.x !== 'number' || typeof pixel.y !== 'number' || typeof pixel.color !== 'string') return;
  pixelMap.set(`${pixel.x},${pixel.y}`, {
    x: pixel.x,
    y: pixel.y,
    color: pixel.color.toLowerCase()
  });
  drawPixel(pixel.x, pixel.y, pixel.color);
  pixelCountEl.textContent = String(pixelMap.size);
}

function applySnapshot(pixels) {
  pixelMap.clear();
  for (const pixel of pixels) {
    if (typeof pixel?.x === 'number' && typeof pixel?.y === 'number' && typeof pixel?.color === 'string') {
      pixelMap.set(`${pixel.x},${pixel.y}`, {
        x: pixel.x,
        y: pixel.y,
        color: pixel.color.toLowerCase()
      });
    }
  }
  redrawBoard();
}

function canvasToBoardXY(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const px = (clientX - rect.left) / rect.width;
  const py = (clientY - rect.top) / rect.height;
  return {
    x: Math.max(0, Math.min(boardWidth - 1, Math.floor(px * boardWidth))),
    y: Math.max(0, Math.min(boardHeight - 1, Math.floor(py * boardHeight)))
  };
}

function updateCooldownUI() {
  const remaining = Math.max(0, cooldownUntil - Date.now());
  cooldownEl.textContent = remaining === 0 ? 'ready' : `${(remaining / 1000).toFixed(1)}s`;
}

function handleMessage(msg) {
  if (msg.type === 'welcome') {
    userId = msg.userId;
    boardWidth = msg.board?.width ?? boardWidth;
    boardHeight = msg.board?.height ?? boardHeight;
    cooldownMs = msg.cooldownMs ?? cooldownMs;
    userIdEl.textContent = userId;
    localStorage.setItem('pixelplace:userId', userId);
    clearBoard();
    log(`Connected as ${userId}`);
    return;
  }

  if (msg.type === 'hello_ack') {
    userId = msg.userId;
    userIdEl.textContent = userId;
    localStorage.setItem('pixelplace:userId', userId);
    log(`Resumed ${userId}`);
    return;
  }

  if (msg.type === 'snapshot') {
    applySnapshot(Array.isArray(msg.pixels) ? msg.pixels : []);
    log(`Snapshot applied (${pixelMap.size} pixels)`);
    return;
  }

  if (msg.type === 'pixel') {
    applyPixel(msg.pixel);
    return;
  }

  if (msg.type === 'presence') {
    userCountEl.textContent = String(msg.userCount ?? 0);
    return;
  }

  if (msg.type === 'place_rejected') {
    if (msg.reason === 'COOLDOWN' && typeof msg.retryInMs === 'number') {
      cooldownUntil = Date.now() + Math.max(0, msg.retryInMs);
    }
    log(`Rejected: ${msg.reason}`);
    return;
  }

  if (msg.type === 'error') {
    log(`Error: ${msg.code ?? 'UNKNOWN'} ${msg.message ?? ''}`.trim());
  }
}

function connect() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}`);

  ws.addEventListener('open', () => {
    setStatus(true, 'Connected');
    log('WebSocket connected');

    const saved = localStorage.getItem('pixelplace:userId');
    if (saved) {
      ws.send(JSON.stringify({ type: 'hello', userId: saved }));
    }
  });

  ws.addEventListener('close', () => {
    setStatus(false, 'Disconnected');
    userCountEl.textContent = '0';
    log('WebSocket disconnected. Reconnecting...');
    reconnectTimer = setTimeout(connect, 1000);
  });

  ws.addEventListener('message', (ev) => {
    try {
      handleMessage(JSON.parse(ev.data));
    } catch {
      log('Ignored malformed server message');
    }
  });
}

canvas.addEventListener('click', (ev) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (Date.now() < cooldownUntil) return;

  const { x, y } = canvasToBoardXY(ev.clientX, ev.clientY);
  const optimisticPixel = { x, y, color: selectedColor };
  applyPixel(optimisticPixel);
  cooldownUntil = Date.now() + cooldownMs;
  ws.send(JSON.stringify({ type: 'placePixel', x, y, color: selectedColor }));
});

randomBtn.addEventListener('click', () => {
  const color = palette[Math.floor(Math.random() * palette.length)];
  setSelectedColor(color);
});

renderPalette();
clearBoard();
updateCooldownUI();
setInterval(updateCooldownUI, 100);
connect();
