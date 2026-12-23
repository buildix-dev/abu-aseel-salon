const path = require("node:path");
const fs = require("node:fs");

const assets = {
  "icons.js": path.join(__dirname, "node_modules/lucide/dist/umd/lucide.min.js"),
  "cairo.woff2": path.join(__dirname, "node_modules/@fontsource-variable/cairo/files/cairo-arabic-wght-normal.woff2"),
  "latin.woff2": path.join(__dirname, "node_modules/@fontsource/oswald/files/oswald-latin-500-normal.woff2"),
};

// Explicit paths keep the backing files in the server bundle even without prebuilt public assets.
if (require.main === module) {
  for (const [target, source] of Object.entries(assets)) {
    fs.copyFileSync(source, path.join(__dirname, "public", target));
  }
}
module.exports = assets;
