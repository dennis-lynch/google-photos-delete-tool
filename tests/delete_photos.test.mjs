import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const scriptPath = path.join(rootDir, "delete_photos.js");
const bookmarkletPath = path.join(rootDir, "delete_photos.bookmarklet.js");

/**
 * Creates an in-memory Google Photos DOM simulation for delete_photos.js.
 */
function createMockEnvironment({
  batches = [],
  hasDeleteButton = true,
  useFallbackDeleteButton = false,
  putFallbackFirstInDom = false,
  hasConfirmButton = true,
  confirmDialogResult = true,
  keepModalOpen = false
} = {}) {
  const logs = [];
  const state = {
    remainingBatches: batches.map((count) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `photo-${idx}`,
        checked: false,
        connected: true,
        get isConnected() {
          return this.connected;
        },
        getAttribute(name) {
          if (name === "aria-checked") {
            return this.checked ? "true" : "false";
          }
          return null;
        },
        click() {
          this.checked = !this.checked;
        }
      }))
    ),
    modalOpen: false,
    deleteButtonClicks: 0,
    confirmButtonClicks: 0,
    deletedPhotoCount: 0,
    confirmPrompts: 0
  };

  const currentCheckboxes = () => state.remainingBatches[0] ?? [];

  const createDeleteBtn = (kind) => ({
    kind,
    click() {
      state.deleteButtonClicks += 1;
      if (hasConfirmButton) {
        state.modalOpen = true;
      }
    }
  });

  const confirmBtn = {
    click() {
      state.confirmButtonClicks += 1;
      if (!keepModalOpen) {
        state.modalOpen = false;
      }
      const current = currentCheckboxes();
      const remaining = [];
      for (const cb of current) {
        if (cb.checked) {
          cb.connected = false;
          state.deletedPhotoCount += 1;
        } else {
          remaining.push(cb);
        }
      }
      if (remaining.length > 0) {
        state.remainingBatches[0] = remaining;
      } else {
        state.remainingBatches.shift();
      }
    }
  };

  const document = {
    querySelectorAll(selector) {
      if (selector === ".ckGgle") {
        return currentCheckboxes().filter((cb) => cb.isConnected);
      }
      return [];
    },
    querySelector(selector) {
      const anyChecked = currentCheckboxes().some((cb) => cb.checked);

      if (selector === "div[data-delete-origin] button") {
        if (!anyChecked || !hasDeleteButton || useFallbackDeleteButton) {
          return null;
        }
        return createDeleteBtn("languageAgnostic");
      }

      if (selector === 'button[aria-label="Delete"]' || selector === 'button[aria-label*="Delete"]') {
        if (!anyChecked || !hasDeleteButton) {
          return null;
        }
        if (useFallbackDeleteButton || putFallbackFirstInDom) {
          return createDeleteBtn("englishFallback");
        }
        return null;
      }

      if (
        selector === 'div[aria-modal="true"] > div > div > div > button:nth-of-type(2)' ||
        selector === 'div[aria-modal="true"] button:nth-of-type(2)'
      ) {
        return state.modalOpen ? confirmBtn : null;
      }

      return null;
    }
  };

  const windowObj = {
    confirm() {
      state.confirmPrompts += 1;
      return confirmDialogResult;
    }
  };

  const context = vm.createContext({
    window: windowObj,
    document,
    console: {
      log: (...args) => logs.push(["log", args.join(" ")]),
      warn: (...args) => logs.push(["warn", args.join(" ")]),
      error: (...args) => logs.push(["error", args.join(" ")])
    },
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    Array,
    Number,
    Infinity
  });

  // Alias global window properties like browsers do.
  vm.runInContext("var self = window;", context);

  return { context, windowObj, state, logs };
}

function patchConfig(source, overrides) {
  let patched = source;
  for (const [key, value] of Object.entries(overrides)) {
    const pattern = new RegExp(`(${key}:\\s*)([^,\\n]+)`);
    if (!pattern.test(patched)) {
      throw new Error(`Could not find CONFIG.${key} in delete_photos.js`);
    }
    patched = patched.replace(pattern, `$1${JSON.stringify(value)}`);
  }
  return patched;
}

test("deletes all batches sequentially and cleans up global state", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({ batches: [3, 2] });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 5);
  assert.equal(env.state.deleteButtonClicks, 2);
  assert.equal(env.state.confirmButtonClicks, 2);
  assert.equal(env.windowObj.__googlePhotosDeleterRunning, false);
  assert.equal(env.windowObj.stopDeleting, undefined);
});

test("enforces maxImageCount without overshooting a larger batch", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    maxImageCount: 3,
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({ batches: [5, 5] });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 3);
  assert.equal(env.state.remainingBatches[0].length, 2);
});

test("exits immediately when user cancels confirm() prompt", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: true,
    pollIntervalMs: 5,
    waitTimeoutMs: 100
  });
  const env = createMockEnvironment({
    batches: [4],
    confirmDialogResult: false
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.confirmPrompts, 1);
  assert.equal(env.state.deletedPhotoCount, 0);
  assert.equal(env.windowObj.__googlePhotosDeleterRunning, undefined);
});

test("dryRun selects and deselects first batch without deleting", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    dryRun: true,
    requireConfirm: true,
    pollIntervalMs: 5,
    waitTimeoutMs: 100
  });
  const env = createMockEnvironment({ batches: [4] });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.confirmPrompts, 0);
  assert.equal(env.state.deleteButtonClicks, 0);
  assert.equal(env.state.confirmButtonClicks, 0);
  assert.equal(env.state.deletedPhotoCount, 0);
  assert.equal(env.state.remainingBatches[0].every((cb) => !cb.checked), true);
});

test("deselects batch and bails out after maxFailures when delete button is missing", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 15,
    maxFailures: 2
  });
  const env = createMockEnvironment({
    batches: [3],
    hasDeleteButton: false
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 0);
  assert.equal(env.state.remainingBatches[0].every((cb) => !cb.checked), true);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("2 consecutive failures")));
});

test("prevents concurrent execution when already running", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 10,
    waitTimeoutMs: 200,
    postDeleteDelayMs: 50
  });
  const env = createMockEnvironment({ batches: [2, 2] });

  const firstRun = vm.runInContext(source, env.context);
  vm.runInContext(source, env.context);
  await Promise.resolve(firstRun);

  assert.ok(env.logs.some(([level, msg]) => level === "warn" && msg.includes("already running")));
  assert.equal(env.state.deletedPhotoCount, 4);
});

test("supports stopping mid-run via window.stopDeleting()", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 200,
    postDeleteDelayMs: 30
  });
  const env = createMockEnvironment({ batches: [2, 2, 2] });

  const runPromise = vm.runInContext(source, env.context);
  setTimeout(() => env.windowObj.stopDeleting?.(), 20);
  await Promise.resolve(runPromise);

  assert.ok(env.state.deletedPhotoCount < 6);
  assert.equal(env.windowObj.__googlePhotosDeleterRunning, false);
});

test("uses fallback delete selector when language-agnostic selector is absent", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({
    batches: [2],
    useFallbackDeleteButton: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 2);
  assert.equal(env.state.deleteButtonClicks, 1);
});

test("generated bookmarklet is valid and stays in sync", async () => {
  const bookmarklet = await fs.readFile(bookmarkletPath, "utf8");
  assert.ok(bookmarklet.startsWith("javascript:"));
  const decoded = decodeURIComponent(bookmarklet.slice("javascript:".length));
  assert.ok(decoded.endsWith("void 0;"));

  const env = createMockEnvironment({ batches: [] });
  // Cancel confirm if triggered; with empty batches confirm runs before polling.
  env.windowObj.confirm = () => false;
  const result = vm.runInContext(decoded, env.context);
  assert.equal(result, undefined);
});
