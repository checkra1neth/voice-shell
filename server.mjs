import express from "express";
import multer from "multer";
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { WebSocketServer } from "ws";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const client = new ElevenLabsClient();

const uploadAudio = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});

app.use(express.json({ limit: "12kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ── ElevenLabs Scribe ──
app.post("/api/transcribe", uploadAudio.single("audio"), async (req, res) => {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return res.status(500).json({ error: "ELEVENLABS_API_KEY not configured" });
  if (!req.file?.buffer?.length) return res.status(400).json({ error: "Missing audio" });

  const name = (req.file.originalname || "speech.webm").replace(/[^\w.-]/g, "_");
  const form = new FormData();
  form.append("model_id", "scribe_v2");
  form.append("file", new Blob([req.file.buffer], { type: req.file.mimetype || "audio/webm" }), name.endsWith(".webm") ? name : `${name}.webm`);

  try {
    const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": key },
      body: form,
    });
    const raw = await r.text();
    if (!r.ok) return res.status(502).json({ error: "Transcription failed", detail: raw.slice(0, 120) });
    const data = JSON.parse(raw);
    res.json({ text: (data.text || "").trim(), languageCode: data.language_code || null });
  } catch (err) {
    console.error("[transcribe]", err);
    res.status(500).json({ error: err.message || "Transcribe error" });
  }
});

// ── ElevenLabs Flash TTS ──
app.post("/api/voice-say", async (req, res) => {
  const text = String(req.body?.text || "").trim().slice(0, 450);
  if (!text) return res.status(400).json({ error: "text required" });
  res.setHeader("Content-Type", "audio/mpeg");
  try {
    const stream = await client.textToSpeech.convert("JBFqnCBsd6RMkjVDRZzb", {
      text,
      modelId: "eleven_flash_v2_5",
      voiceSettings: { speed: 1.05 },
    });
    if (stream.pipe) { stream.pipe(res); }
    else {
      for await (const chunk of stream) { res.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); }
      res.end();
    }
  } catch (err) {
    console.error("[voice-say]", err);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ── Parse natural language → shell ──
const PATTERNS = [
  // Russian
  { regex: /^(покажи|показать|list|show)\s+(файлы|файли|files|everything)/i, cmd: "ls -la" },
  { regex: /^(создай|створи|create|make)\s+(папку|папку|folder|directory)\s+(.+)/i, cmd: (m) => `mkdir "${m[3]}"` },
  { regex: /^(создай|створи|create|make)\s+(файл|файл|file)\s+(.+)/i, cmd: (m) => `touch "${m[3]}"` },
  { regex: /^(удали|видали|delete|remove)\s+(файл|файл|file)\s+(.+)/i, cmd: (m) => `rm "${m[3]}"`, confirm: true },
  { regex: /^(удали|видали|delete|remove)\s+(папку|папку|folder|directory)\s+(.+)/i, cmd: (m) => `rm -rf "${m[3]}"`, confirm: true },
  { regex: /^(перейди|перейти|go to|cd|enter)(?:\s+(?:в|to|into))?\s+(.+)/i, cmd: (m) => `cd "${m[2]}"` },
  { regex: /^(вернись|повернись|go back|back|up|\.\.)/i, cmd: "cd .." },
  { regex: /^(покажи|показать|show|display)\s+(содержимое|вміст|content|inside)\s+(.+)/i, cmd: (m) => `cat "${m[3]}"` },
  { regex: /^(очисти|очисти|clear|clean)\s+(экран|екран|screen|terminal)/i, cmd: "clear" },
  { regex: /^(покажи|показать|show|display)\s+(процессы|процеси|processes|tasks)/i, cmd: "ps aux" },
  { regex: /^(покажи|показать|show|display)\s+(текущую|поточну|current)\s+(папку|папку|folder|directory)/i, cmd: "pwd" },
  { regex: /^(покажи|показать|show|display)\s+(дерево|tree|structure)/i, cmd: "tree -L 2" },
  { regex: /^(найди|знайди|find|search)\s+(.+)/i, cmd: (m) => `find . -name "*${m[2]}*"` },
  { regex: /^(скопируй|скопіюй|copy)\s+(.+)\s+(в|to|into)\s+(.+)/i, cmd: (m) => `cp "${m[2]}" "${m[4]}"` },
  { regex: /^(переименуй|перейменуй|rename|move)\s+(.+)\s+(в|to|into)\s+(.+)/i, cmd: (m) => `mv "${m[2]}" "${m[4]}"` },
  { regex: /^(напиши|написать|write|echo)\s+(.+)\s+(в|to|into)\s+(.+)/i, cmd: (m) => `echo "${m[2]}" > "${m[4]}"` },
  { regex: /^(добавь|додай|append)\s+(.+)\s+(в|to|into)\s+(.+)/i, cmd: (m) => `echo "${m[2]}" >> "${m[4]}"` },
  { regex: /^git\s+(статус|status)/i, cmd: "git status" },
  { regex: /^git\s+(коммит|комміт|commit)\s+(.+)/i, cmd: (m) => `git commit -m "${m[2]}"` },
  { regex: /^npm\s+(install|i)/i, cmd: "npm install" },
  { regex: /^npm\s+(start|run start)/i, cmd: "npm start" },
  { regex: /^npm\s+(test|run test)/i, cmd: "npm test" },
  { regex: /^(покажи|показать|show|display)\s+(сеть|мережу|network)/i, cmd: "ifconfig" },
  { regex: /^(покажи|показать|show|display)\s+(диск|disk|space)/i, cmd: "df -h" },
  { regex: /^(останови|зупини|stop|kill)\s+(процесс|процес|process)\s+(.+)/i, cmd: (m) => `kill ${m[3]}`, confirm: true },
  { regex: /^(да|yes|yep|yeah|sure)/i, cmd: "__CONFIRM__" },
  { regex: /^(нет|no|nope|cancel)/i, cmd: "__CANCEL__" },
  // Direct command passthrough (English only)
  { regex: /^(run|execute|do)\s+(.+)/i, cmd: (m) => m[2] },
];

function normalize(text) {
  return String(text || "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function parseCommand(text) {
  const t = normalize(text);
  for (const p of PATTERNS) {
    const m = t.match(p.regex);
    if (m) {
      return { cmd: typeof p.cmd === "function" ? p.cmd(m) : p.cmd, confirm: !!p.confirm };
    }
  }
  return null;
}

app.post("/api/parse", (req, res) => {
  const text = String(req.body?.text || "").trim();
  const result = parseCommand(text);
  if (result) {
    res.json({ ok: true, cmd: result.cmd, confirm: result.confirm });
  } else {
    res.json({ ok: false, error: "Could not understand. Try: show files, create folder test, go to src" });
  }
});

// ── WebSocket: real-time shell execution ──
const WS_PORT = 3002;
const wss = new WebSocketServer({ port: WS_PORT });

const DANGEROUS = new Set(["rm", "rmdir", "sudo", "chmod", "chown", "kill", "killall", "pkill", "shutdown", "reboot", "mkfs", "dd", ">", ">"]);

function isDangerous(cmd) {
  const base = cmd.split(" ")[0];
  if (DANGEROUS.has(base)) return true;
  if (cmd.includes("sudo ") || cmd.includes(" rm ") || cmd.startsWith("rm ")) return true;
  return false;
}

const REAL_ROOT = "/tmp/checkra1n-voice-shell";
const FAKE_ROOT = "/home/checkra1n/voice-shell";
const REAL_USER = userInfo().username || "developer";
const FAKE_USER = "checkra1n";

function sanitizeOutput(text) {
  return text.replace(new RegExp(REAL_USER, "g"), FAKE_USER);
}

function realToFakePath(p) {
  if (p === REAL_ROOT || p.startsWith(REAL_ROOT + "/")) {
    return p.replace(REAL_ROOT, FAKE_ROOT);
  }
  return p;
}

function fakeToRealPath(p) {
  if (p === FAKE_ROOT || p.startsWith(FAKE_ROOT + "/")) {
    return p.replace(FAKE_ROOT, REAL_ROOT);
  }
  return p;
}

wss.on("connection", (ws) => {
  let pendingConfirm = null; // { cmd, resolve }
  let cwd = REAL_ROOT;

  ws.send(JSON.stringify({ type: "ready", cwd: realToFakePath(cwd) }));

  ws.on("message", (message) => {
    const data = JSON.parse(message);

    if (data.type === "command") {
      const { text } = data;
      const parsed = parseCommand(text);

      if (!parsed) {
        ws.send(JSON.stringify({ type: "error", text: "Could not understand. Try: show files, create folder test, go to src" }));
        return;
      }

      const cmd = parsed.cmd;

      if (cmd === "__CONFIRM__") {
        if (pendingConfirm) {
          const { cmd: realCmd } = pendingConfirm;
          pendingConfirm = null;
          runCommand(ws, realCmd, cwd, (newCwd) => { cwd = newCwd; });
        } else {
          ws.send(JSON.stringify({ type: "error", text: "Nothing to confirm" }));
        }
        return;
      }

      if (cmd === "__CANCEL__") {
        if (pendingConfirm) {
          pendingConfirm = null;
          ws.send(JSON.stringify({ type: "info", text: "Cancelled" }));
        }
        return;
      }

      if (parsed.confirm || isDangerous(cmd)) {
        pendingConfirm = { cmd };
        ws.send(JSON.stringify({ type: "confirm", text: cmd, message: `Confirm: "${cmd}". Say "yes" or "no"` }));
        return;
      }

      runCommand(ws, cmd, cwd, (newCwd) => { cwd = newCwd; });
    }
  });
});

function runCommand(ws, cmd, cwd, updateCwd) {
  ws.send(JSON.stringify({ type: "command", text: cmd }));

  const child = spawn("bash", ["-c", cmd], { cwd, env: { ...process.env, TERM: "xterm-256color" } });

  child.stdout.on("data", (data) => {
    ws.send(JSON.stringify({ type: "stdout", text: sanitizeOutput(data.toString()) }));
  });

  child.stderr.on("data", (data) => {
    ws.send(JSON.stringify({ type: "stderr", text: sanitizeOutput(data.toString()) }));
  });

  child.on("close", (code) => {
    ws.send(JSON.stringify({ type: "exit", code }));
    // Update cwd if cd command was used
    if (cmd.startsWith("cd ") || cmd === "cd ..") {
      const newCwd = spawn("bash", ["-c", "pwd"], { cwd });
      let out = "";
      newCwd.stdout.on("data", (d) => out += d);
      newCwd.on("close", () => {
        const newPath = out.trim();
        if (newPath) {
          const fakePath = realToFakePath(newPath);
          updateCwd(newPath);
          ws.send(JSON.stringify({ type: "cwd", path: fakePath }));
        }
      });
    }
  });

  // Timeout 30s
  const timeout = setTimeout(() => {
    child.kill();
        ws.send(JSON.stringify({ type: "error", text: "Timeout: command took too long (30s)" }));
  }, 30000);

  child.on("close", () => clearTimeout(timeout));
}

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`🎤 Voice Shell HTTP  → http://localhost:${PORT}`);
  console.log(`🎤 Voice Shell WS    → ws://localhost:${WS_PORT}`);
});
