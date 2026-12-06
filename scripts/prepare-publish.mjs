import { cp, mkdir, rm } from "node:fs/promises";

// The site is static. Only copy browser assets into Netlify's public directory.
const root = new URL("../", import.meta.url);
const publish = new URL("dist/", root);
await rm(publish, { recursive: true, force: true });
await mkdir(new URL("data/", publish), { recursive: true });
for (const path of [
  "index.html", "styles.css", "script.js", "projects.js", "assets", "visit-admin.css",
  "data/portfolio.json", "data/steam-reviews.json", "data/youtube-views.json",
]) {
  await cp(new URL(path, root), new URL(path, publish), { recursive: true });
}
