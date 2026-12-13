(() => {
    "use strict";

    // Configuration: edit these values before running if needed.
    const CONFIG = {
        // Maximum number of photos to delete (use Infinity for all photos).
        maxImageCount: Infinity,
        // Set to true to preview selections on the first batch without deleting anything.
        dryRun: false,
        // Ask for confirmation before deleting the first batch.
        requireConfirm: true,
        // Polling interval and timeout (in milliseconds) while waiting for UI elements.
        pollIntervalMs: 250,
        waitTimeoutMs: 20000,
        // Short pause after each batch so the Google Photos grid can settle.
        postDeleteDelayMs: 500,
        // Bail out after this many consecutive failed batches.
        maxFailures: 3
    };

    // Ordered selector fallbacks (tried from first to last).
    const ELEMENT_SELECTORS = {
        checkboxes: [
            ".ckGgle"
        ],
        deleteButtons: [
            "div[data-delete-origin] button",
            'button[aria-label="Delete"]',
            'button[aria-label*="Delete"]'
        ],
        confirmationButtons: [
            'div[aria-modal="true"] > div > div > div > button:nth-of-type(2)',
            'div[aria-modal="true"] button:nth-of-type(2)'
        ]
    };

    const RUNNING_FLAG = "__googlePhotosDeleterRunning";
    if (window[RUNNING_FLAG]) {
        console.warn("[WARN] Google Photos delete tool is already running. Call window.stopDeleting() to stop it.");
        return;
    }

    const maxCount = CONFIG.maxImageCount;
    const isValidCount = maxCount === Infinity || (typeof maxCount === "number" && Number.isInteger(maxCount) && maxCount >= 0);
    if (!isValidCount) {
        console.error("[ERROR] Invalid CONFIG.maxImageCount:", maxCount, "- expected Infinity or a non-negative integer.");
        return;
    }

    if (maxCount === 0) {
        console.log("[INFO] CONFIG.maxImageCount is 0. Nothing to delete.");
        return;
    }

    const targetLabel = maxCount === Infinity ? "ALL" : String(maxCount);

    if (!CONFIG.dryRun && CONFIG.requireConfirm && typeof window.confirm === "function") {
        const message = maxCount === Infinity
            ? "Move ALL visible Google Photos to Trash? You can still recover them from Trash for ~60 days."
            : `Move up to ${maxCount} Google Photos to Trash? You can still recover them from Trash for ~60 days.`;
        if (!window.confirm(message)) {
            console.log("[INFO] Deletion cancelled by user.");
            return;
        }
    }

    let stopped = false;
    window[RUNNING_FLAG] = true;
    window.stopDeleting = () => {
        stopped = true;
        console.log("[INFO] Stop requested. Finishing current step...");
    };

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const queryFirst = (selectors) => {
        for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (element) {
                return element;
            }
        }
        return null;
    };

    const queryAllFirst = (selectors) => {
        for (const selector of selectors) {
            const elements = Array.from(document.querySelectorAll(selector));
            if (elements.length > 0) {
                return elements;
            }
        }
        return [];
    };

    const waitFor = async (predicate, timeoutMs = CONFIG.waitTimeoutMs) => {
        const deadline = Date.now() + timeoutMs;
        while (!stopped) {
            const value = predicate();
            if (value) {
                return value;
            }
            if (Date.now() >= deadline) {
                return null;
            }
            await sleep(CONFIG.pollIntervalMs);
        }
        return null;
    };

    const deselectBatch = (batch) => {
        for (const checkbox of batch) {
            if (checkbox.isConnected && checkbox.getAttribute("aria-checked") !== "false") {
                checkbox.click();
            }
        }
    };

    const run = async () => {
        let deletedCount = 0;
        let consecutiveFailures = 0;

        console.log(`[INFO] Starting${CONFIG.dryRun ? " [DRY-RUN]" : ""}. Target: ${targetLabel}. Call window.stopDeleting() to stop.`);

        try {
            while (!stopped && deletedCount < maxCount && consecutiveFailures < CONFIG.maxFailures) {
                const checkboxes = await waitFor(() => {
                    const found = queryAllFirst(ELEMENT_SELECTORS.checkboxes)
                        .filter((el) => el.getAttribute("aria-checked") !== "true");
                    return found.length > 0 ? found : null;
                });

                if (stopped) {
                    break;
                }

                if (!checkboxes) {
                    console.log("[INFO] No more images to delete.");
                    break;
                }

                const remaining = maxCount === Infinity ? checkboxes.length : maxCount - deletedCount;
                const batch = checkboxes.slice(0, remaining);

                for (const checkbox of batch) {
                    checkbox.click();
                }

                const deleteButton = await waitFor(() => queryFirst(ELEMENT_SELECTORS.deleteButtons));
                if (stopped) {
                    deselectBatch(batch);
                    break;
                }

                if (!deleteButton) {
                    consecutiveFailures += 1;
                    console.error(`[ERROR] Delete button not found (failure ${consecutiveFailures}/${CONFIG.maxFailures}).`);
                    deselectBatch(batch);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                if (CONFIG.dryRun) {
                    console.log(`[DRY-RUN] Selected ${batch.length} photos and located Delete button. Skipping deletion.`);
                    deselectBatch(batch);
                    break;
                }

                deleteButton.click();

                const confirmButton = await waitFor(() => queryFirst(ELEMENT_SELECTORS.confirmationButtons));
                if (stopped) {
                    break;
                }

                if (!confirmButton) {
                    consecutiveFailures += 1;
                    console.error(`[ERROR] Confirmation button not found (failure ${consecutiveFailures}/${CONFIG.maxFailures}).`);
                    deselectBatch(batch);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                confirmButton.click();

                // Wait for the confirmation dialog and selection toolbar to close before starting the next batch.
                const modalClosed = await waitFor(() => !queryFirst(ELEMENT_SELECTORS.confirmationButtons));
                if (!modalClosed && !stopped) {
                    consecutiveFailures += 1;
                    console.error(`[ERROR] Confirmation dialog did not close in time (failure ${consecutiveFailures}/${CONFIG.maxFailures}).`);
                    continue;
                }

                await waitFor(() => !queryFirst(ELEMENT_SELECTORS.deleteButtons), Math.min(5000, CONFIG.waitTimeoutMs));

                deletedCount += batch.length;
                consecutiveFailures = 0;
                console.log(`[INFO] ${deletedCount}/${targetLabel} moved to Trash.`);

                if (deletedCount < maxCount && !stopped) {
                    await sleep(CONFIG.postDeleteDelayMs);
                }
            }

            if (consecutiveFailures >= CONFIG.maxFailures) {
                console.error(`[ERROR] Stopped after ${CONFIG.maxFailures} consecutive failures.`);
            }
        } finally {
            window[RUNNING_FLAG] = false;
            delete window.stopDeleting;
            console.log(`[SUCCESS] Tool exited. Total moved to Trash: ${deletedCount}.`);
        }
    };

    return run();
})();
