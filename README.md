**See my blog at: https://mrishab.io** to read more about my projects and open-source contributions

**You can support my work by donating to: https://ko-fi.com/mrishab**

# Google Photos Delete All Tool
If you have ever wanted to delete thousands of photos from [Google Photos](https://photos.google.com/) without clicking them one by one, this tool automates selecting visible batches and moving them to Trash while you watch.

> [!IMPORTANT]
> Deleted library photos are typically moved to **Google Photos Trash** (where Google retains them temporarily—commonly 30–60 days depending on Google Photos' current rules—before permanent deletion). Your Google storage quota is **not** freed until you manually empty the Trash. The script refuses to run on Trash, Bin, or Locked Folder pages where deletions are permanent.

# Getting Started
Follow the step-by-step instructions below to run the tool.

## Prerequisites
- A modern desktop web browser (Google Chrome, Microsoft Edge, Mozilla Firefox, etc.).
- A Google account with photos in [Google Photos](https://photos.google.com/). (The primary delete button selector is language-agnostic; English UI at `https://photos.google.com/?hl=en` also enables the `aria-label="Delete"` fallback.)

## Assumptions
The steps below describe Google Chrome on desktop. Other modern browsers work similarly, though menu names and shortcuts may differ slightly.

## Option A: Run from Developer Tools Console
1) [Login into your Google Account](https://accounts.google.com/ServiceLogin).

![Google Account Sign-in Page](images/google-signin-page.jpg)

2) Go to [Google Photos](https://photos.google.com/).

![Google Photos Page](images/google-photos-page.jpg)

_Note: Once signed in, you should see your photo grid._

3) **(Optional) Disable image loading** for Google Photos in your browser to reduce CPU, RAM, and network usage:

   - **On Chrome**

      1) Click the site settings icon to the left of the URL bar -> **Site settings**.

      2) Set **Images** to **Block**.

     ![Google Chrome Site Settings Menu](images/image_block.png)

      3) Reload Google Photos.

4) Open Developer Tools using any of these options:

   - **Keyboard Shortcut**: `Ctrl + Shift + I` (Windows/Linux) or `Cmd + Option + I` (Mac).
   - **From the Page**: Right-click an empty area and select **Inspect**.

     ![Google Chrome Right Click Pop-up Menu](images/chrome-popup-menu.jpg)

   - **From Menu**: Click ![Google Chrome Menu Icon](images/chrome-menu-icon.jpg) -> **More tools** -> **Developer tools**.

     ![Google Chrome Menu Developer Tools](images/chrome-menu-popup.jpg)

5) Click the **Console** tab.
   ![Google Chrome Console on Google Photos page](images/chrome-console.jpg)

   _If Chrome displays a pasting warning the first time you use DevTools Console, type `allow pasting` and press **Enter** before pasting any script. Only run code you have reviewed and understand._

6) Copy the code from [delete_photos.js](delete_photos.js) and paste it into the console.
   ![The Code in Chrome Console](images/code-in-console.jpg)

   Optional configuration is inside `CONFIG` at the top of [delete_photos.js](delete_photos.js):
   - `maxImageCount`: `Infinity` to delete all visible photos, or a non-negative integer (e.g. `500`) to cap the run.
   - `batchSize`: maximum number of photos selected and deleted per batch (default `200`).
   - `dryRun`: set to `true` to select and preview the first batch without deleting anything.
   - `requireConfirm`: `true` by default; prompts with a confirmation dialog before deleting.
   - `pollIntervalMs` / `waitTimeoutMs` / `deleteButtonTimeoutMs` / `postDeleteDelayMs`: polling and settle timings in milliseconds.
   - `maxFailures`: stops automatically after this many consecutive failed batches (default `3`).

7) Press **Enter** to start. Confirm the prompt (if `requireConfirm` is `true`) and leave the tab visible while it runs.

8) To stop early at any time without closing the tab, run `window.stopDeleting()` in the console.

## Option B: Run as a Bookmarklet
[delete_photos.bookmarklet.js](delete_photos.bookmarklet.js) is a minified, URL-encoded bookmarklet generated directly from [delete_photos.js](delete_photos.js).

1) Create a new bookmark in your browser.
2) Copy the entire single line from [delete_photos.bookmarklet.js](delete_photos.bookmarklet.js) and paste it into the bookmark's **URL** field.
3) Open [Google Photos](https://photos.google.com/) and click the bookmark to run.

# Go Faster & Reliability Tips

- **Keep the tab in the foreground:** Browsers heavily throttle JavaScript timers in background or minimized tabs. Keep the Google Photos window active/visible while deleting.
- **Zoom out to delete larger batches:** The script selects checkboxes currently rendered in the viewport. Zooming out increases the number of photos deleted per cycle:
  - Windows / Linux: `Ctrl + -`
  - Mac: `Cmd + -`
- **Block images** (Step 3 above) to avoid decoding thousands of thumbnails.

# Debugging & FAQs

1) **The script stops with `[ERROR] Delete button not found` or `Confirmation button not found`.**
   - On a slow connection or device, increase `CONFIG.waitTimeoutMs` (default `20000`), `CONFIG.deleteButtonTimeoutMs` (default `5000`), and `CONFIG.postDeleteDelayMs` (default `500`) in [delete_photos.js](delete_photos.js).
   - Google Photos periodically updates its DOM classes/attributes. If selectors break, check and update `ELEMENT_SELECTORS` at the top of [delete_photos.js](delete_photos.js).

2) **It checks and unchecks photos, or stops early.**
   - Make sure you are on the main photo grid (`https://photos.google.com/?hl=en`) and no modal or search filter is blocking selection.
   - If the script exits after network delays, you can safely re-run it in the same console by pressing **Up Arrow** then **Enter**.

3) **I accidentally deleted photos I wanted to keep.**
   - Open **Trash** in Google Photos to restore them before Google's Trash retention window expires.

# Development

[delete_photos.js](delete_photos.js) is the single source of truth; [delete_photos.bookmarklet.js](delete_photos.bookmarklet.js) is generated from it.

```sh
npm install
npm run lint
npm run build:bookmarklet
npm run check:bookmarklet
npm test
```
