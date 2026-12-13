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
  pathname = "/",
  hasDeleteButton = true,
  useFallbackDeleteButton = false,
  putFallbackFirstInDom = false,
  onlyWrongDeleteButtons = false,
  hasConfirmButton = true,
  hasCancelButton = true,
  hasPreExistingModal = false,
  openModalWithoutConfirm = false,
  confirmDialogResult = true,
  keepModalOpen = false,
  preSelectedIndices = [],
  ignoreClickIndices = [],
  ignoreDeselectIndices = [],
  throwOnDeleteClick = false,
  closeModalOnEscape = false,
  disconnectDelayMs = 0
} = {}) {
  const logs = [];
  const preSelectedSet = new Set(preSelectedIndices);
  const ignoredSet = new Set(ignoreClickIndices);
  const ignoreDeselectSet = new Set(ignoreDeselectIndices);
  const state = {
    remainingBatches: batches.map((count, batchIdx) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `photo-${idx}`,
        checked: batchIdx === 0 && preSelectedSet.has(idx),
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
          if (!this.checked && ignoredSet.has(idx)) {
            ignoredSet.delete(idx);
            return;
          }
          if (this.checked && ignoreDeselectSet.has(idx)) {
            ignoreDeselectSet.delete(idx);
            return;
          }
          this.checked = !this.checked;
        }
      }))
    ),
    modalOpen: false,
    deleteButtonClicks: 0,
    confirmButtonClicks: 0,
    cancelButtonClicks: 0,
    escapeDispatches: 0,
    preExistingModalClicks: 0,
    deletedPhotoCount: 0,
    confirmPrompts: 0,
    lingeringDeleted: []
  };

  const currentCheckboxes = () => state.remainingBatches[0] ?? [];

  const preExistingModal = {
    id: "pre-existing-modal",
    getAttribute() {
      return null;
    },
    dispatchEvent() {
      return true;
    }
  };
  const deleteModal = {
    id: "delete-modal",
    getAttribute() {
      return null;
    },
    dispatchEvent(event) {
      if (event?.key === "Escape") {
        state.escapeDispatches += 1;
        if (closeModalOnEscape) {
          state.modalOpen = false;
        }
      }
      return true;
    }
  };

  const createDeleteBtn = (kind) => ({
    kind,
    click() {
      if (throwOnDeleteClick) {
        throw new Error("Simulated DOM failure");
      }
      state.deleteButtonClicks += 1;
      if (hasConfirmButton || openModalWithoutConfirm) {
        state.modalOpen = true;
      }
    }
  });

  const preExistingConfirmBtn = {
    closest(selector) {
      return selector === 'div[aria-modal="true"]' ? preExistingModal : null;
    },
    click() {
      state.preExistingModalClicks += 1;
    }
  };

  const cancelBtn = {
    closest(selector) {
      return selector === 'div[aria-modal="true"]' ? deleteModal : null;
    },
    click() {
      state.cancelButtonClicks += 1;
      if (!keepModalOpen) {
        state.modalOpen = false;
      }
    }
  };

  const confirmBtn = {
    closest(selector) {
      return selector === 'div[aria-modal="true"]' ? deleteModal : null;
    },
    click() {
      state.confirmButtonClicks += 1;
      if (!keepModalOpen) {
        state.modalOpen = false;
      }
      const current = currentCheckboxes();
      const remaining = [];
      const deleted = [];
      for (const cb of current) {
        if (cb.checked) {
          if (disconnectDelayMs > 0) {
            deleted.push(cb);
          } else {
            cb.connected = false;
          }
          state.deletedPhotoCount += 1;
        } else {
          remaining.push(cb);
        }
      }
      if (disconnectDelayMs > 0 && deleted.length > 0) {
        state.lingeringDeleted.push(...deleted);
        setTimeout(() => {
          for (const cb of deleted) {
            cb.connected = false;
          }
          state.lingeringDeleted = state.lingeringDeleted.filter((cb) => cb.isConnected);
        }, disconnectDelayMs);
      }
      if (remaining.length > 0) {
        state.remainingBatches[0] = remaining;
      } else {
        state.remainingBatches.shift();
      }
    }
  };

  const isConfirmSelector = (selector) =>
    selector === 'div[aria-modal="true"] > div > div > div > button:nth-of-type(2)' ||
    selector === 'div[aria-modal="true"] button:nth-of-type(2)';

  const isCancelSelector = (selector) =>
    selector === 'div[aria-modal="true"] > div > div > div > button:nth-of-type(1)' ||
    selector === 'div[aria-modal="true"] button:nth-of-type(1)';

  const document = {
    querySelectorAll(selector) {
      if (selector === ".ckGgle") {
        return [...state.lingeringDeleted, ...currentCheckboxes()].filter((cb) => cb.isConnected);
      }
      if (selector === 'div[aria-modal="true"]') {
        return [
          ...(hasPreExistingModal ? [preExistingModal] : []),
          ...(state.modalOpen ? [deleteModal] : [])
        ];
      }
      if (isConfirmSelector(selector)) {
        return [
          ...(hasPreExistingModal ? [preExistingConfirmBtn] : []),
          ...(state.modalOpen && hasConfirmButton ? [confirmBtn] : [])
        ];
      }
      if (isCancelSelector(selector)) {
        return state.modalOpen && hasCancelButton ? [cancelBtn] : [];
      }
      return [];
    },
    dispatchEvent(event) {
      if (event?.key === "Escape") {
        state.escapeDispatches += 1;
        if (closeModalOnEscape) {
          state.modalOpen = false;
        }
      }
      return true;
    },
    querySelector(selector) {
      const anyChecked = currentCheckboxes().some((cb) => cb.checked);

      if (selector === "div[data-delete-origin] button") {
        if (!anyChecked || !hasDeleteButton || useFallbackDeleteButton || onlyWrongDeleteButtons) {
          return null;
        }
        return createDeleteBtn("languageAgnostic");
      }

      if (selector === 'button[aria-label="Delete"]') {
        if (!anyChecked || !hasDeleteButton || onlyWrongDeleteButtons) {
          return null;
        }
        if (useFallbackDeleteButton || putFallbackFirstInDom) {
          return createDeleteBtn("englishFallback");
        }
        return null;
      }

      if (selector === 'button[aria-label*="Delete"]' && onlyWrongDeleteButtons) {
        return createDeleteBtn("wrongWildcardMatch");
      }

      if (isConfirmSelector(selector)) {
        if (hasPreExistingModal) {
          return preExistingConfirmBtn;
        }
        return state.modalOpen && hasConfirmButton ? confirmBtn : null;
      }

      if (isCancelSelector(selector)) {
        return state.modalOpen && hasCancelButton ? cancelBtn : null;
      }

      return null;
    }
  };

  const windowObj = {
    location: { pathname },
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
    KeyboardEvent: class KeyboardEvent {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    },
    Promise,
    Array,
    Number,
    Set,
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
    deleteButtonTimeoutMs: 15,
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
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Tool exited with errors")));
  assert.equal(env.logs.some(([, msg]) => msg.includes("[SUCCESS]")), false);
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
  assert.ok(env.logs.some(([level, msg]) => level === "log" && msg.includes("Tool stopped by user")));
  assert.equal(env.logs.some(([, msg]) => msg.includes("[SUCCESS]")), false);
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

test("refuses to run on Trash, Bin, and Locked Folder pages", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false
  });

  for (const blockedPath of ["/trash", "/bin", "/lockedfolder", "/u/0/trash", "/u/1/lockedfolder"]) {
    const env = createMockEnvironment({ batches: [3], pathname: blockedPath });
    await Promise.resolve(vm.runInContext(source, env.context));

    assert.equal(env.state.deletedPhotoCount, 0);
    assert.equal(env.state.deleteButtonClicks, 0);
    assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Refusing to run")));
  }
});

test("ignores pre-existing modal and clicks only newly opened confirmation modal", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({
    batches: [2],
    hasPreExistingModal: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.preExistingModalClicks, 0);
  assert.equal(env.state.confirmButtonClicks, 1);
  assert.equal(env.state.deletedPhotoCount, 2);
});

test("does not match wildcard Delete buttons when exact Delete selectors are absent", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 15,
    deleteButtonTimeoutMs: 15,
    maxFailures: 1
  });
  const env = createMockEnvironment({
    batches: [2],
    onlyWrongDeleteButtons: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deleteButtonClicks, 0);
  assert.equal(env.state.deletedPhotoCount, 0);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Delete button not found")));
});

test("aborts without overshooting when confirm dialog stays open", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    maxImageCount: 2,
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 25,
    maxFailures: 3
  });
  const env = createMockEnvironment({
    batches: [2, 2],
    keepModalOpen: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.confirmButtonClicks, 1);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("did not close in time")));
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Tool exited with errors")));
});

test("dismisses confirmation modal before deselecting when confirm button is missing", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 15,
    maxFailures: 1
  });
  const env = createMockEnvironment({
    batches: [3],
    hasConfirmButton: false,
    openModalWithoutConfirm: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.cancelButtonClicks, 1);
  assert.equal(env.state.modalOpen, false);
  assert.equal(env.state.remainingBatches[0].every((cb) => !cb.checked), true);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Confirmation button not found")));
});

test("caps selection per batch using CONFIG.batchSize", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    batchSize: 2,
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({ batches: [5] });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 5);
  assert.equal(env.state.deleteButtonClicks, 3);
  assert.equal(env.state.confirmButtonClicks, 3);
});

test("counts actual checked checkboxes rather than assuming all batch clicks succeeded", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    maxImageCount: 3,
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({
    batches: [5],
    ignoreClickIndices: [1]
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  // Batch 1 tries [0,1,2] -> 2 checked (index 1 ignored once); batch 2 selects remaining 1 without overshooting maxImageCount=3.
  assert.ok(env.logs.some(([level, msg]) => level === "log" && msg.includes("[INFO] 2/3 deleted.")));
  assert.ok(env.logs.some(([level, msg]) => level === "log" && msg.includes("[INFO] 3/3 deleted.")));
  assert.equal(env.state.deletedPhotoCount, 3);
});

test("catches unexpected errors, cleans up globals, and logs error exit", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 100
  });
  const env = createMockEnvironment({
    batches: [2],
    throwOnDeleteClick: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.windowObj.__googlePhotosDeleterRunning, false);
  assert.equal(env.windowObj.stopDeleting, undefined);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Unexpected error")));
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Tool exited with errors")));
  assert.equal(env.logs.some(([, msg]) => msg.includes("[SUCCESS]")), false);
});

test("refuses to run if photos are already pre-selected at startup", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    maxImageCount: 2,
    requireConfirm: true,
    pollIntervalMs: 5,
    waitTimeoutMs: 100
  });
  const env = createMockEnvironment({
    batches: [5],
    preSelectedIndices: [0, 1, 2]
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.confirmPrompts, 0);
  assert.equal(env.state.deletedPhotoCount, 0);
  assert.equal(env.state.deleteButtonClicks, 0);
  assert.equal(env.windowObj.__googlePhotosDeleterRunning, undefined);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("3 pre-selected photo(s)")));
});

test("aborts if a failed batch leaves checkboxes selected before next batch", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    maxImageCount: 2,
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 15,
    deleteButtonTimeoutMs: 15,
    maxFailures: 3
  });
  const env = createMockEnvironment({
    batches: [4],
    hasDeleteButton: false,
    ignoreDeselectIndices: [0]
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 0);
  assert.equal(env.windowObj.__googlePhotosDeleterRunning, false);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("1 selected photo(s) before starting the next batch")));
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("Tool exited with errors")));
});

test("dismisses confirmation modal via Escape when cancel button is absent", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 15,
    maxFailures: 1
  });
  const env = createMockEnvironment({
    batches: [2],
    hasConfirmButton: false,
    hasCancelButton: false,
    openModalWithoutConfirm: true,
    closeModalOnEscape: true
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.cancelButtonClicks, 0);
  assert.equal(env.state.escapeDispatches, 1);
  assert.equal(env.state.modalOpen, false);
  assert.equal(env.state.remainingBatches[0].every((cb) => !cb.checked), true);
});

test("uses deleteButtonTimeoutMs independently of waitTimeoutMs", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 500,
    deleteButtonTimeoutMs: 15,
    maxFailures: 2
  });
  const env = createMockEnvironment({
    batches: [2],
    hasDeleteButton: false
  });

  const startedAt = Date.now();
  await Promise.resolve(vm.runInContext(source, env.context));
  const elapsedMs = Date.now() - startedAt;

  assert.equal(env.state.deletedPhotoCount, 0);
  assert.ok(elapsedMs < 400, `Expected deleteButtonTimeoutMs to bail quickly, took ${elapsedMs}ms`);
  assert.ok(env.logs.some(([level, msg]) => level === "error" && msg.includes("2 consecutive failures")));
});

test("waits briefly for checked count to clear between batches before aborting", async () => {
  const source = patchConfig(await fs.readFile(scriptPath, "utf8"), {
    batchSize: 2,
    requireConfirm: false,
    pollIntervalMs: 5,
    waitTimeoutMs: 200,
    deleteButtonTimeoutMs: 100,
    postDeleteDelayMs: 5
  });
  const env = createMockEnvironment({
    batches: [4],
    disconnectDelayMs: 30
  });

  await Promise.resolve(vm.runInContext(source, env.context));

  assert.equal(env.state.deletedPhotoCount, 4);
  assert.equal(env.state.confirmButtonClicks, 2);
  assert.ok(env.logs.some(([level, msg]) => level === "log" && msg.includes("[SUCCESS]")));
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
