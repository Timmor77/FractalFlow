// Opens /?validate in a real browser and reports its verdict:
//
//   npm run browser:validate [-- --software]
//
// This is the check that compiles both shaders, WGSL and GLSL, with the browser's
// own compilers and holds their output to the arbitrary-precision references.
// --software renders on the CPU (SwiftShader), so it also runs on a machine
// without a GPU: that is how the continuous integration does it.

import { createServer } from "vite";
import { openChrome } from "./chrome.mjs";

const TIMEOUT_MS = 180_000;

const software = process.argv.includes("--software");
const server = await createServer({ logLevel: "error", server: { port: 0, hmr: false } });
await server.listen();
const { port } = server.httpServer.address();
const browser = await openChrome({ software });
let passed;
try {
  await browser.goto(`http://localhost:${port}/?validate`);
  const verdict = `document.title.startsWith("PASS") || document.title.startsWith("FAIL")`;
  const start = Date.now();
  while (!(await browser.evaluate(verdict)) && Date.now() - start < TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(await browser.evaluate(`document.querySelector("#app")?.innerText`));
  passed = await browser.evaluate(`document.title.startsWith("PASS")`);
} finally {
  await browser.close();
  await server.close();
}
process.exit(passed ? 0 : 1);
