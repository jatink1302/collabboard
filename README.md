# CollabBoard

A real-time collaborative whiteboard built with React, FastAPI, WebSockets, and Redis. Multiple users can draw simultaneously in shared rooms with conflict-free state synchronization, live cursor tracking, and persistent canvas replay.

## Architecture

```
+------------------+     WebSocket      +----------------------+
|  React Frontend  |<------------------>|   FastAPI Backend    |
|  Canvas + UI     |                    |   WebSocket Server   |
+------------------+                    +----------+-----------+
                                                   |
                                         +---------v---------+
                                         |      Redis        |
                                         |  Session + State  |
                                         +-------------------+
```

## How It Works

Each drawing session operates in an isolated room. When a user draws, the event is sent to the server over WebSocket, assigned a monotonic version number, and broadcast to all other room members. New joiners receive the full event log and replay the canvas state deterministically, ensuring every client converges to the same view regardless of when they joined.

Concurrent draw events are handled using operational transform: if two users draw at the same version, both operations are preserved and ordered by server-assigned version. The client applies optimistic updates immediately and reconciles with the server acknowledgment.

## Features

- WebSocket room management with isolated canvas state per room
- Operational transform conflict resolution with monotonic version numbering
- Optimistic UI updates with server-side acknowledgment and version reconciliation
- Live cursor tracking with per-user color assignment and username labels
- User presence broadcasting: join and leave events propagate instantly
- Deterministic canvas replay for late-joining users
- In-room chat sidebar
- Four drawing tools: pen, eraser, rectangle, circle/ellipse
- Event log compaction at 2,000 events to bound memory usage
- WebSocket reconnect with 2-second backoff on disconnect
- Redis state persistence with in-memory fallback for development
- Docker Compose one-command deployment

## Getting Started

Requires Docker and Docker Compose.

```bash
git clone https://github.com/your-username/collabboard
cd collabboard
docker compose up --build
```

Open http://localhost:3000 in two browser tabs. Draw in one and watch it appear in the other in real time.

- Frontend: http://localhost:3000
- Backend API: http://localhost:8000
- API docs: http://localhost:8000/docs

## Manual Setup

```bash
# Backend
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000

# Frontend (separate terminal)
cd frontend
npm install
npm run start
```

## Deployment

To deploy to AWS:

```bash
aws ecr get-login-password | docker login --username AWS --password-stdin <ecr-url>
docker build -t collabboard-backend ./backend
docker tag collabboard-backend:latest <ecr-url>/collabboard-backend:latest
docker push <ecr-url>/collabboard-backend:latest
```

Set REACT_APP_WS_URL to your backend public WebSocket URL before building the frontend image.

## API Reference

### REST Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /health | Service health check |
| GET | /room/{room_id}/stats | Room stats and connected users |
| GET | /rooms | List all active rooms |

### WebSocket: WS /ws/{room_id}/{user_id}

Client to server:

```json
{ "type": "draw", "tool": "pen", "color": "#4f9cf9", "points": [{"x": 100, "y": 200}], "version": 42 }
{ "type": "cursor", "x": 120, "y": 340 }
{ "type": "clear" }
{ "type": "chat", "message": "Hello" }
{ "type": "ping" }
```

Server to client:

```json
{ "type": "init", "events": [...], "version": 42, "users": [...], "your_id": "...", "color": "..." }
{ "type": "draw", "event": {...}, "version": 43 }
{ "type": "ack", "event_id": "abc123", "version": 43 }
{ "type": "cursor", "user_id": "...", "username": "...", "x": 120, "y": 340 }
{ "type": "user_joined", "user": {...} }
{ "type": "user_left", "user_id": "..." }
```

## Performance

- Cursor events are throttled to every 5th mouse move to reduce WebSocket traffic
- Event log compaction prevents unbounded memory growth in long-lived rooms
- WebSocket reconnects automatically with 2-second backoff on disconnect
- Nginx serves the production React build

## Tech Stack

- Frontend: React 18, HTML5 Canvas API, WebSocket API, Vite
- Backend: Python 3.11, FastAPI, WebSockets, asyncio
- State: Redis 7
- Infrastructure: Docker, Docker Compose, Nginx

## Project Structure

```
collabboard/
  backend/
    main.py              WebSocket server and REST API
    requirements.txt
    Dockerfile
  frontend/
    src/
      App.jsx            Main application component
      main.jsx           Entry point
    index.html
    vite.config.js
    package.json
    Dockerfile
  docker-compose.yml
  README.md
```

## Author

Jatin Kumar
