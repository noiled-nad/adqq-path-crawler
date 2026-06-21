import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const args = {
    envFile: '.env',
    title: 'Codex 需要你确认',
    message: '',
    level: 'info',
    url: '',
    atAll: false,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--env-file') args.envFile = argv[++i];
    else if (item === '--title') args.title = argv[++i];
    else if (item === '--message') args.message = argv[++i];
    else if (item === '--level') args.level = argv[++i];
    else if (item === '--url') args.url = argv[++i];
    else if (item === '--at-all') args.atAll = true;
    else if (item === '--dry-run') args.dryRun = true;
    else if (item === '--help' || item === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${item}`);
    }
  }

  if (!args.message) args.message = '请打开当前 Codex 会话或目标网页完成手机侧确认/操作。';
  if (!['info', 'warning', 'danger', 'success'].includes(args.level)) {
    throw new Error(`未知 level: ${args.level}. 可选值: info, warning, danger, success`);
  }
  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run notify:feishu -- --title "需要手机确认" --message "请在手机飞书/腾讯广告里完成确认"

Options:
  --env-file .env
  --title "Codex 需要你确认"
  --message "请打开手机飞书..."
  --level info|warning|danger|success
  --url "https://..."
  --at-all
  --dry-run
`);
}

function unquoteEnvValue(value) {
  const trimmed = String(value || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

async function loadEnvFile(envFile) {
  const envPath = path.resolve(envFile);
  let text = '';
  try {
    text = await fs.readFile(envPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const rawValue = trimmed.slice(eqIndex + 1);
    if (process.env[key]) continue;
    process.env[key] = unquoteEnvValue(rawValue);
  }
}

function signRequest(timestamp, secret) {
  const stringToSign = `${timestamp}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

function buildCard(args) {
  const colorByLevel = {
    info: 'blue',
    warning: 'orange',
    danger: 'red',
    success: 'green',
  };
  const elements = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: args.message,
      },
    },
  ];

  if (args.url) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: {
            tag: 'plain_text',
            content: '打开链接',
          },
          type: 'primary',
          url: args.url,
        },
      ],
    });
  }

  return {
    config: {
      wide_screen_mode: true,
    },
    header: {
      template: colorByLevel[args.level] || 'blue',
      title: {
        tag: 'plain_text',
        content: args.title,
      },
    },
    elements,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await loadEnvFile(args.envFile);

  const webhook = process.env.FEISHU_BOT_WEBHOOK || process.env.LARK_BOT_WEBHOOK;
  const secret = process.env.FEISHU_BOT_SECRET || process.env.LARK_BOT_SECRET || '';
  if (!webhook) {
    throw new Error('未找到 FEISHU_BOT_WEBHOOK。请在 .env 中配置飞书自定义机器人 webhook。');
  }

  const body = {
    msg_type: 'interactive',
    card: buildCard(args),
  };

  if (args.atAll) {
    body.card.elements.unshift({
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: '<at id=all></at>',
      },
    });
  }

  if (secret) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    body.timestamp = timestamp;
    body.sign = signRequest(timestamp, secret);
  }

  if (args.dryRun) {
    console.log(JSON.stringify({ webhookConfigured: true, signed: Boolean(secret), body }, null, 2));
    return;
  }

  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`飞书通知失败: HTTP ${response.status} ${text}`);
  }
  console.log(text);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
