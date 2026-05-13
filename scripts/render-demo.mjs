#!/usr/bin/env node
/**
 * Generates screenshots + narration for Voice Shell demo.
 * Requires: server running (cd voice-shell && npm start).
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const demoDir = path.join(root, "demo");
const BASE = process.env.DEMO_BASE_URL || "http://127.0.0.1:3001";

const NARRATION = `Voice Shell. A terminal you control with your voice. Tap the mic. Say "show files". It lists everything. Say "create folder app". Done. Say "go to app". You're in. Say "create file hello dot txt". Created. Say "go back". Say "delete folder app". It asks for confirmation. Say "yes". Deleted. Say "show files". The folder is gone. No keyboard. Just your voice. Built with Cursor and ElevenLabs.`;

async function sendCommand(page, text) {
  await page.evaluate((t) => {
    if (typeof sendCommand === "function") sendCommand(t);
  }, text);
  // Wait for terminal to update + animation
  await page.waitForTimeout(1200);
}

async function main() {
  mkdirSync(demoDir, { recursive: true });

  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1080, height: 1920 },
    deviceScaleFactor: 1.25,
  });
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(1500);

  const shots = [];

  async function takeShot(name, afterFn) {
    if (afterFn) await afterFn();
    await page.waitForTimeout(800);
    const buffer = await page.screenshot({ type: "png" });
    const fpath = path.join(demoDir, name);
    writeFileSync(fpath, buffer);
    if (!existsSync(fpath)) throw new Error(`Screenshot write failed: ${name}`);
    shots.push(name);
    console.log(`[demo] Screenshot: ${name} (${buffer.length} bytes)`);
  }

  await takeShot("vs-1-start.png");
  await takeShot("vs-2-ls.png", async () => { await sendCommand(page, "show files"); });
  await takeShot("vs-3-mkdir.png", async () => { await sendCommand(page, "create folder app"); });
  await takeShot("vs-4-cd.png", async () => { await sendCommand(page, "go to app"); });
  await takeShot("vs-5-touch.png", async () => { await sendCommand(page, "create file hello.txt"); });
  await takeShot("vs-6-back.png", async () => { await sendCommand(page, "go back"); });
  await takeShot("vs-7-confirm.png", async () => { await sendCommand(page, "delete folder app"); });
  await takeShot("vs-8-deleted.png", async () => { await sendCommand(page, "yes"); });
  await takeShot("vs-9-final.png", async () => { await sendCommand(page, "show files"); });

  await page.waitForTimeout(1000);
  await browser.close();

  for (const name of shots) {
    if (!existsSync(path.join(demoDir, name))) throw new Error(`Missing: ${name}`);
  }
  console.log(`[demo] All ${shots.length} screenshots verified`);

  // Generate TTS narration
  const narrPath = path.join(demoDir, "voice-shell-narration.mp3");
  const r = await fetch(`${BASE}/api/voice-say`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: NARRATION }),
  });
  if (!r.ok) throw new Error(`voice-say failed: ${r.status}`);
  writeFileSync(narrPath, Buffer.from(await r.arrayBuffer()));

  console.log(`\n✓ Assets ready in ${demoDir}`);
  console.log(`  Screenshots: ${shots.join(", ")}`);
  console.log(`  Audio: ${narrPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
