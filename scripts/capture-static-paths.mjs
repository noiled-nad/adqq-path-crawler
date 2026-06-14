import { chromium } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_START_URL =
  'https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup';

const MENU_KEY_RE =
  /menu|nav|route|permission|privilege|module|feature|config|tool|asset|portal|entry|children|items|routes|path|url|title|name|label|text/i;
const SECRET_KEY_RE = /token|ticket|secret|auth|cookie|csrf|session|password|credential/i;
const ROUTE_RE = /(?:https?:\/\/ad\.qq\.com)?\/atlas\/[^"'\\\s)<>]+/g;
const CHINESE_RE = /[\u4e00-\u9fa5]{2,}/g;

function parseArgs(argv) {
  const args = {
    startUrl: DEFAULT_START_URL,
    auth: 'adqq_auth_state.json',
    out: 'outputs/static_paths_latest.json',
    channel: undefined,
    headed: false,
    waitMs: 8_000,
    maxResponses: 200,
    maxScripts: 80,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--start-url' || item === '--url') args.startUrl = argv[++i];
    else if (item === '--auth') args.auth = argv[++i];
    else if (item === '--out') args.out = argv[++i];
    else if (item === '--channel') args.channel = argv[++i];
    else if (item === '--headed') args.headed = true;
    else if (item === '--wait-ms') args.waitMs = Number(argv[++i]);
    else if (item === '--max-responses') args.maxResponses = Number(argv[++i]);
    else if (item === '--max-scripts') args.maxScripts = Number(argv[++i]);
    else if (item === '--help' || item === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${item}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run capture:static -- --start-url "<ad.qq.com url>" --channel chrome
`);
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 16);
}

function normalizeText(value, max = 180) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeUrl(value, baseUrl) {
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return '';
  }
}

function canonicalizeUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    url.hash = '';
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function isAdqqRoute(value) {
  try {
    const url = new URL(value);
    return url.host === 'ad.qq.com' && url.pathname.includes('/atlas/');
  } catch {
    return false;
  }
}

function routeLabelFromUrl(url) {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts.slice(-2).join('/');
  } catch {
    return url;
  }
}

function extractStaticPathsFromJson(value, source, baseUrl, sourceRef) {
  const results = [];
  const seenObjects = new WeakSet();

  function visit(node, labelTrail = [], metaTrail = []) {
    if (!node || typeof node !== 'object') return;
    if (seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (const child of node) visit(child, labelTrail, metaTrail);
      return;
    }

    const label = pickValue(node, ['label', 'title', 'name', 'text', 'menuName', 'moduleName', 'displayName']);
    const route = pickValue(node, ['url', 'href', 'path', 'route', 'link', 'to']);
    const children = pickChildren(node);
    const nextTrail = label ? [...labelTrail, normalizeText(label, 80)] : labelTrail;
    const keys = Object.keys(node).slice(0, 20);

    if (route) {
      const url = normalizeUrl(route, baseUrl);
      if (isAdqqRoute(url)) {
        results.push({
          label: normalizeText(label || routeLabelFromUrl(url), 80),
          path: nextTrail.length ? nextTrail : [routeLabelFromUrl(url)],
          url: canonicalizeUrl(url),
          source,
          confidence: scoreStaticPath({ label, route, children, keys, source }),
          evidence: { sourceRef, keys, metaTrail },
        });
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (SECRET_KEY_RE.test(key)) continue;
      if (children.includes(child) || typeof child !== 'object') continue;
      const usefulKey = MENU_KEY_RE.test(key);
      visit(child, nextTrail, usefulKey ? [...metaTrail, key] : metaTrail);
    }

    for (const child of children) visit(child, nextTrail, metaTrail);
  }

  visit(value);
  return results;
}

function pickValue(node, keys) {
  for (const key of keys) {
    const value = node[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function pickChildren(node) {
  const keys = ['children', 'items', 'subMenus', 'menus', 'routes', 'list'];
  return keys.map((key) => node[key]).filter((value) => Array.isArray(value) || (value && typeof value === 'object'));
}

function scoreStaticPath({ label, route, children, keys, source }) {
  let score = 0.25;
  if (label && /[\u4e00-\u9fa5]/.test(label)) score += 0.22;
  if (route) score += 0.2;
  if (children.length) score += 0.15;
  if (keys.some((key) => /permission|privilege|sort|order|icon/i.test(key))) score += 0.08;
  if (source.includes('network')) score += 0.12;
  if (source.includes('storage')) score += 0.1;
  if (source.includes('bundle')) score -= 0.08;
  return Math.max(0.05, Math.min(0.98, Number(score.toFixed(2))));
}

function extractRoutesFromText(text, source, baseUrl, sourceRef) {
  const results = [];
  const seen = new Set();
  for (const match of text.matchAll(ROUTE_RE)) {
    const rawRoute = match[0];
    const url = normalizeUrl(rawRoute, baseUrl);
    if (!isAdqqRoute(url)) continue;
    const canonical = canonicalizeUrl(url);
    if (seen.has(canonical)) continue;
    seen.add(canonical);

    const start = Math.max(0, match.index - 500);
    const end = Math.min(text.length, match.index + rawRoute.length + 500);
    const windowText = text.slice(start, end);
    const labels = [...windowText.matchAll(CHINESE_RE)].map((item) => normalizeText(item[0], 40)).slice(0, 8);

    results.push({
      label: labels[0] || routeLabelFromUrl(canonical),
      path: labels.length ? labels : [routeLabelFromUrl(canonical)],
      url: canonical,
      source,
      confidence: source.includes('bundle') ? 0.38 : 0.55,
      evidence: { sourceRef, labels, textHash: shortHash(windowText) },
    });
  }
  return results;
}

function dedupe(paths) {
  const best = new Map();
  for (const item of paths) {
    const key = `${item.url}|${item.path.join('>')}`;
    const current = best.get(key);
    if (!current || item.confidence > current.confidence) best.set(key, item);
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence || a.path.join('>').localeCompare(b.path.join('>')));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const authPath = path.resolve(args.auth);
  const outPath = path.resolve(args.out);
  await fs.access(authPath);

  const capturedResponses = [];
  const scripts = [];
  const staticPaths = [];

  const browser = await chromium.launch({ headless: !args.headed, channel: args.channel });
  const context = await browser.newContext({
    storageState: authPath,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 920 },
  });
  const page = await context.newPage();

  page.on('response', async (response) => {
    if (capturedResponses.length >= args.maxResponses) return;
    const request = response.request();
    const resourceType = request.resourceType();
    const url = response.url();
    const contentType = response.headers()['content-type'] || '';
    const interestingUrl = MENU_KEY_RE.test(url);
    const isJson = contentType.includes('json');
    const isScript = resourceType === 'script' || contentType.includes('javascript');
    if (!interestingUrl && !isJson && !isScript) return;

    try {
      const text = await response.text();
      if (isJson || interestingUrl) {
        capturedResponses.push({
          url,
          method: request.method(),
          status: response.status(),
          resourceType,
          contentType,
          bodyHash: shortHash(text),
          bodyPreview: normalizeText(text, 1000),
        });
        try {
          staticPaths.push(...extractStaticPathsFromJson(JSON.parse(text), 'network_json', args.startUrl, url));
        } catch {
          staticPaths.push(...extractRoutesFromText(text, 'network_text', args.startUrl, url));
        }
      }

      if (isScript && scripts.length < args.maxScripts) {
        scripts.push({ url, status: response.status(), contentType, size: text.length, hash: shortHash(text) });
        staticPaths.push(...extractRoutesFromText(text, 'bundle_route', args.startUrl, url));
      }
    } catch {
      // Opaque/cross-origin responses can fail here.
    }
  });

  await page.goto(args.startUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(args.waitMs);

  const storage = await page.evaluate(() => {
    function dump(storage) {
      return Object.keys(storage).map((key) => ({ key, value: storage.getItem(key) || '' }));
    }
    return { localStorage: dump(localStorage), sessionStorage: dump(sessionStorage) };
  });

  const storageSummary = [];
  for (const [source, items] of Object.entries(storage)) {
    for (const item of items) {
      if (SECRET_KEY_RE.test(item.key)) {
        storageSummary.push({ source, key: item.key, redacted: true, valueHash: shortHash(item.value) });
        continue;
      }
      const value = item.value || '';
      storageSummary.push({
        source,
        key: item.key,
        valueHash: shortHash(value),
        valuePreview: MENU_KEY_RE.test(item.key) ? normalizeText(value, 500) : undefined,
      });
      try {
        staticPaths.push(...extractStaticPathsFromJson(JSON.parse(value), `${source}_json`, args.startUrl, item.key));
      } catch {
        if (MENU_KEY_RE.test(item.key) || value.includes('/atlas/')) {
          staticPaths.push(...extractRoutesFromText(value, `${source}_text`, args.startUrl, item.key));
        }
      }
    }
  }

  const result = {
    meta: {
      startUrl: args.startUrl,
      createdAt: new Date().toISOString(),
      responseCount: capturedResponses.length,
      scriptCount: scripts.length,
    },
    staticPaths: dedupe(staticPaths),
    responses: capturedResponses,
    scripts,
    storage: storageSummary,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  await fs.writeFile(path.join(path.dirname(outPath), 'static_paths_latest.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  await browser.close();

  console.log(`完成。static paths=${result.staticPaths.length}`);
  console.log(`输出: ${outPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
