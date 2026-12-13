(() => {
    "use strict";

    // Configuration: edit these values before running if needed.
    const CONFIG = {
        // Maximum number of photos to delete (use Infinity for all photos).
        maxImageCount: Infinity,
        // Maximum number of photos to delete per batch (50-100 is more reliable than 200).
        batchSize: 100,
        // Set to true to preview selections on the first batch without deleting anything.
        dryRun: false,
        // Ask for confirmation before deleting the first batch.
        requireConfirm: true,
        // Polling interval and timeouts (in milliseconds) while waiting for UI elements.
        pollIntervalMs: 250,
        waitTimeoutMs: 20000,
        deleteButtonTimeoutMs: 5000,
        // Longer timeout for server-side batch deletion after clicking Confirm.
        confirmCloseTimeoutMs: 45000,
        // Short pause after each batch so the Google Photos grid can settle.
        postDeleteDelayMs: 500,
        // Yield to the event loop every N checkbox clicks so the tab stays responsive.
        clickYieldEvery: 25,
        // Bail out after this many consecutive failed batches.
        maxFailures: 3
    };

    // Ordered selector fallbacks (tried from first to last).
    const ELEMENT_SELECTORS = {
        checkboxes: [
            ".ckGgle"
        ],
        clearSelectionButtons: [
            'button[aria-label="Clear selection"]',
            'button[aria-label^="Clear selection"]'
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

    const CONFIRM_TEXT_PATTERN = /^(?:move to trash|delete)$/i;
    const CANCEL_TEXT_PATTERN = /^cancel$/i;
    const SELECT_ALL_LABEL_PATTERN = /\bselect all\b/i;

    // Hostname and permanent-delete path guards.
    const hostname = typeof window.location?.hostname === "string" ? window.location.hostname : "";
    if (hostname !== "photos.google.com") {
        console.error(`[ERROR] Refusing to run on "${hostname || "unknown host"}". Open photos.google.com first.`);
        return;
    }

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

    // Config validation.
    const isPositiveInt = (v) => typeof v === "number" && Number.isInteger(v) && v > 0;
    const isNonNegativeInt = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0;

    const maxCount = CONFIG.maxImageCount;
    if (maxCount !== Infinity && !isNonNegativeInt(maxCount)) {
        console.error("[ERROR] Invalid CONFIG.maxImageCount:", maxCount, "- expected Infinity or a non-negative integer.");
        return;
    }

    const batchSize = CONFIG.batchSize;
    if (batchSize !== Infinity && !isPositiveInt(batchSize)) {
        console.error("[ERROR] Invalid CONFIG.batchSize:", batchSize, "- expected Infinity or a positive integer.");
        return;
    }

    const timingChecks = [
        ["pollIntervalMs", isPositiveInt],
        ["waitTimeoutMs", isPositiveInt],
        ["deleteButtonTimeoutMs", isPositiveInt],
        ["confirmCloseTimeoutMs", isPositiveInt],
        ["postDeleteDelayMs", isNonNegativeInt],
        ["clickYieldEvery", isPositiveInt],
        ["maxFailures", isPositiveInt]
    ];
    for (const [key, validator] of timingChecks) {
        if (!validator(CONFIG[key])) {
            console.error(`[ERROR] Invalid CONFIG.${key}:`, CONFIG[key]);
            return;
        }
    }

    if (maxCount === 0) {
        console.log("[INFO] CONFIG.maxImageCount is 0. Nothing to delete.");
        return;
    }

    // DOM visibility and state helpers.
    const isVisible = (el) => {
        if (!el || !el.isConnected) {
            return false;
        }
        if (el.closest('[aria-hidden="true"]')) {
            return false;
        }
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    };

    const isEnabled = (el) =>
        Boolean(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true";

    const isPhotoCheckbox = (el) => {
        const label = el.getAttribute("aria-label") || "";
        return !SELECT_ALL_LABEL_PATTERN.test(label);
    };

    const queryFirstVisible = (selectors, { requireEnabled = false } = {}) => {
        for (const selector of selectors) {
            const elements = document.querySelectorAll(selector);
            for (const element of elements) {
                if (isVisible(element) && (!requireEnabled || isEnabled(element))) {
                    return element;
                }
            }
        }
        return null;
    };

    const queryAllVisible = (selectors, filterFn = null) => {
        for (const selector of selectors) {
            const elements = Array.from(document.querySelectorAll(selector))
                .filter((el) => isVisible(el) && (!filterFn || filterFn(el)));
            if (elements.length > 0) {
                return elements;
            }
        }
        return [];
    };

    const countCheckedCheckboxes = () => {
        for (const selector of ELEMENT_SELECTORS.checkboxes) {
            const checked = Array.from(document.querySelectorAll(`${selector}[aria-checked="true"]`))
                .filter((el) => isVisible(el) && isPhotoCheckbox(el));
            if (checked.length > 0) {
                return checked.length;
            }
        }
        return 0;
    };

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
            ? "Move ALL visible Google Photos to Trash? Items in Trash are typically retained for 30-60 days before permanent deletion."
            : `Move up to ${maxCount} Google Photos to Trash? Items in Trash are typically retained for 30-60 days before permanent deletion.`;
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
        Array.from(document.querySelectorAll('div[aria-modal="true"]')).filter(isVisible);

    const getNewModals = (preExistingModals) =>
        getOpenModals().filter((modal) => !preExistingModals.has(modal));

    const isConfirmationOpen = (preExistingModals) =>
        getNewModals(preExistingModals).length > 0;

    const findButtonInNewModal = (selectors, textPattern, preExistingModals) => {
        const newModals = getNewModals(preExistingModals);
        if (newModals.length === 0) {
            return null;
        }

        // Prefer matching by accessible label or visible button text.
        for (const modal of newModals) {
            const buttons = Array.from(modal.querySelectorAll("button"));
            for (const button of buttons) {
                if (!isVisible(button) || !isEnabled(button)) {
                    continue;
                }
                const label = (button.getAttribute("aria-label") || button.textContent || "").trim();
                if (textPattern.test(label)) {
                    return button;
                }
            }
        }

        // Fall back to positional selectors (useful for non-English locales).
        for (const selector of selectors) {
            const matches = Array.from(document.querySelectorAll(selector));
            for (const button of matches) {
                if (!isVisible(button) || !isEnabled(button)) {
                    continue;
                }
                const modal = button.closest('div[aria-modal="true"]');
                if (modal && !preExistingModals.has(modal) && isVisible(modal)) {
                    return button;
                }
            }
        }

        return null;
    };

    const dismissModal = async (preExistingModals) => {
        if (!isConfirmationOpen(preExistingModals)) {
            return true;
        }

        const cancelButton = findButtonInNewModal(
            ELEMENT_SELECTORS.cancelButtons,
            CANCEL_TEXT_PATTERN,
            preExistingModals
        );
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
            const target = getNewModals(preExistingModals)[0] || document;
            target.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Escape",
                code: "Escape",
                bubbles: true,
                cancelable: true
            }));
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

    const deselectBatch = async (batch) => {
        // Prefer the toolbar's Clear Selection button so virtualized items are also cleared.
        const clearBtn = queryFirstVisible(ELEMENT_SELECTORS.clearSelectionButtons, { requireEnabled: true });
        if (clearBtn) {
            clearBtn.click();
            const cleared = await waitFor(
                () => countCheckedCheckboxes() === 0,
                Math.min(2000, CONFIG.waitTimeoutMs),
                { ignoreStop: true }
            );
            if (cleared) {
                return;
            }
        }

        if (typeof KeyboardEvent === "function") {
            document.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Escape",
                code: "Escape",
                bubbles: true,
                cancelable: true
            }));
            const cleared = await waitFor(
                () => countCheckedCheckboxes() === 0,
                Math.min(1000, CONFIG.waitTimeoutMs),
                { ignoreStop: true }
            );
            if (cleared) {
                return;
            }
        }

        // Fall back to unchecking any still-connected checkboxes individually.
        for (const checkbox of batch) {
            if (isVisible(checkbox) && checkbox.getAttribute("aria-checked") === "true") {
                checkbox.click();
            }
        }
    };

    const nudgeScroll = async () => {
        const candidates = [
            document.scrollingElement,
            ...Array.from(document.querySelectorAll("div, main")).filter((el) => {
                if (!isVisible(el)) return false;
                const style = window.getComputedStyle(el);
                return (style.overflowY === "auto" || style.overflowY === "scroll") &&
                    el.scrollHeight > el.clientHeight + 50;
            })
        ].filter(Boolean);

        for (const el of candidates) {
            const prevTop = el.scrollTop;
            el.scrollTop = prevTop + 300;
            el.dispatchEvent(new Event("scroll", { bubbles: true }));
            await sleep(150);
            el.scrollTop = prevTop;
            el.dispatchEvent(new Event("scroll", { bubbles: true }));
        }
    };

    const findUncheckedPhotoCheckboxes = () =>
        queryAllVisible(
            ELEMENT_SELECTORS.checkboxes,
            (el) => el.getAttribute("aria-checked") !== "true" && isPhotoCheckbox(el)
        );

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

                let checkboxes = await waitFor(() => {
                    const found = findUncheckedPhotoCheckboxes();
                    return found.length > 0 ? found : null;
                });

                // If the virtualized grid hasn't hydrated after a deletion, nudge scroll once and re-check.
                if (!checkboxes && !stopped && deletedCount > 0) {
                    await nudgeScroll();
                    checkboxes = await waitFor(() => {
                        const found = findUncheckedPhotoCheckboxes();
                        return found.length > 0 ? found : null;
                    }, Math.min(5000, CONFIG.waitTimeoutMs));
                }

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
                    if (isVisible(checkbox) && checkbox.getAttribute("aria-checked") !== "true") {
                        checkbox.click();
                        attemptedSelections += 1;
                        if (attemptedSelections % CONFIG.clickYieldEvery === 0) {
                            await sleep(0);
                        }
                    }
                }

                if (stopped) {
                    await deselectBatch(batch);
                    break;
                }

                if (attemptedSelections === 0) {
                    consecutiveFailures += 1;
                    console.error(`[ERROR] All ${batch.length} candidate checkboxes detached before selection (failure ${consecutiveFailures}/${CONFIG.maxFailures}).`);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                const deleteButton = await waitFor(
                    () => queryFirstVisible(ELEMENT_SELECTORS.deleteButtons, { requireEnabled: true }),
                    CONFIG.deleteButtonTimeoutMs
                );
                if (stopped) {
                    await deselectBatch(batch);
                    break;
                }

                if (!deleteButton) {
                    consecutiveFailures += 1;
                    console.error(
                        `[ERROR] Delete button not found (failure ${consecutiveFailures}/${CONFIG.maxFailures}; ` +
                        `checked=${countCheckedCheckboxes()}, tried=${ELEMENT_SELECTORS.deleteButtons.join(", ")}).`
                    );
                    await deselectBatch(batch);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                const selectedInGrid = countCheckedCheckboxes();
                const batchCount = selectedInGrid > 0 ? selectedInGrid : attemptedSelections;

                if (maxCount !== Infinity && batchCount > remaining) {
                    console.error(
                        `[ERROR] Selected ${batchCount} photo(s), which exceeds remaining limit (${remaining}). ` +
                        "Clearing selection and stopping to prevent over-deletion."
                    );
                    await deselectBatch(batch);
                    aborted = true;
                    break;
                }

                if (CONFIG.dryRun) {
                    console.log(`[DRY-RUN] Selected ${batchCount} photos and located Delete button. Skipping deletion.`);
                    await deselectBatch(batch);
                    break;
                }

                const preExistingModals = new Set(getOpenModals());
                deleteButton.click();

                const confirmButton = await waitFor(() =>
                    findButtonInNewModal(
                        ELEMENT_SELECTORS.confirmationButtons,
                        CONFIRM_TEXT_PATTERN,
                        preExistingModals
                    )
                );
                if (stopped) {
                    const closed = await dismissModal(preExistingModals);
                    if (closed) {
                        await deselectBatch(batch);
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
                    await deselectBatch(batch);
                    await sleep(CONFIG.pollIntervalMs);
                    continue;
                }

                confirmButton.click();

                // Finish tracking the in-flight confirmation dialog even if stopDeleting() is called mid-step.
                const modalClosed = await waitFor(
                    () => !isConfirmationOpen(preExistingModals),
                    CONFIG.confirmCloseTimeoutMs,
                    { ignoreStop: true }
                );
                if (!modalClosed) {
                    console.error("[ERROR] Confirmation dialog did not close in time after clicking Confirm; stopping to avoid miscounting or double-deleting.");
                    await dismissModal(preExistingModals);
                    aborted = true;
                    break;
                }

                await waitFor(
                    () => !queryFirstVisible(ELEMENT_SELECTORS.deleteButtons),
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
