import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const landingDir = path.resolve(__dirname, '..');
const distDir = path.join(landingDir, 'dist');
const rootDir = path.resolve(landingDir, '..');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

if (!fs.existsSync(distDir)) {
  console.error('dist/ not found. Run astro build first.');
  process.exit(1);
}

// 1. Copy root index.html and styled error pages (403, 404, 500)
fs.copyFileSync(path.join(distDir, 'index.html'), path.join(rootDir, 'index.html'));
if (fs.existsSync(path.join(distDir, '404.html'))) {
  fs.copyFileSync(path.join(distDir, '404.html'), path.join(rootDir, '404.html'));
}
for (const code of ['403', '500']) {
  const flat = path.join(distDir, `${code}.html`);
  const nested = path.join(distDir, code, 'index.html');
  if (fs.existsSync(flat)) {
    fs.copyFileSync(flat, path.join(rootDir, `${code}.html`));
  } else if (fs.existsSync(nested)) {
    fs.copyFileSync(nested, path.join(rootDir, `${code}.html`));
  }
}

// 2. Copy compiled Astro assets into assets/site
const srcAssets = path.join(distDir, 'assets', 'site');
const dstAssets = path.join(rootDir, 'assets', 'site');
if (fs.existsSync(dstAssets)) {
  fs.rmSync(dstAssets, { recursive: true, force: true });
}
if (fs.existsSync(srcAssets)) {
  copyDir(srcAssets, dstAssets);
}

// 3. Copy /explorar/ static route
const srcExplorar = path.join(distDir, 'explorar');
const dstExplorar = path.join(rootDir, 'explorar');
if (fs.existsSync(dstExplorar)) {
  fs.rmSync(dstExplorar, { recursive: true, force: true });
}
if (fs.existsSync(srcExplorar)) {
  copyDir(srcExplorar, dstExplorar);
}

// 4. Documentación: mismas URLs de siempre (docs/help/*.html, docs/privacy.html, docs/terms.html)
const docsDist = path.join(distDir, 'docs');
for (const dir of ['', 'help']) {
  for (const entry of fs.readdirSync(path.join(docsDist, dir), { withFileTypes: true })) {
    const page = path.join(docsDist, dir, entry.name, 'index.html');
    if (entry.isDirectory() && fs.existsSync(page)) {
      fs.copyFileSync(page, path.join(rootDir, 'docs', dir, `${entry.name}.html`));
    }
  }
}

console.log('Published Astro landing to root (index.html, 403.html, 404.html, 500.html, explorar/, assets/site/).');
