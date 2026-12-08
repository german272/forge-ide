// Renders icon.svg to build-resources/icon.icns (the macOS app icon electron-builder picks up) and icon.png.
// Run with Electron (an offscreen window rasterizes the SVG, no extra dependencies), from the repository root:
//   node_modules/.bin/electron applications/electron/build-resources/icon/make-icon.cjs
// Needs macOS `sips` and `iconutil`. The outputs are checked in; rerun only after changing icon.svg.
'use strict';
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const here = __dirname;
const resources = path.resolve(here, '..');
const SIZE = 1024;
/** iconutil's iconset: base size × scale. */
const ICONSET = [16, 32, 128, 256, 512].flatMap(size => [[size, 1], [size, 2]]);

app.dock?.hide();
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
    const svg = fs.readFileSync(path.join(here, 'icon.svg'), 'utf8');
    const html = `<!DOCTYPE html><html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`;
    const win = new BrowserWindow({
        width: SIZE, height: SIZE, show: false, transparent: true, frame: false, useContentSize: true,
        webPreferences: { offscreen: true }
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    // Give the offscreen compositor a frame.
    await new Promise(resolve => setTimeout(resolve, 300));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
    const png = image.resize({ width: SIZE, height: SIZE, quality: 'best' }).toPNG();
    const master = path.join(resources, 'icon.png');
    fs.writeFileSync(master, png);

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-icon-'));
    const iconset = path.join(work, 'icon.iconset');
    fs.mkdirSync(iconset);
    for (const [size, scale] of ICONSET) {
        const pixels = size * scale;
        const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
        execFileSync('sips', ['-z', String(pixels), String(pixels), master, '--out', path.join(iconset, name)], { stdio: 'ignore' });
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, 'icon.icns')]);
    fs.rmSync(work, { recursive: true, force: true });
    console.log(`make-icon: wrote ${path.join(resources, 'icon.icns')} and icon.png`);
    app.quit();
}).catch(error => {
    console.error(error);
    app.exit(1);
});
