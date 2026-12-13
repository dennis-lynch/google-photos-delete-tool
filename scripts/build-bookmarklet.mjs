import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minify } from "terser";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const sourcePath = path.join(rootDir, "delete_photos.js");
const outputPath = path.join(rootDir, "delete_photos.bookmarklet.js");

const isCheckMode = process.argv.includes("--check");

const source = await fs.readFile(sourcePath, "utf8");
const result = await minify(source, {
  compress: {
    passes: 2
  },
  mangle: true,
  format: {
    comments: false
  }
});

if (!result.code) {
  throw new Error("Terser produced empty output for delete_photos.js");
}

const bookmarklet = `javascript:${encodeURIComponent(`${result.code}void 0;`)}`;

if (isCheckMode) {
  const existing = await fs.readFile(outputPath, "utf8").catch(() => null);
  if (existing !== bookmarklet) {
    console.error("delete_photos.bookmarklet.js is out of date. Run `npm run build:bookmarklet`.");
    process.exit(1);
  }
  console.log("delete_photos.bookmarklet.js is up to date.");
} else {
  await fs.writeFile(outputPath, bookmarklet, "utf8");
  console.log(`Wrote ${path.basename(outputPath)} (${bookmarklet.length} bytes).`);
}
