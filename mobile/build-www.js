const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(__dirname, 'www');
const BANKS_DIR = path.join(ROOT, 'data/banks');
const CATALOG_PATH = path.join(ROOT, 'data/online-catalog.json');

fs.mkdirSync(path.join(WWW, 'css'), { recursive: true });
fs.mkdirSync(path.join(WWW, 'js'), { recursive: true });

// 1. Copy base style.css
fs.copyFileSync(path.join(ROOT, 'public/css/style.css'), path.join(WWW, 'css/style.css'));

// 2. Load built-in banks & online catalog
const banks = fs.readdirSync(BANKS_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(BANKS_DIR, f), 'utf8')))
  .sort((a, b) => (a.order || 999) - (b.order || 999));

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));

// 3. Build single non-module IIFE bundle (zero CORS issues on Android WebView & iOS WKWebView)
const apiSrc = fs.readFileSync(path.join(WWW, 'js/api.js'), 'utf8')
  .replace(/^\s*import\s+.*?;\s*$/gm, '')
  .replace(/export\s+const\s+api\s*=/, 'const api =');

const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8')
  .replace(/^\s*import\s+.*?;\s*$/gm, '');

const bundle = `(function () {
  'use strict';
  const SEED_BANKS = ${JSON.stringify(banks)};
  const ONLINE_CATALOG = ${JSON.stringify(catalog)};

  // --- Mobile API & Native Network Bridge ---
${apiSrc}

  // --- Main App ---
${appSrc}
})();
`;

fs.writeFileSync(path.join(WWW, 'js/mobile-bundle.js'), bundle, 'utf8');
console.log(`Built mobile/www/js/mobile-bundle.js (${banks.length} banks, ${catalog.length} catalog packs, ${(bundle.length / 1024).toFixed(1)} KB)`);
