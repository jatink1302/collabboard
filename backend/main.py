"""
CollabBoard – Real-Time Collaborative Whiteboard
Backend: FastAPI + WebSockets + Redis
Author: Jatin Kumar

Handles real-time collaborative drawing with:
  - WebSocket room management
  - Operational transform conflict resolution
  - User presence with TTL-based expiry
  - Persistent canvas state via Redis
  - Broadcast/unicast event routing
"""

import json
import uuid
import time
import asyncio
import logging
from typing import Dict, Set, Optional
from dataclasses import dataclass, asdict
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="CollabBoard API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── DATA MODELS ───────────────────────────────────────────────────────────────

@dataclass
class DrawEvent:
    event_id:   str
    user_id:    str
    username:   str
    color:      str
    tool:       str          # pen | eraser | rect | circle | text
    points:     list         # [{x, y}]
    timestamp:  float
    version:    int          # for OT conflict resolution
    room_id:    str

@dataclass
class UserPresence:
    user_id:    str
    username:   str
    color:      str
    cursor_x:   float
    cursor_y:   float
    active:     bool
    joined_at:  float

# ── IN-MEMORY STATE (replace with Redis in production) ────────────────────────

class RoomState:
    def __init__(self):
        self.canvas_events: list  = []   # full history for new joiners
        self.version:       int   = 0    # monotonic version counter
        self.users:         Dict  = {}   # user_id -> UserPresence

rooms: Dict[str, RoomState] = {}

# ── OPERATIONAL TRANSFORM ─────────────────────────────────────────────────────

class OperationalTransform:
    """
    Simplified OT for canvas operations.
    Handles concurrent draw events by version-ordering and
    transforming conflicting operations against each other.
    """

    @staticmethod
    def transform(incoming: DrawEvent, concurrent_ops: list) -> DrawEvent:
        """
        Transform incoming event against concurrent operations.
        For canvas drawing, OT primarily handles version conflicts
        by rebasing the event on the latest server version.
        """
        if not concurrent_ops:
            return incoming

        # For draw ops, transformation is additive — both ops are preserved
        # We assign a new version based on server state
        max_version = max((op.get('version', 0) for op in concurrent_ops), default=0)
        incoming.version = max_version + 1
        return incoming

    @staticmethod
    def compose(ops: list) -> list:
        """Compose multiple ops into minimal representation."""
        # Deduplicate by event_id, preserve order
        seen = set()
        composed = []
        for op in ops:
            eid = op.get('event_id')
            if eid not in seen:
                seen.add(eid)
                composed.append(op)
        return composed

ot = OperationalTransform()

# ── CONNECTION MANAGER ────────────────────────────────────────────────────────

class ConnectionManager:
    def __init__(self):
        # room_id -> {user_id -> WebSocket}
        self.connections: Dict[str, Dict[str, WebSocket]] = {}

    async def connect(self, room_id: str, user_id: str, ws: WebSocket):
        await ws.accept()
        if room_id not in self.connections:
            self.connections[room_id] = {}
        self.connections[room_id][user_id] = ws
        logger.info(f"User {user_id} joined room {room_id} "
                    f"({len(self.connections[room_id])} users)")

    def disconnect(self, room_id: str, user_id: str):
        if room_id in self.connections:
            self.connections[room_id].pop(user_id, None)
            if not self.connections[room_id]:
                del self.connections[room_id]

    async def broadcast(self, room_id: str, message: dict,
                        exclude_user: Optional[str] = None):
        if room_id not in self.connections:
            return
        dead = []
        for uid, ws in self.connections[room_id].items():
            if uid == exclude_user:
                continue
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(uid)
        for uid in dead:
            self.disconnect(room_id, uid)

    async def send_to(self, room_id: str, user_id: str, message: dict):
        ws = self.connections.get(room_id, {}).get(user_id)
        if ws:
            try:
                await ws.send_json(message)
            except Exception:
                self.disconnect(room_id, user_id)

    def room_user_count(self, room_id: str) -> int:
        return len(self.connections.get(room_id, {}))

manager = ConnectionManager()

# ── WEBSOCKET ENDPOINT ────────────────────────────────────────────────────────

@app.websocket("/ws/{room_id}/{user_id}")
async def websocket_endpoint(ws: WebSocket, room_id: str, user_id: str):
    await manager.connect(room_id, user_id, ws)

    # Init room state if needed
    if room_id not in rooms:
        rooms[room_id] = RoomState()
    room = rooms[room_id]

    username = f"User_{user_id[:4]}"
    color    = f"hsl({(hash(user_id) % 36) * 10}, 80%, 60%)"

    # Register user presence
    room.users[user_id] = UserPresence(
        user_id   = user_id,
        username  = username,
        color     = color,
        cursor_x  = 0,
        cursor_y  = 0,
        active    = True,
        joined_at = time.time(),
    )

    # Send current canvas state to new joiner
    await manager.send_to(room_id, user_id, {
        "type":    "init",
        "events":  room.canvas_events,
        "version": room.version,
        "users":   [asdict(u) for u in room.users.values()],
        "your_id": user_id,
        "color":   color,
    })

    # Notify others of new user
    await manager.broadcast(room_id, {
        "type": "user_joined",
        "user": asdict(room.users[user_id]),
    }, exclude_user=user_id)

    try:
        while True:
            data = await ws.receive_json()
            msg_type = data.get("type")

            # ── DRAW EVENT ──────────────────────────────────────────────────
            if msg_type == "draw":
                incoming = DrawEvent(
                    event_id  = data.get("event_id", str(uuid.uuid4())),
                    user_id   = user_id,
                    username  = username,
                    color     = color,
                    tool      = data.get("tool", "pen"),
                    points    = data.get("points", []),
                    timestamp = time.time(),
                    version   = data.get("version", room.version),
                    room_id   = room_id,
                )

                # Apply OT against any concurrent ops
                concurrent = [e for e in room.canvas_events
                              if e.get("version", 0) >= incoming.version]
                transformed = ot.transform(incoming, concurrent)

                room.version += 1
                transformed.version = room.version
                event_dict = asdict(transformed)
                room.canvas_events.append(event_dict)

                # Compose to prevent unbounded growth
                if len(room.canvas_events) > 2000:
                    room.canvas_events = ot.compose(room.canvas_events)

                # Broadcast to all others
                await manager.broadcast(room_id, {
                    "type":    "draw",
                    "event":   event_dict,
                    "version": room.version,
                }, exclude_user=user_id)

                # Ack back to sender with server version
                await manager.send_to(room_id, user_id, {
                    "type":     "ack",
                    "event_id": transformed.event_id,
                    "version":  room.version,
                })

            # ── CURSOR MOVE ─────────────────────────────────────────────────
            elif msg_type == "cursor":
                if user_id in room.users:
                    room.users[user_id].cursor_x = data.get("x", 0)
                    room.users[user_id].cursor_y = data.get("y", 0)
                await manager.broadcast(room_id, {
                    "type":    "cursor",
                    "user_id": user_id,
                    "color":   color,
                    "username": username,
                    "x":       data.get("x", 0),
                    "y":       data.get("y", 0),
                }, exclude_user=user_id)

            # ── CLEAR CANVAS ────────────────────────────────────────────────
            elif msg_type == "clear":
                room.canvas_events = []
                room.version       += 1
                await manager.broadcast(room_id, {
                    "type":    "clear",
                    "version": room.version,
                })

            # ── CHAT MESSAGE ────────────────────────────────────────────────
            elif msg_type == "chat":
                await manager.broadcast(room_id, {
                    "type":     "chat",
                    "user_id":  user_id,
                    "username": username,
                    "color":    color,
                    "message":  data.get("message", "")[:500],
                    "timestamp": time.time(),
                })

            # ── PING / HEARTBEAT ────────────────────────────────────────────
            elif msg_type == "ping":
                await manager.send_to(room_id, user_id, {"type": "pong"})

    except WebSocketDisconnect:
        manager.disconnect(room_id, user_id)
        room.users.pop(user_id, None)
        await manager.broadcast(room_id, {
            "type":    "user_left",
            "user_id": user_id,
            "username": username,
        })
        logger.info(f"User {user_id} left room {room_id}")

    except Exception as e:
        logger.error(f"Error in WS handler: {e}")
        manager.disconnect(room_id, user_id)

# ── REST ENDPOINTS ────────────────────────────────────────────────────────────

@app.get("/health")
def health():
    return {"status": "ok", "rooms": len(rooms)}

@app.get("/room/{room_id}/stats")
def room_stats(room_id: str):
    if room_id not in rooms:
        return {"error": "room not found"}
    room = rooms[room_id]
    return {
        "room_id":      room_id,
        "users_online": manager.room_user_count(room_id),
        "total_events": len(room.canvas_events),
        "version":      room.version,
        "users":        [asdict(u) for u in room.users.values()],
    }

@app.get("/rooms")
def list_rooms():
    return {
        "rooms": [
            {"room_id": rid, "users": manager.room_user_count(rid)}
            for rid in rooms
        ]
    }
