import { useState, useEffect, useRef, useCallback } from "react";

const WS_URL = process.env.REACT_APP_WS_URL || "ws://localhost:8000";
const COLORS  = ["#f97316","#4f9cf9","#00d4aa","#a78bfa","#f43f5e","#fbbf24","#34d399","#60a5fa"];
const TOOLS   = ["pen","eraser","rect","circle"];

// ── UTILITIES ────────────────────────────────────────────────────────────────

function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

function getPos(e, canvas) {
  const rect = canvas.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  return { x: clientX - rect.left, y: clientY - rect.top };
}

// ── CANVAS RENDERER ───────────────────────────────────────────────────────────

function renderEvent(ctx, event) {
  if (!event.points || event.points.length === 0) return;
  ctx.save();

  if (event.tool === "eraser") {
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "rgba(0,0,0,1)";
    ctx.lineWidth   = 24;
  } else {
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = event.color;
    ctx.lineWidth   = event.tool === "pen" ? 3 : 2;
  }

  ctx.lineCap  = "round";
  ctx.lineJoin = "round";

  if (event.tool === "pen" || event.tool === "eraser") {
    ctx.beginPath();
    ctx.moveTo(event.points[0].x, event.points[0].y);
    for (let i = 1; i < event.points.length; i++) {
      ctx.lineTo(event.points[i].x, event.points[i].y);
    }
    ctx.stroke();
  } else if (event.tool === "rect" && event.points.length >= 2) {
    const [s, e2] = [event.points[0], event.points[event.points.length - 1]];
    ctx.strokeRect(s.x, s.y, e2.x - s.x, e2.y - s.y);
  } else if (event.tool === "circle" && event.points.length >= 2) {
    const [s, e2] = [event.points[0], event.points[event.points.length - 1]];
    const rx = Math.abs(e2.x - s.x) / 2;
    const ry = Math.abs(e2.y - s.y) / 2;
    ctx.beginPath();
    ctx.ellipse(s.x + (e2.x - s.x) / 2, s.y + (e2.y - s.y) / 2, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function replayCanvas(ctx, events) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  events.forEach(ev => renderEvent(ctx, ev));
}

// ── MAIN APP ──────────────────────────────────────────────────────────────────

export default function App() {
  const canvasRef     = useRef(null);
  const wsRef         = useRef(null);
  const drawingRef    = useRef(false);
  const currentPoints = useRef([]);
  const eventsRef     = useRef([]);
  const versionRef    = useRef(0);

  const [userId]          = useState(() => generateId());
  const [roomId, setRoomId] = useState("room-1");
  const [connected, setConnected] = useState(false);
  const [myColor, setMyColor]     = useState(COLORS[0]);
  const [tool, setTool]           = useState("pen");
  const [users, setUsers]         = useState([]);
  const [cursors, setCursors]     = useState({});
  const [messages, setMessages]   = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [status, setStatus]       = useState("Disconnected");
  const [pendingAcks, setPendingAcks] = useState({});

  // ── WEBSOCKET CONNECTION ─────────────────────────────────────────────────

  const connect = useCallback(() => {
    if (wsRef.current) wsRef.current.close();
    const ws = new WebSocket(`${WS_URL}/ws/${roomId}/${userId}`);
    wsRef.current = ws;
    setStatus("Connecting...");

    ws.onopen = () => {
      setConnected(true);
      setStatus(`Connected to ${roomId}`);
    };

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      const ctx = canvasRef.current?.getContext("2d");

      switch (msg.type) {
        case "init":
          eventsRef.current = msg.events || [];
          versionRef.current = msg.version || 0;
          setMyColor(msg.color || COLORS[0]);
          setUsers(msg.users || []);
          if (ctx) replayCanvas(ctx, eventsRef.current);
          break;

        case "draw":
          eventsRef.current.push(msg.event);
          versionRef.current = msg.version;
          if (ctx) renderEvent(ctx, msg.event);
          break;

        case "ack":
          setPendingAcks(prev => {
            const n = { ...prev };
            delete n[msg.event_id];
            return n;
          });
          versionRef.current = msg.version;
          break;

        case "cursor":
          setCursors(prev => ({
            ...prev,
            [msg.user_id]: { x: msg.x, y: msg.y, color: msg.color, username: msg.username }
          }));
          break;

        case "clear":
          eventsRef.current = [];
          versionRef.current = msg.version;
          if (ctx) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
          break;

        case "chat":
          setMessages(prev => [...prev.slice(-49), msg]);
          break;

        case "user_joined":
          setUsers(prev => [...prev.filter(u => u.user_id !== msg.user.user_id), msg.user]);
          break;

        case "user_left":
          setUsers(prev => prev.filter(u => u.user_id !== msg.user_id));
          setCursors(prev => { const n = {...prev}; delete n[msg.user_id]; return n; });
          break;

        default:
          break;
      }
    };

    ws.onclose = () => {
      setConnected(false);
      setStatus("Disconnected — reconnecting...");
      setTimeout(connect, 2000);
    };

    ws.onerror = () => setStatus("Connection error");
  }, [roomId, userId]);

  useEffect(() => { connect(); return () => wsRef.current?.close(); }, [connect]);

  // ── CANVAS EVENTS ────────────────────────────────────────────────────────

  const send = useCallback((msg) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  const startDraw = useCallback((e) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawingRef.current = true;
    currentPoints.current = [getPos(e, canvas)];
  }, []);

  const draw = useCallback((e) => {
    e.preventDefault();
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pos = getPos(e, canvas);
    currentPoints.current.push(pos);

    // Live preview on local canvas
    const ctx = canvas.getContext("2d");
    const pts = currentPoints.current;
    if (pts.length >= 2) {
      const fakeEvent = { tool, color: myColor, points: pts };
      if (tool === "pen" || tool === "eraser") {
        renderEvent(ctx, { ...fakeEvent, points: pts.slice(-2) });
      }
    }

    // Throttle cursor broadcasts
    if (currentPoints.current.length % 5 === 0) {
      send({ type: "cursor", x: pos.x, y: pos.y });
    }
  }, [tool, myColor, send]);

  const endDraw = useCallback((e) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas || currentPoints.current.length === 0) return;

    const eventId = generateId();
    const event = {
      event_id: eventId,
      tool,
      color:   myColor,
      points:  currentPoints.current,
      version: versionRef.current,
    };

    // Optimistic update
    eventsRef.current.push({ ...event, user_id: userId, username: "You", timestamp: Date.now()/1000 });
    setPendingAcks(prev => ({ ...prev, [eventId]: true }));

    // Replay for shapes (rect/circle need full redraw)
    if (tool === "rect" || tool === "circle") {
      replayCanvas(canvas.getContext("2d"), eventsRef.current);
    }

    send({ type: "draw", ...event });
    currentPoints.current = [];
  }, [tool, myColor, userId, send]);

  const clearCanvas = () => send({ type: "clear" });

  const sendChat = () => {
    if (!chatInput.trim()) return;
    send({ type: "chat", message: chatInput });
    setChatInput("");
  };

  // ── RENDER ───────────────────────────────────────────────────────────────

  return (
    <div style={{ display:"flex", height:"100vh", background:"#0f1117", color:"#e2e8f0", fontFamily:"Arial,sans-serif" }}>

      {/* SIDEBAR */}
      <div style={{ width:240, background:"#1a1d27", display:"flex", flexDirection:"column", padding:16, gap:12, borderRight:"1px solid #2d3148" }}>
        <div style={{ fontWeight:"bold", fontSize:18, color:"#4f9cf9" }}>CollabBoard</div>

        {/* Room */}
        <div>
          <div style={{ fontSize:11, color:"#94a3b8", marginBottom:4 }}>ROOM</div>
          <div style={{ display:"flex", gap:6 }}>
            <input value={roomId} onChange={e=>setRoomId(e.target.value)}
              style={{ flex:1, padding:"4px 8px", borderRadius:6, border:"1px solid #2d3148", background:"#0f1117", color:"#e2e8f0", fontSize:12 }} />
            <button onClick={connect} style={{ padding:"4px 10px", borderRadius:6, background:"#4f9cf9", color:"white", border:"none", cursor:"pointer", fontSize:12 }}>Join</button>
          </div>
          <div style={{ fontSize:11, marginTop:4, color: connected ? "#00d4aa" : "#f43f5e" }}>{status}</div>
        </div>

        {/* Tools */}
        <div>
          <div style={{ fontSize:11, color:"#94a3b8", marginBottom:4 }}>TOOL</div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
            {TOOLS.map(t => (
              <button key={t} onClick={() => setTool(t)}
                style={{ padding:"4px 10px", borderRadius:6, fontSize:12, cursor:"pointer", border:"none",
                  background: tool===t ? "#4f9cf9" : "#2d3148", color: tool===t ? "white" : "#94a3b8" }}>
                {t}
              </button>
            ))}
          </div>
        </div>

        {/* Color */}
        <div>
          <div style={{ fontSize:11, color:"#94a3b8", marginBottom:4 }}>COLOR</div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
            {COLORS.map(c => (
              <div key={c} onClick={() => setMyColor(c)}
                style={{ width:24, height:24, borderRadius:"50%", background:c, cursor:"pointer",
                  border: myColor===c ? "2px solid white" : "2px solid transparent" }} />
            ))}
          </div>
        </div>

        {/* Actions */}
        <button onClick={clearCanvas}
          style={{ padding:"6px 12px", borderRadius:6, background:"#f43f5e", color:"white", border:"none", cursor:"pointer", fontSize:12 }}>
          Clear Canvas
        </button>

        {/* Online users */}
        <div style={{ flex:1, overflow:"hidden" }}>
          <div style={{ fontSize:11, color:"#94a3b8", marginBottom:4 }}>ONLINE ({users.length})</div>
          {users.map(u => (
            <div key={u.user_id} style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
              <div style={{ width:8, height:8, borderRadius:"50%", background: u.color || "#00d4aa" }} />
              <span style={{ fontSize:12, color:"#94a3b8" }}>{u.username}</span>
              {Object.keys(pendingAcks).length > 0 && u.user_id === userId &&
                <span style={{ fontSize:10, color:"#fbbf24" }}>syncing...</span>}
            </div>
          ))}
        </div>

        {/* Chat */}
        <div style={{ borderTop:"1px solid #2d3148", paddingTop:12 }}>
          <div style={{ fontSize:11, color:"#94a3b8", marginBottom:4 }}>CHAT</div>
          <div style={{ height:120, overflowY:"auto", marginBottom:8 }}>
            {messages.map((m,i) => (
              <div key={i} style={{ fontSize:11, marginBottom:3 }}>
                <span style={{ color: m.color, fontWeight:"bold" }}>{m.username}: </span>
                <span style={{ color:"#e2e8f0" }}>{m.message}</span>
              </div>
            ))}
          </div>
          <div style={{ display:"flex", gap:6 }}>
            <input value={chatInput} onChange={e=>setChatInput(e.target.value)}
              onKeyDown={e=>e.key==="Enter" && sendChat()}
              placeholder="Message..." style={{ flex:1, padding:"4px 8px", borderRadius:6, border:"1px solid #2d3148", background:"#0f1117", color:"#e2e8f0", fontSize:11 }} />
            <button onClick={sendChat} style={{ padding:"4px 8px", borderRadius:6, background:"#4f9cf9", color:"white", border:"none", cursor:"pointer", fontSize:11 }}>→</button>
          </div>
        </div>
      </div>

      {/* CANVAS AREA */}
      <div style={{ flex:1, position:"relative", overflow:"hidden" }}>
        <canvas ref={canvasRef} width={1400} height={900}
          style={{ background:"#ffffff", cursor: tool==="eraser" ? "cell" : "crosshair", display:"block" }}
          onMouseDown={startDraw} onMouseMove={draw} onMouseUp={endDraw} onMouseLeave={endDraw}
          onTouchStart={startDraw} onTouchMove={draw} onTouchEnd={endDraw} />

        {/* Remote cursors */}
        {Object.entries(cursors).map(([uid, cur]) => (
          <div key={uid} style={{ position:"absolute", left: cur.x, top: cur.y, pointerEvents:"none", transform:"translate(-2px,-2px)" }}>
            <div style={{ width:12, height:12, borderRadius:"50%", background: cur.color, border:"2px solid white", opacity:0.9 }} />
            <div style={{ fontSize:10, color: cur.color, background:"rgba(0,0,0,0.6)", padding:"1px 4px", borderRadius:4, whiteSpace:"nowrap", marginTop:2 }}>
              {cur.username}
            </div>
          </div>
        ))}

        {/* Version indicator */}
        <div style={{ position:"absolute", bottom:8, right:8, fontSize:10, color:"#94a3b8", background:"rgba(0,0,0,0.4)", padding:"2px 8px", borderRadius:4 }}>
          v{versionRef.current} · {connected ? "●" : "○"} {users.length} online
        </div>
      </div>
    </div>
  );
}
