import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import mongoose from 'mongoose';
import { WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT || 3000);
const BOARD_WIDTH = clampInt(process.env.BOARD_WIDTH, 200, 1, 1000);
const BOARD_HEIGHT = clampInt(process.env.BOARD_HEIGHT, 200, 1, 1000);
const COOLDOWN_MS = clampInt(process.env.COOLDOWN_MS, 10000, 0, 3600000);
const SNAPSHOT_LIMIT = clampInt(process.env.SNAPSHOT_LIMIT, 50000, 1, 500000);
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();

const app = express();
app.use(express.json());
app.use(express.static(rootDir));

const boardState = new Map();
const cooldowns = new Map();
const wsUsers = new WeakMap();
let PixelModel = null;
let persistenceMode = 'memory';

async function initPersistence() {
  if (!MONGODB_URI) {
    console.log('No MONGODB_URI set. Using in-memory board state.');
    return;
  }

  try {
    await mongoose.connect(MONGODB_URI);

    const pixelSchema = new mongoose.Schema(
      {
        x: { type: Number, required: true, min: 0 },
        y: { type: Number, required: true, min: 0 },
        color: { type: String, required: true },
        placedBy: { type: String, required: true }
      },
      { timestamps: true }
    );

    pixelSchema.index({ x: 1, y: 1 }, { unique: true });
    PixelModel = mongoose.models.Pixel || mongoose.model('Pixel', pixelSchema);

    const rows = await PixelModel.find({}).limit(SNAPSHOT_LIMIT).lean();
    for (const row of rows) {
      boardState.set(pixelKey(row.x, row.y), toPixelDto(row));
    }

    persistenceMode = 'mongodb';
    console.log(`Connected to MongoDB. Loaded ${boardState.size} saved pixels.`);
  } catch (error) {
    console.error('MongoDB unavailable. Falling back to memory mode.');
    console.error(error?.message || error);
  }
}

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    persistenceMode,
    board: { width: BOARD_WIDTH, height: BOARD_HEIGHT },
    connectedClients: wss.clients.size
  });
});

app.get('/board', (_req, res) => {
  res.json({
    board: { width: BOARD_WIDTH, height: BOARD_HEIGHT },
    pixels: getSnapshot()
  });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(rootDir, 'index.html'));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const userId = crypto.randomUUID();
  wsUsers.set(ws, { userId });

  sendJson(ws, {
    type: 'welcome',
    userId,
    board: { width: BOARD_WIDTH, height: BOARD_HEIGHT },
    cooldownMs: COOLDOWN_MS
  });

  sendJson(ws, {
    type: 'snapshot',
    pixels: getSnapshot()
  });

  sendPresence();

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Invalid JSON payload.' });
      return;
    }

    if (!msg || typeof msg !== 'object') {
      sendJson(ws, { type: 'error', code: 'BAD_MESSAGE', message: 'Message must be an object.' });
      return;
    }

    if (msg.type === 'hello') {
      const requestedId = normalizeUserId(msg.userId);
      if (requestedId) {
        wsUsers.set(ws, { userId: requestedId });
        sendJson(ws, { type: 'hello_ack', userId: requestedId });
      }
      return;
    }

    if (msg.type === 'placePixel') {
      await handlePlacePixel(ws, msg);
      return;
    }

    sendJson(ws, { type: 'error', code: 'UNKNOWN_TYPE', message: `Unknown message type: ${msg.type}` });
  });

  ws.on('close', () => {
    sendPresence();
  });
});

await initPersistence();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`PixelPlace listening on http://0.0.0.0:${PORT}`);
});

async function handlePlacePixel(ws, msg) {
  const session = wsUsers.get(ws) || { userId: crypto.randomUUID() };
  const userId = session.userId;

  const x = Number(msg.x);
  const y = Number(msg.y);
  const color = normalizeColor(msg.color);

  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= BOARD_WIDTH || y < 0 || y >= BOARD_HEIGHT) {
    sendJson(ws, { type: 'error', code: 'BAD_COORDS', message: 'Pixel coordinates are out of bounds.' });
    return;
  }

  if (!color) {
    sendJson(ws, { type: 'error', code: 'BAD_COLOR', message: 'Color must be a hex value like #ff4500.' });
    return;
  }

  const now = Date.now();
  const nextAllowedAt = cooldowns.get(userId) || 0;
  if (now < nextAllowedAt) {
    sendJson(ws, {
      type: 'place_rejected',
      reason: 'COOLDOWN',
      retryInMs: nextAllowedAt - now
    });
    return;
  }

  cooldowns.set(userId, now + COOLDOWN_MS);

  const pixel = {
    x,
    y,
    color,
    placedBy: userId,
    updatedAt: new Date(now).toISOString()
  };

  boardState.set(pixelKey(x, y), pixel);

  if (PixelModel) {
    try {
      await PixelModel.findOneAndUpdate(
        { x, y },
        { x, y, color, placedBy: userId },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (error) {
      console.error('Failed to persist pixel:', error?.message || error);
    }
  }

  broadcast({ type: 'pixel', pixel });
}

function sendPresence() {
  broadcast({ type: 'presence', userCount: wss.clients.size });
}

function getSnapshot() {
  return Array.from(boardState.values()).slice(0, SNAPSHOT_LIMIT);
}

function broadcast(payload) {
  const data = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(data);
    }
  }
}

function sendJson(ws, payload) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function pixelKey(x, y) {
  return `${x},${y}`;
}

function normalizeColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, a, b, c] = trimmed;
    return `#${a}${a}${b}${b}${c}${c}`.toLowerCase();
  }
  return null;
}

function normalizeUserId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) return null;
  return trimmed.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100) || null;
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function toPixelDto(row) {
  return {
    x: row.x,
    y: row.y,
    color: row.color,
    placedBy: row.placedBy,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : new Date(row.updatedAt).toISOString()
  };
}
