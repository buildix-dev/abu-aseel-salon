const path = require("node:path");
const fs = require("node:fs");

const assets = {
  "icons.js": "lucide/dist/umd/lucide.min.js",
  "cairo.woff2": "@fontsource-variable/cairo/files/cairo-arabic-wght-normal.woff2",
  "latin.woff2": "@fontsource/oswald/files/oswald-latin-500-normal.woff2",
};

// Vercel serves public/ directly. Local development can serve the same files without a build.
if (require.main === module) {
  for (const [target, source] of Object.entries(assets)) {
    fs.copyFileSync(path.join(__dirname, "node_modules", source), path.join(__dirname, "public", target));
  }
}
module.exports = assets;
