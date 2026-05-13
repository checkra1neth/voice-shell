// Voice Shell — Terminal UI
const $ = (s) => document.querySelector(s);
const terminalEl = $("#terminal");
const statusEl = $("#status-text");
const transcriptEl = $("#transcript-text");

let cwd = "";
let history = [];
let historyIndex = -1;
let armed = false;
let ws = null;
let reconnectTimer = null;

// ── Terminal ──
function writeLine(text, type = "stdout") {
  const line = document.createElement("div");
  line.className = `line line-${type}`;
  if (type === "prompt") {
    const parts = text.split(":");
    const userHost = parts[0] || "user@mac";
    const pathPart = parts[1] || "~";
    line.innerHTML = `<span class="user">${escapeHtml(userHost)}</span>:<span class="path">${escapeHtml(pathPart)}</span><span class="dollar">$</span> `;
  } else {
    line.textContent = text;
  }
  terminalEl.appendChild(line);
  terminalEl.scrollTop = terminalEl.scrollHeight;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function clearTerminal() {
  terminalEl.innerHTML = "";
}

function setStatus(text, cls = "") {
  statusEl.textContent = text;
  statusEl.className = cls;
}

function setTranscript(text) {
  transcriptEl.textContent = text || "";
  transcriptEl.classList.toggle("active", !!text);
}

// ── WebSocket ──
function connectWebSocket() {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${protocol}//${location.hostname}:3002`);

  ws.onopen = () => {
    console.log("[WS] Connected");
    setStatus("Connected — tap mic and speak");
  };

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    handleMessage(msg);
  };

  ws.onclose = () => {
    console.warn("[WS] Disconnected");
    setStatus("Reconnecting…");
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWebSocket, 2000);
  };

  ws.onerror = (err) => {
    console.error("[WS] Error", err);
  };
}

function handleMessage(msg) {
  switch (msg.type) {
    case "ready":
      cwd = msg.cwd;
      writeLine(`user@mac:${cwd}`, "prompt");
      setStatus("Ready — tap mic and speak");
      break;
    case "command":
      writeLine(msg.text, "command");
      break;
    case "stdout":
      writeLine(msg.text, "stdout");
      break;
    case "stderr":
      writeLine(msg.text, "stderr");
      break;
    case "info":
      writeLine(msg.text, "info");
      break;
    case "error":
      writeLine(msg.text, "error");
      writeLine(`user@mac:${cwd}`, "prompt");
      setStatus(msg.text);
      break;
    case "confirm":
      writeLine(`⚠️ ${msg.message}`, "confirm");
      setStatus("Say 'да' to confirm or 'нет' to cancel");
      break;
    case "exit":
      if (msg.code !== 0) {
        writeLine(`[exit code: ${msg.code}]`, "error");
      }
      writeLine(`user@mac:${cwd}`, "prompt");
      setStatus("Done — tap mic for next command");
      break;
    case "cwd":
      cwd = msg.path;
      break;
  }
}

function sendCommand(text) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "command", text }));
  } else {
    writeLine("Not connected to server", "error");
  }
}

// ── Keyboard fallback ──
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    // Toggle mic on Enter
    const micBtn = $("#mic-btn");
    micBtn?.click();
  }
  if (e.key === "c" && e.ctrlKey) {
    e.preventDefault();
    writeLine("^C", "info");
  }
});

// ── Init ──
connectWebSocket();
