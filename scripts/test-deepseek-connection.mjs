import fs from 'node:fs/promises';
import path from 'node:path';
import { loadEnvFile } from './lib/llm-agent.mjs';

function parseArgs(argv) {
  const args = {
    envFile: '.env',
    baseUrl: undefined,
    model: undefined,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    timeoutMs: 30_000,
    thinking: 'disabled',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--agent-env-file') args.envFile = argv[++i];
    else if (item === '--llm-base-url') args.baseUrl = argv[++i];
    else if (item === '--llm-model') args.model = argv[++i];
    else if (item === '--llm-api-key-env') args.apiKeyEnv = argv[++i];
    else if (item === '--llm-timeout-ms') args.timeoutMs = Number(argv[++i]);
    else if (item === '--llm-thinking') args.thinking = argv[++i];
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
  npm run test:deepseek
  npm run test:deepseek -- --llm-thinking omit
`);
}

function maskKey(value) {
  const text = String(value || '');
  if (!text) return 'missing';
  return `set length=${text.length}`;
}

function formatError(error) {
  const parts = [error?.message || String(error)];
  if (error?.cause?.code) parts.push(`cause.code=${error.cause.code}`);
  if (error?.cause?.message) parts.push(`cause.message=${error.cause.message}`);
  return parts.join(' | ');
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await loadEnvFile(args.envFile);
  const baseUrl = (args.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const model = args.model || process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';
  const apiKey = process.env[args.apiKeyEnv];
  const envPath = path.resolve(args.envFile);

  console.log(`envFile=${envPath}`);
  console.log(`baseUrl=${baseUrl}`);
  console.log(`model=${model}`);
  console.log(`${args.apiKeyEnv}=${maskKey(apiKey)}`);

  await fs.access(envPath).catch(() => {
    throw new Error(`找不到 env 文件: ${envPath}`);
  });
  if (!apiKey) throw new Error(`未找到 ${args.apiKeyEnv}`);

  console.log('\n[1/2] GET base URL, no auth');
  try {
    const response = await fetchWithTimeout(baseUrl, { method: 'GET' }, args.timeoutMs);
    console.log(`GET ${baseUrl} -> HTTP ${response.status}`);
  } catch (error) {
    console.error(`GET failed: ${formatError(error)}`);
    throw error;
  }

  console.log('\n[2/2] POST /chat/completions');
  const body = {
    model,
    messages: [
      { role: 'system', content: 'You only output JSON.' },
      { role: 'user', content: 'Return {"ok":true,"label":"deepseek-smoke"} as JSON.' },
    ],
    temperature: 0,
    max_tokens: 80,
    response_format: { type: 'json_object' },
  };
  if (args.thinking !== 'omit') body.thinking = { type: args.thinking };

  const response = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    args.timeoutMs
  );
  const text = await response.text();
  console.log(`POST ${baseUrl}/chat/completions -> HTTP ${response.status}`);
  if (!response.ok) {
    console.log(text.slice(0, 1000));
    if (/thinking/i.test(text)) {
      console.log('\n提示：服务端可能不接受 thinking 字段，请重试：npm run test:deepseek -- --llm-thinking omit');
    }
    process.exitCode = 1;
    return;
  }

  const payload = JSON.parse(text);
  const content = payload.choices?.[0]?.message?.content || '';
  console.log(`content=${content}`);
}

main().catch((error) => {
  console.error(`\nFAILED: ${formatError(error)}`);
  process.exitCode = 1;
});
