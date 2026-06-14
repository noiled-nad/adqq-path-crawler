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
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--url') args.url = argv[++i];
    else if (item === '--auth') args.auth = argv[++i];
    else if (item === '--channel') args.channel = argv[++i];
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
  npm run login -- --url "<ad.qq.com url>" [--auth adqq_auth_state.json] [--channel chrome]

扫码登录完成后，回到终端按 Enter 保存 Playwright storageState。
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const authPath = path.resolve(args.auth);

  const browser = await chromium.launch({
    headless: false,
    channel: args.channel,
    slowMo: 60,
  });

  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 920 },
  });

  const page = await context.newPage();
  await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 90_000 });

  console.log('\n已打开浏览器。请在页面里完成扫码/账号登录。');
  console.log('确认进入腾讯广告投放端目标页面后，回到这个终端按 Enter 保存登录态。');

  const rl = readline.createInterface({ input, output });
  await rl.question('\n登录完成后按 Enter 继续...');
  rl.close();

  await fs.mkdir(path.dirname(authPath), { recursive: true });
  await context.storageState({ path: authPath });

  const cookies = await context.cookies();
  console.log(`\n已保存登录态: ${authPath}`);
  console.log(`Cookie 数量: ${cookies.length}`);
  console.log('接下来可以运行 npm run crawl。');

  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
