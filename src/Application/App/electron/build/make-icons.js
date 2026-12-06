/*
 * Rasterises build/icon.svg into every app icon asset, using Electron itself
 * (already a devDependency) so it needs nothing else installed:
 *
 *   npm run icons
 *
 * Writes, all from the one master:
 *   build/app-icon.png      512px, full bleed — the BrowserWindow icon (main.js)
 *                           and what electron-builder uses for Linux
 *   build/app-icon.ico      16/24/32/48/64/128/256, full bleed — Windows
 *   build/app-icon-mac.png  1024px, the master inset to 824px on Apple's grid
 *                           (electron-builder turns it into the .icns)
 *
 * Each size is rendered from the vector rather than downscaled from one
 * bitmap, so the small Windows sizes stay crisp.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BUILD = __dirname;
const MASTER = path.join(BUILD, 'icon.svg');

const SQUARE_PNG = { file: 'app-icon.png', size: 512 };
const MAC_PNG = { file: 'app-icon-mac.png', size: 1024 };
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// Apple's macOS grid: the artwork fills 824 of a 1024 canvas, centred.
const MAC_CONTENT = 824;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-icons-'));

/** The master, scaled into a `size` canvas and optionally inset for macOS. */
function sheet(svg, size, inset = 0) {
  const box = size - inset * 2;
  const scale = box / 1024; // the master's own viewBox
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  return `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;background:transparent}svg{display:block}</style>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <g transform="translate(${inset} ${inset}) scale(${scale})">${inner}</g>
</svg>`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * PNG bytes of the master rendered at `size` (optionally inset).
 *
 * One offscreen window, resized and captured at each size; the page goes to a
 * temp file rather than a data: URL, which Chromium refuses past a point. The
 * compositor occasionally has no frame ready the moment the load resolves, so
 * each capture waits for two painted frames and is retried before giving up.
 */
async function render(win, svg, size, inset = 0) {
  const file = path.join(scratch, `icon-${size}-${inset}.html`);
  fs.writeFileSync(file, sheet(svg, size, inset));
  win.setContentSize(size, size);
  await win.loadFile(file);

  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      // Two frames: the first can still be the previous page's.
      await win.webContents.executeJavaScript(
        'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'
      );
      const image = await win.webContents.capturePage();
      const { width, height } = image.getSize();
      if (width !== size || height !== size) throw new Error(`captured ${width}x${height}, wanted ${size}`);
      const png = image.toPNG();
      if (!png.length) throw new Error('empty capture');
      return png;
    } catch (error) {
      lastError = error;
      await sleep(150);
    }
  }
  throw new Error(`could not render ${size}px: ${lastError && lastError.message}`);
}

/** An .ico wrapping PNG images, one per size (Vista+ reads PNG entries). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(images.length, 4);

  let offset = header.length + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // 0 means 256
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // palette colours
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

async function main() {
  const svg = fs.readFileSync(MASTER, 'utf8');
  const largest = Math.max(SQUARE_PNG.size, MAC_PNG.size, ...ICO_SIZES);
  const win = new BrowserWindow({
    width: largest,
    height: largest,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, sandbox: false },
  });

  const write = (file, buf) => {
    fs.writeFileSync(path.join(BUILD, file), buf);
    console.log(`  ${file}  ${(buf.length / 1024).toFixed(1)} kB`);
  };

  try {
    console.log(`Rendering ${path.relative(process.cwd(), MASTER)}`);
    write(SQUARE_PNG.file, await render(win, svg, SQUARE_PNG.size));
    write(MAC_PNG.file, await render(win, svg, MAC_PNG.size, (MAC_PNG.size - MAC_CONTENT) / 2));

    const images = [];
    for (const size of ICO_SIZES) images.push({ size, png: await render(win, svg, size) });
    write('app-icon.ico', ico(images));
  } finally {
    win.destroy();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

app.disableHardwareAcceleration();
app
  .whenReady()
  .then(main)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
