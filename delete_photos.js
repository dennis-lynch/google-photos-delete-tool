(() => {
    "use strict";

    // Configuration: edit these values before running if needed.
    const CONFIG = {
        // Maximum number of photos to delete (use Infinity for all photos).
        maxImageCount: Infinity,
        // Maximum number of photos to delete per batch.
        batchSize: 200,
        // Set to true to preview selections on the first batch without deleting anything.
        dryRun: false,
        // Ask for confirmation before deleting the first batch.
        requireConfirm: true,
        // Polling interval and timeouts (in milliseconds) while waiting for UI elements.
        pollIntervalMs: 250,
        waitTimeoutMs: 20000,
        deleteButtonTimeoutMs: 5000,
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
            'button[aria-label="Move to trash"]'
        ],
        confirmationButtons: [
            'div[aria-modal="true"] > div > div > div > button:nth-of-type(2)',
            'div[aria-modal="true"] button:nth-of-type(2)'
        ],
        cancelButtons: [
            'div[aria-modal="true"] > div > div > div > button:nth-of-type(1)',
            'div[aria-modal="true"] button:nth-of-type(1)'
        ]
    };

    const BLOCKED_PATH_PATTERN = /^(?:\/u\/\d+)?\/(?:trash|bin|lockedfolder)(?:\/|$)/i;
    const pathname = typeof window.location?.pathname === "string" ? window.location.pathname : "";
    if (BLOCKED_PATH_PATTERN.test(pathname)) {
        console.error(`[ERROR] Refusing to run on "${pathname}" because deletions here are permanent and cannot be recovered from Trash.`);
        return;
    }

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

    const batchSize = CONFIG.batchSize;
    const isValidBatchSize = batchSize === Infinity || (typeof batchSize === "number" && Number.isInteger(batchSize) && batchSize > 0);
    if (!isValidBatchSize) {
        console.error("[ERROR] Invalid CONFIG.batchSize:", batchSize, "- expected Infinity or a positive integer.");
        return;
    }

    if (maxCount === 0) {
        console.log("[INFO] CONFIG.maxImageCount is 0. Nothing to delete.");
        return;
    }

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

    const countCheckedCheckboxes = () =>
        queryAllFirst(ELEMENT_SELECTORS.checkboxes)
            .filter((el) => el.getAttribute("aria-checked") === "true")
            .length;

    const preSelectedAtStart = countCheckedCheckboxes();
    if (preSelectedAtStart > 0) {
        console.error(
            `[ERROR] Found ${preSelectedAtStart} pre-selected photo(s). ` +
            "Clear the existing selection before running so unintended photos are not deleted."
        );
        return;
    }

    const targetLabel = maxCount === Infinity ? "ALL" : String(maxCount);

    if (!CONFIG.dryRun && CONFIG.requireConfirm && typeof window.confirm === "function") {
        const message = maxCount === Infinity
            ? "Delete ALL visible Google Photos? Library items typically move to Trash (retained for ~30-60 days depending on Google Photos rules), while items in Trash or Locked Folder are deleted permanently."
            : `Delete up to ${maxCount} Google Photos? Library items typically move to Trash (retained for ~30-60 days depending on Google Photos rules), while items in Trash or Locked Folder are deleted permanently.`;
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

    const waitFor = async (predicate, timeoutMs = CONFIG.waitTimeoutMs, { ignoreStop = false } = {}) => {
        const deadline = Date.now() + timeoutMs;
        while (ignoreStop || !stopped) {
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

    const getOpenModals = () =>
        Array.from(document.querySelectorAll('div[aria-modal="true"]'))
            .filter((modal) => modal.getAttribute("aria-hidden") !== "true");

    const findButtonInNewModal = (selectors, preExistingModals) => {
        for (const selector of selectors) {
            const matches = Array.from(document.querySelectorAll(selector));
            for (const button of matches) {
                if (button.disabled) {
                    continue;
                }
                const modal = button.closest('div[aria-modal="true"]');
                if (modal && !preExistingModals.has(modal) && modal.getAttribute("aria-hidden") !== "true") {
                    return button;
                }
            }
        }
        return null;
    };

    const isConfirmationOpen = (preExistingModals) => {
        const hasNewModal = getOpenModals().some((modal) => !preExistingModals.has(modal));
        if (hasNewModal) {
            return true;
        }
        return Boolean(findButtonInNewModal(ELEMENT_SELECTORS.confirmationButtons, preExistingModals));
    };

    const dismissModal = async (preExistingModals) => {
        if (!isConfirmationOpen(preExistingModals)) {
            return true;
        }

        const cancelButton = findButtonInNewModal(ELEMENT_SELECTORS.cancelButtons, preExistingModals);
        if (cancelButton) {
            cancelButton.click();
            const closed = await waitFor(
                () => !isConfirmationOpen(preExistingModals),
                Math.min(2000, CONFIG.waitTimeoutMs),
                { ignoreStop: true }
            );
            if (closed) {
                return true;
            }
        }

        if (typeof KeyboardEvent === "function") {
            const target = getOpenModals().find((modal) => !preExistingModals.has(modal)) || document;
            target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
            const closed = await waitFor(
                () => !isConfirmationOpen(preExistingModals),
                Math.min(2000, CONFIG.waitTimeoutMs),
                { ignoreStop: true }
            );
            if (closed) {
                return true;
            }
        }

        return !isConfirmationOpen(preExistingModals);
    };

    const deselectBatch = (batch) => {
        for (const checkbox of batch) {
            if (checkbox.isConnected && checkbox.getAttribute("aria-checked") === "true") {
                checkbox.click();
            }
        }
    };

    const run = async () => {
        let deletedCount = 0;
        let consecutiveFailures = 0;
        let aborted = false;
        let unexpectedError = null;

        console.log(`[INFO] Starting${CONFIG.dryRun ? " [DRY-RUN]" : ""}. Target: ${targetLabel}. Call window.stopDeleting() to stop.`);

        try {
            while (!stopped && deletedCount < maxCount && consecutiveFailures < CONFIG.maxFailures) {
                if (countCheckedCheckboxes() > 0) {
                    await waitFor(
                        () => countCheckedCheckboxes() === 0,
                        Math.min(2000, CONFIG.waitTimeoutMs)
                    );
                    if (stopped) {
                        break;
                    }
                    const leftoverSelected = countCheckedCheckboxes();
                    if (leftoverSelected > 0) {
                        console.error(
                            `[ERROR] Found ${leftoverSelected} selected photo(s) before starting the next batch; ` +
                            "stopping to avoid deleting or counting unintended items."
                        );
                        aborted = true;
                        break;
                    }
                }

                const checkboxes = await waitFor(() => {
                    const found = queryAllFirst(ELEMENT_SELECTORS.checkboxes)
                        .filter((el) => el.getAttribute("aria-checked") !== "true");
                    return found.length > 0 ? found : null;
                });

                if (stopped) {
                    break;
                }

                if (!checkboxes) {
                    if (deletedCount === 0) {
                        console.log(`[INFO] No images found to delete (checked selectors: ${ELEMENT_SELECTORS.checkboxes.join(", ")}).`);
                    } else {
                        console.log("[INFO] No more images to delete.");
                    }
                    break;
                }

                const remaining = maxCount === Infinity ? checkboxes.length : maxCount - deletedCount;
                const batchLimit = Math.min(remaining, batchSize);
                const batch = checkboxes.slice(0, batchLimit);

                let attemptedSelections = 0;
                for (const checkbox of batch) {
                    if (stopped) {
                        break;
                    }
                    if (checkbox.isConnected && checkbox.getAttribute("aria-checked") !== "true") {
                        checkbox.click();
                        attemptedSelections += 1;
                    }
                }

                if (stopped) {
                    deselectBatch(batch);
                    break;
                }

                if (attemptedSelections === 0) {
                    consecutiveFailures += 1;
                    console.error(`[ERROR] All ${batch.length} candidate checkboxes detached before selection (failure ${consecutiveFailures}/${CONFIG.maxFailures}).`);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                const deleteButton = await waitFor(
                    () => queryFirst(ELEMENT_SELECTORS.deleteButtons),
                    CONFIG.deleteButtonTimeoutMs
                );
                if (stopped) {
                    deselectBatch(batch);
                    break;
                }

                if (!deleteButton) {
                    consecutiveFailures += 1;
                    console.error(
                        `[ERROR] Delete button not found (failure ${consecutiveFailures}/${CONFIG.maxFailures}; ` +
                        `checked=${countCheckedCheckboxes()}, tried=${ELEMENT_SELECTORS.deleteButtons.join(", ")}).`
                    );
                    deselectBatch(batch);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                const selectedInGrid = countCheckedCheckboxes();
                const batchCount = selectedInGrid > 0 ? selectedInGrid : attemptedSelections;

                if (CONFIG.dryRun) {
                    console.log(`[DRY-RUN] Selected ${batchCount} photos and located Delete button. Skipping deletion.`);
                    deselectBatch(batch);
                    break;
                }

                const preExistingModals = new Set(getOpenModals());
                deleteButton.click();

                const confirmButton = await waitFor(() => findButtonInNewModal(ELEMENT_SELECTORS.confirmationButtons, preExistingModals));
                if (stopped) {
                    const closed = await dismissModal(preExistingModals);
                    if (closed) {
                        deselectBatch(batch);
                    } else {
                        console.error("[ERROR] Could not close confirmation dialog while stopping; leaving selection unchanged.");
                    }
                    break;
                }

                if (!confirmButton) {
                    consecutiveFailures += 1;
                    console.error(
                        `[ERROR] Confirmation button not found (failure ${consecutiveFailures}/${CONFIG.maxFailures}; ` +
                        `openModals=${getOpenModals().length}, tried=${ELEMENT_SELECTORS.confirmationButtons.join(", ")}).`
                    );
                    const closed = await dismissModal(preExistingModals);
                    if (!closed) {
                        console.error("[ERROR] Confirmation dialog stayed open without a confirm button; stopping to avoid corrupted state.");
                        aborted = true;
                        break;
                    }
                    deselectBatch(batch);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                confirmButton.click();

                // Finish tracking the in-flight confirmation dialog even if stopDeleting() is called mid-step.
                const modalClosed = await waitFor(
                    () => !isConfirmationOpen(preExistingModals),
                    CONFIG.waitTimeoutMs,
                    { ignoreStop: true }
                );
                if (!modalClosed) {
                    console.error("[ERROR] Confirmation dialog did not close in time after clicking Confirm; stopping to avoid miscounting or double-deleting.");
                    await dismissModal(preExistingModals);
                    aborted = true;
                    break;
                }

                await waitFor(
                    () => !queryFirst(ELEMENT_SELECTORS.deleteButtons),
                    Math.min(5000, CONFIG.waitTimeoutMs),
                    { ignoreStop: true }
                );

                deletedCount += batchCount;
                consecutiveFailures = 0;
                console.log(`[INFO] ${deletedCount}/${targetLabel} deleted.`);

                if (deletedCount < maxCount && !stopped) {
                    await sleep(CONFIG.postDeleteDelayMs);
                }
            }

            if (consecutiveFailures >= CONFIG.maxFailures) {
                console.error(`[ERROR] Stopped after ${CONFIG.maxFailures} consecutive failures.`);
            }
        } catch (error) {
            unexpectedError = error;
            console.error("[ERROR] Unexpected error while deleting photos:", error);
        } finally {
            window[RUNNING_FLAG] = false;
            delete window.stopDeleting;

            if (unexpectedError || aborted || consecutiveFailures >= CONFIG.maxFailures) {
                console.error(`[ERROR] Tool exited with errors. Total deleted: ${deletedCount}.`);
            } else if (stopped) {
                console.log(`[INFO] Tool stopped by user. Total deleted: ${deletedCount}.`);
            } else {
                console.log(`[SUCCESS] Tool exited. Total deleted: ${deletedCount}.`);
            }
        }
    };

    return run();
})();
