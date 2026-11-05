// Bundles src/ into dist/worker.js (single ES module) and injects hero/item constants into the UI.
import { build } from "esbuild";
import fs from "fs";
import { HEROES, ITEMS, ITEM_IDS } from "../src/constants.js";
import { DROP_TOP, DROP_PLAYER } from "../src/trim.js";
const heroes = Object.fromEntries(Object.entries(HEROES).map(([id, h]) => [id, [h.n, h.k, h.a || "", (h.r || []).slice(0, 3)]]));
const items = Object.fromEntries(Object.entries(ITEMS).map(([k, v]) => [k, [v[0], v[1]]]));
fs.writeFileSync("src/ui.gen.html", fs.readFileSync("src/ui.html", "utf8")
  .replace("__HEROES__", JSON.stringify(heroes)).replace("__ITEMS__", JSON.stringify(items)).replace("__ITEM_IDS__", JSON.stringify(ITEM_IDS))
  .replace("__DROP_TOP__", JSON.stringify(DROP_TOP)).replace("__DROP_PLAYER__", JSON.stringify(DROP_PLAYER)));
await build({ entryPoints: ["src/worker.js"], bundle: true, format: "esm", outfile: "dist/worker.js", loader: { ".html": "text" }, minify: false, target: "es2022", logLevel: "info",
  plugins: [{ name: "ui", setup(b) { b.onResolve({ filter: /^\.\/ui\.html$/ }, (a) => ({ path: new URL("../src/ui.gen.html", import.meta.url).pathname })); } }] });
