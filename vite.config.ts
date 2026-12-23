import { defineConfig } from "vitest/config";

// Keep the initial browser build deliberately framework-free.
export default defineConfig({
  test: {
    // Some tests iterate pixels in exact integers: a second here, many on a shared
    // runner. A limit that a busy machine can hit would fail them at random.
    testTimeout: 60_000,
  },
});
