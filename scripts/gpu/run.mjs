// Runs one of the GPU scripts under Node, on the machine's own GPU:
//
//   node scripts/gpu/run.mjs validate|certify|bench|scenes [options]
//
// WebGPU comes from Dawn, Chrome's implementation, through the `webgpu` package. It
// weighs 130 MB, so it is not among the project's dependencies:
//
//   npm install --no-save webgpu
//
// The scripts import the application's own TypeScript and WGSL, so what they
// measure is what ships; Vite resolves those imports exactly as it does for the
// site.

import { createServer } from "vite";

const [name, ...options] = process.argv.slice(2);
if (!["validate", "certify", "bench", "scenes"].includes(name)) {
  console.error("usage: node scripts/gpu/run.mjs validate|certify|bench|scenes [options]");
  process.exit(2);
}

const dawn = await import("webgpu").catch(() => {
  console.error("Dawn is missing. Install it with: npm install --no-save webgpu");
  process.exit(2);
});
Object.assign(globalThis, dawn.globals);
// The instance must outlive every object made from it: keep a reference.
globalThis.gpu = dawn.create([]);

const server = await createServer({
  configFile: false,
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
let status = 1;
try {
  const script = await server.ssrLoadModule(`/scripts/gpu/${name}.ts`);
  status = await script.main(globalThis.gpu, options);
} catch (error) {
  console.error(error);
} finally {
  await server.close();
}
process.exit(status);
