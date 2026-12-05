// Renders public/icons/icon.svg to the PNG sizes Chrome wants (16, 32, 48, 128).
// The PNGs are committed, so a normal build doesn't need this; run it after
// changing the SVG:
//
//   node scripts/build-icons.cjs [path/to/puppeteer]
//
// Uses headless Chrome through Puppeteer. Pass Puppeteer's path if it isn't
// installed here (e.g. ../zbb-budget/node_modules/puppeteer).
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const puppeteer = require(process.argv[2] ? path.resolve(process.argv[2]) : "puppeteer");
const svg = fs.readFileSync(path.join(root, "public/icons/icon.svg"), "utf8");
const SIZES = [16, 32, 48, 128];

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const size of SIZES) {
      await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
      await page.setContent(
        `<!doctype html><html><body style="margin:0;background:transparent">
         <img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" width="${size}" height="${size}" style="display:block">
         </body></html>`
      );
      await page.waitForFunction(() => document.querySelector("img").complete);
      const out = path.join(root, `public/icons/icon-${size}.png`);
      await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
      console.log("wrote", path.relative(root, out));
    }
  } finally {
    await browser.close();
  }
})();
