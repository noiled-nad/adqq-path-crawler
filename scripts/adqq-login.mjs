import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const DEFAULT_URL =
  'https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup';

function parseArgs(argv) {
  const args = {
    url: DEFAULT_URL,
    auth: 'adqq_auth_state.json',
    channel: undefined,
    userDataDir: undefined,
    autoSave: false,
    readyTimeoutMs: 600_000,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--url') args.url = argv[++i];
    else if (item === '--auth') args.auth = argv[++i];
    else if (item === '--channel') args.channel = argv[++i];
    else if (item === '--user-data-dir') args.userDataDir = argv[++i];
    else if (item === '--auto-save') args.autoSave = true;
    else if (item === '--ready-timeout-ms') args.readyTimeoutMs = Number(argv[++i]);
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
  npm run login -- --url "<ad.qq.com url>" [--auth adqq_auth_state.json] [--channel chrome] [--user-data-dir outputs/adqq_chrome_profile] [--auto-save]

扫码登录完成后，回到终端按 Enter 保存 Playwright storageState。
传入 --user-data-dir 时会使用持久 Chrome profile，能额外保留 IndexedDB、sessionStorage、Service Worker 缓存等浏览器侧状态。
传入 --auto-save 时，脚本会等待目标页面渲染完成后自动保存登录态。
`);
}

async function waitForAdqqReady(page, timeoutMs) {
  await page.waitForFunction(
    () => {
      const url = new URL(location.href);
      if (url.hostname !== 'ad.qq.com') return false;
      if (/\/login\/|\/ap\/sso\/check_ticket/.test(url.pathname)) return false;
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      const clickableCount = document.querySelectorAll(
        'a[href],button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[onclick],[tabindex]'
      ).length;
      return text.length > 200 && clickableCount > 3 && /腾讯营销|投放管理|智能投放|资产|工具|概览/.test(text);
    },
    null,
    { timeout: timeoutMs }
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const authPath = path.resolve(args.auth);

  let browser = null;
  let context = null;
  if (args.userDataDir) {
    const userDataDir = path.resolve(args.userDataDir);
    await fs.mkdir(userDataDir, { recursive: true });
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      channel: args.channel,
      slowMo: 60,
      locale: 'zh-CN',
      viewport: { width: 1440, height: 920 },
      ignoreHTTPSErrors: true,
    });
  } else {
    browser = await chromium.launch({
      headless: false,
      channel: args.channel,
      slowMo: 60,
    });

    context = await browser.newContext({
      locale: 'zh-CN',
      viewport: { width: 1440, height: 920 },
    });
  }

  const page = await context.newPage();
  await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 90_000 });

  console.log('\n已打开浏览器。请在页面里完成扫码/账号登录。');
  if (args.autoSave) {
    console.log('脚本会在目标页面渲染完成后自动保存登录态。');
    await waitForAdqqReady(page, args.readyTimeoutMs);
  } else {
    console.log('确认进入腾讯广告投放端目标页面后，回到这个终端按 Enter 保存登录态。');
    const rl = readline.createInterface({ input, output });
    await rl.question('\n登录完成后按 Enter 继续...');
    rl.close();
  }

  await fs.mkdir(path.dirname(authPath), { recursive: true });
  await context.storageState({ path: authPath });

  const cookies = await context.cookies();
  console.log(`\n已保存登录态: ${authPath}`);
  console.log(`Cookie 数量: ${cookies.length}`);
  if (args.userDataDir) console.log(`持久 profile: ${path.resolve(args.userDataDir)}`);
  console.log('接下来可以运行 npm run crawl。');

  await context.close();
  if (browser) await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
