# PixelPlace

A collaborative pixel canvas where multiple clients on different devices can draw on the same board in real time.

## What this version uses

- **Express** to serve the webpage
- **WebSockets** for live multiplayer updates
- **Optional MongoDB** persistence through Mongoose
- **In-memory fallback** when no `MONGODB_URI` is provided

That means you can:

- run it locally right away with no database
- push it to a GitHub repository cleanly
- deploy it later to Render, Railway, Fly.io, or another Node host

## Project structure

```text
.
|- index.html
|- client.js
|- src/
|  |- server.js
|- package.json
|- .env.example
```

## Run locally

```bash
npm install
cp .env.example .env
npm run dev
```

Then open:

```text
http://localhost:3000
```

If you want other devices on the same Wi-Fi to connect, use your computer's LAN IP:

```text
http://YOUR_LOCAL_IP:3000
```

The server listens on `0.0.0.0`, so phones, tablets, and laptops on the same network can join.

## Environment variables

- `PORT`: HTTP and WebSocket port
- `MONGODB_URI`: optional MongoDB connection string
- `BOARD_WIDTH`: width of the board
- `BOARD_HEIGHT`: height of the board
- `COOLDOWN_MS`: delay between pixel placements per user
- `SNAPSHOT_LIMIT`: max number of pixels returned to a newly connected client

## WebSocket protocol

### Server -> client

`welcome`

```json
{
  "type": "welcome",
  "userId": "...",
  "board": { "width": 200, "height": 200 },
  "cooldownMs": 10000
}
```

`snapshot`

```json
{
  "type": "snapshot",
  "pixels": [
    { "x": 1, "y": 2, "color": "#ff4500", "placedBy": "user-id", "updatedAt": "2026-04-28T00:00:00.000Z" }
  ]
}
```

`pixel`

```json
{
  "type": "pixel",
  "pixel": { "x": 1, "y": 2, "color": "#ff4500", "placedBy": "user-id", "updatedAt": "2026-04-28T00:00:00.000Z" }
}
```

`place_rejected`

```json
{
  "type": "place_rejected",
  "reason": "COOLDOWN",
  "retryInMs": 7321
}
```

`presence`

```json
{
  "type": "presence",
  "userCount": 3
}
```

### Client -> server

`hello`

```json
{ "type": "hello", "userId": "previous-user-id" }
```

`placePixel`

```json
{ "type": "placePixel", "x": 10, "y": 20, "color": "#00ff00" }
```

## Put it on GitHub

1. Create a new repository on GitHub.
2. Copy these files into the repo.
3. Commit and push:

```bash
git init
git add .
git commit -m "Initial PixelPlace setup"
git branch -M main
git remote add origin YOUR_GITHUB_REPO_URL
git push -u origin main
```

## Deploying from GitHub

Any Node host that supports WebSockets will work.

### Render example

- Create a **Web Service** from your GitHub repo
- Build command: `npm install`
- Start command: `npm start`
- Add environment variables from `.env.example`
- Optional: add `MONGODB_URI` if you want persistence after restarts

### Railway example

- Create a project from your GitHub repo
- Railway usually detects Node automatically
- Set `npm start` as the start command if needed
- Add environment variables

## Notes

- **GitHub Pages alone will not run this app**, because GitHub Pages only hosts static files and cannot run your WebSocket server.
- You can still keep the code in a GitHub repository, but the server must run on a platform that supports Node.js.
- Without MongoDB, the board resets when the server restarts.
