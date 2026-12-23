// Drives a headless Chrome over its debugging protocol. No dependency: Node has
// had a WebSocket client since version 22.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

// Renders WebGPU and WebGL2 on the CPU: slow, but available on any machine.
const SOFTWARE = [
  "--enable-unsafe-webgpu",
  "--use-webgpu-adapter=swiftshader",
  "--enable-features=Vulkan",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--disable-gpu-watchdog",
];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openChrome({ software = false, width = 1280, height = 800 } = {}) {
  const path = process.env.CHROME ?? CANDIDATES.find((candidate) => existsSync(candidate));
  if (path === undefined) {
    throw new Error("Chrome not found: set CHROME to its executable");
  }
  // A profile of its own: the user's browser is neither read nor touched.
  const profile = await mkdtemp(join(tmpdir(), "fractalflow-chrome-"));
  const chrome = spawn(
    path,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "--no-first-run",
      "--no-default-browser-check",
      ...(software ? SOFTWARE : ["--enable-unsafe-webgpu"]),
      // Hosted runners have no user namespaces for the sandbox.
      ...(process.env.CI ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  const close = async () => {
    chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    // Chrome writes the port it was given into its profile.
    let port;
    for (let i = 0; port === undefined; i++) {
      await pause(100);
      const file = await readFile(join(profile, "DevToolsActivePort"), "utf-8").catch(() => "");
      port = file.split("\n")[0] || undefined;
      if (i > 200) throw new Error("Chrome did not start");
    }
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((target) => target.type === "page");
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });

    let id = 0;
    const waiting = new Map();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      const pending = waiting.get(message.id);
      if (pending === undefined) return;
      waiting.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        waiting.set(++id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });

    return {
      send,
      close,
      goto: (url) => send("Page.navigate", { url }),
      // Runs an expression in the page and returns its value (promises awaited).
      async evaluate(expression) {
        const { result, exceptionDetails } = await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (exceptionDetails) {
          throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        }
        return result.value;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
