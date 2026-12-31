import { spawn } from "node:child_process";
import fs from "node:fs";

const SOCKET = "/tmp/.X11-unix/X99";
let starting = null;

// Where Xvfb is installed (the container) Chrome runs headed on a virtual screen, started on first use and again if it
// died: the clubs' score-based captchas rate headless Chrome lower. Elsewhere it runs headless.
async function virtualScreen() {
  if (!fs.existsSync("/usr/bin/Xvfb")) return null;
  if (fs.existsSync(SOCKET)) return ":99";
  starting ??= (async () => {
    fs.rmSync("/tmp/.X99-lock", { force: true });
    spawn("Xvfb", [":99", "-screen", "0", "1280x900x24", "-nolisten", "tcp"], { stdio: "ignore" }).unref();
    for (let i = 0; i < 50 && !fs.existsSync(SOCKET); i++) await new Promise((r) => setTimeout(r, 100));
  })().finally(() => (starting = null));
  await starting;
  if (fs.existsSync(SOCKET)) return ":99";
  console.error("Xvfb did not start; Chromium runs headless");
  return null;
}

/** Opens a club's page in Chromium, as a member's browser would. The caller closes the browser. */
export async function openPage(url) {
  const { chromium } = await import("playwright");
  const display = await virtualScreen();
  // The browser runs club pages and their third-party scripts, so it gets none of the server's tokens.
  const env = Object.fromEntries(["PATH", "HOME", "LANG", "TZ", "DISPLAY", "TMPDIR"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
  const browser = await chromium.launch({
    headless: !display,
    env: display ? { ...env, DISPLAY: display } : env,
    // Chromium's sandbox needs rights a container doesn't give; there the container is the wall.
    chromiumSandbox: !fs.existsSync("/.dockerenv") && !fs.existsSync("/run/.containerenv"),
    args: ["--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled"],
  });
  try {
    const context = await browser.newContext({
      locale: "he-IL",
      viewport: { width: 1280, height: 900 },
      userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`,
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    return { browser, page };
  } catch (e) {
    await browser.close();
    throw e;
  }
}
