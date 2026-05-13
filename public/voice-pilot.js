/**
 * Voice Pilot for Voice Shell
 * ElevenLabs Scribe STT + Flash TTS
 */
(function () {
  const micBtn = document.getElementById("mic-btn");
  const statusEl = document.getElementById("status-text");
  const transcriptEl = document.getElementById("transcript-text");
  const micRing = document.getElementById("mic-ring");

  if (!micBtn) return;

  let armed = false;
  let loopActive = false;
  let abortListen = false;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || "";
  }

  function setTranscript(text) {
    transcriptEl.textContent = text || "";
    transcriptEl.classList.toggle("active", !!text);
  }

  function setListeningVisual(on) {
    micBtn.classList.toggle("listening", on);
  }

  async function speak(text) {
    try {
      const r = await fetch("/api/voice-say", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!r.ok) return;
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      await audio.play().catch(() => {});
      await new Promise((res) => { audio.onended = res; audio.onerror = res; });
      URL.revokeObjectURL(url);
    } catch (_) {}
  }

  async function captureUtteranceBlob() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.5;
    source.connect(analyser);
    const freq = new Uint8Array(analyser.frequencyBinCount);

    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    const rec = new MediaRecorder(stream, { mimeType: mime });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.start(120);

    const start = performance.now();
    let silenceMs = 0;
    let speechDetected = false;
    const SILENCE_END = 1100;
    const MAX_MS = 12000;
    const RMS_SPEAK = 14;
    const MIN_SPEECH = 600;

    try {
      while (performance.now() - start < MAX_MS && !abortListen) {
        analyser.getByteFrequencyData(freq);
        let sum = 0;
        for (let i = 0; i < freq.length; i++) sum += freq[i] * freq[i];
        const rms = Math.sqrt(sum / freq.length);

        if (rms > RMS_SPEAK) { speechDetected = true; silenceMs = 0; }
        else if (speechDetected) silenceMs += 55;

        await new Promise((r) => setTimeout(r, 55));
        if (speechDetected && silenceMs >= SILENCE_END && performance.now() - start > MIN_SPEECH) break;
      }
    } finally {
      rec.stop();
      await new Promise((r) => { rec.onstop = r; });
      stream.getTracks().forEach((tt) => tt.stop());
      await ctx.close().catch(() => {});
    }

    return new Blob(chunks, { type: mime });
  }

  async function transcribeBlob(blob) {
    if (blob.size < 650) return "";
    const fd = new FormData();
    fd.append("audio", blob, "voice.webm");
    const r = await fetch("/api/transcribe", { method: "POST", body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "Transcribe failed");
    return (data.text || "").trim();
  }

  async function listenOnce() {
    if (!armed || abortListen) return;
    setListeningVisual(true);
    setStatus("Listening…", "listening");
    try {
      const blob = await captureUtteranceBlob();
      setListeningVisual(false);
      if (abortListen) return;

      setStatus("Thinking…", "thinking");
      const text = await transcribeBlob(blob);

      setTranscript(text || "—");
      if (!text) {
        setStatus("No speech heard", "");
        return;
      }

      // Send to server via WebSocket
      if (typeof sendCommand === "function") {
        sendCommand(text);
        setStatus("Executing…", "thinking");
      }
    } catch (e) {
      setListeningVisual(false);
      setStatus(e.message || "Mic error", "");
      console.warn("[Voice Pilot]", e);
    }
  }

  async function runLoop() {
    while (loopActive && armed && !abortListen) {
      await listenOnce();
      if (!loopActive || abortListen) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    setListeningVisual(false);
    if (!armed) setStatus("Voice off", "");
  }

  micBtn.addEventListener("click", async () => {
    if (!armed) {
      try {
        await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        setStatus("Microphone permission needed", "");
        return;
      }
      armed = true;
      loopActive = true;
      abortListen = false;
      micBtn.setAttribute("aria-pressed", "true");
      setStatus("Voice on — speak", "");
      void runLoop();
      return;
    }

    armed = false;
    loopActive = false;
    abortListen = true;
    micBtn.setAttribute("aria-pressed", "false");
    setStatus("Voice off", "");
    setListeningVisual(false);
  });
})();
