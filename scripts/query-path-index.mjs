import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const args = {
    index: 'outputs/path_index_latest.json',
    query: '',
    topK: 10,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--index') args.index = argv[++i];
    else if (item === '--query') args.query = argv[++i];
    else if (item === '--top-k') args.topK = Number(argv[++i]);
    else if (item === '--help' || item === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${item}`);
    }
  }
  if (!args.query) throw new Error('请提供 --query');
  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run query:index -- --query "如何进入表单组件管理入口" --top-k 10
`);
}

function tokenize(text) {
  const normalized = String(text || '').toLowerCase().replace(/\s+/g, '');
  const latin = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((item) => item.length >= 2);
  const chars = [...normalized].filter((char) => /[\u4e00-\u9fa5a-z0-9]/.test(char));
  const grams = [];
  for (let i = 0; i < chars.length; i += 1) grams.push(chars[i]);
  for (let i = 0; i < chars.length - 1; i += 1) grams.push(`${chars[i]}${chars[i + 1]}`);
  for (let i = 0; i < chars.length - 2; i += 1) grams.push(`${chars[i]}${chars[i + 1]}${chars[i + 2]}`);
  return [...new Set([...latin, ...grams])];
}

function scoreDocument(query, doc) {
  const queryTokens = tokenize(query);
  const text = String(doc.searchText || '').toLowerCase();
  const pathText = String(doc.pathText || '').toLowerCase();
  let score = 0;

  for (const token of queryTokens) {
    if (!token) continue;
    if (pathText.includes(token)) score += 8;
    if (text.includes(token)) score += 2;
  }

  for (const keyword of doc.keywords || []) {
    if (keyword && query.includes(keyword)) score += 25;
  }

  if (doc.inCreateFlow) score -= 3;
  score += Math.min(doc.depth, 5);
  return score;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const index = JSON.parse(await fs.readFile(path.resolve(args.index), 'utf8'));
  const ranked = index.documents
    .map((doc) => ({ doc, score: scoreDocument(args.query, doc) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, args.topK);

  for (const [i, item] of ranked.entries()) {
    console.log(`${i + 1}. score=${item.score} ${item.doc.pathText}`);
    console.log(`   url=${item.doc.url}`);
    if (item.doc.evidence?.length) {
      console.log(`   evidence=${item.doc.evidence.slice(0, 8).join(' / ')}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
