import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const args = {
    input: 'outputs/path_tree_latest.json',
    staticInput: undefined,
    out: 'outputs/path_index_latest.json',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--input') args.input = argv[++i];
    else if (item === '--static-input') args.staticInput = argv[++i];
    else if (item === '--out') args.out = argv[++i];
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
  npm run build:index -- --input outputs/path_tree_latest.json --static-input outputs/static_paths_latest.json --out outputs/path_index_latest.json
`);
}

function cleanLabel(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const firstSentence = value.split(/[。；;，,]/)[0];
  const firstChunk = firstSentence.split(/\s+/)[0];
  return firstChunk.slice(0, 40);
}

function unique(values) {
  return [...new Set(values.map((item) => String(item || '').trim()).filter(Boolean))];
}

function buildDocument(node, alias = null) {
  const actionPath = alias?.actionPath || node.actionPath || [];
  const pathLabels = actionPath.map((action) => cleanLabel(action.text)).filter(Boolean);
  const semanticPath = (node.semanticPath || []).map(cleanLabel).filter(Boolean);
  const rawActionTexts = actionPath.map((action) => action.text).filter(Boolean);
  const clickableTexts = (node.clickables || []).map((item) => cleanLabel(item.text)).filter(Boolean).slice(0, 80);
  const headings = (node.headings || []).map(cleanLabel).filter(Boolean);
  const selectedTabs = (node.selectedTabs || []).map(cleanLabel).filter(Boolean);
  const catalog = node.elementCatalog || {};
  const catalogSections = (catalog.sections || []).map(cleanLabel).filter(Boolean);
  const catalogFields = (catalog.fields || []).map(cleanLabel).filter(Boolean);
  const catalogOptions = (catalog.options || []).map(cleanLabel).filter(Boolean);
  const catalogBranches = (catalog.branches || []).map((item) => cleanLabel(item.text)).filter(Boolean);
  const openableControls = (catalog.openableControls || []).map((item) => cleanLabel(item.text)).filter(Boolean);
  const permissionEntries = (catalog.permissionEntries || []).map((item) => cleanLabel(item.text)).filter(Boolean);
  const blockedActions = [
    ...(catalog.blockedActions || []).map((item) => cleanLabel(item.text)),
    ...permissionEntries,
    ...(node.blockedEdges || []).map((edge) => cleanLabel(edge.action?.text)),
  ].filter(Boolean);
  const title = cleanLabel(node.title);

  const keywords = unique([
    ...semanticPath,
    ...pathLabels,
    ...rawActionTexts,
    ...headings,
    ...selectedTabs,
    ...catalogSections,
    ...catalogFields,
    ...catalogOptions,
    ...catalogBranches,
    ...openableControls,
    ...permissionEntries,
    ...blockedActions,
    ...clickableTexts,
    title,
  ]);

  return {
    id: alias ? `path:${node.id}:alias:${hashText(alias.pathText)}` : `path:${node.id}`,
    nodeId: node.id,
    source: node.source || 'bfs',
    confidence: node.confidence ?? 1,
    verified: node.verified ?? true,
    isAlias: Boolean(alias),
    depth: node.depth,
    path: semanticPath.length > 0 ? semanticPath : pathLabels,
    pathText: (semanticPath.length > 0 ? semanticPath : pathLabels).join(' -> '),
    rawPathText: rawActionTexts.join(' -> '),
    semanticPath,
    nodeType: node.nodeType || null,
    pageContext: node.pageContext || {},
    url: node.url,
    canonicalUrl: node.canonicalUrl,
    functionKey: node.functionKey,
    title: node.title,
    headings: node.headings || [],
    selectedTabs: node.selectedTabs || [],
    fields: catalogFields,
    options: catalogOptions,
    branches: catalogBranches,
    openableControls,
    permissionEntries,
    blockedActions,
    hasOverlay: Boolean(node.hasOverlay),
    inCreateFlow: Boolean(node.inCreateFlow),
    createFlowDepth: node.createFlowDepth || 0,
    keywords,
    evidence: unique([
      ...headings,
      ...selectedTabs,
      ...catalogSections,
      ...catalogFields,
      ...catalogOptions,
      ...catalogBranches,
      ...openableControls,
      ...blockedActions,
      ...clickableTexts,
    ]).slice(0, 160),
    searchText: unique([
      semanticPath.join(' '),
      pathLabels.join(' '),
      rawActionTexts.join(' '),
      node.title,
      ...(node.headings || []),
      ...(node.selectedTabs || []),
      ...(catalog.sections || []),
      ...(catalog.fields || []),
      ...(catalog.options || []),
      ...(catalog.branches || []).map((item) => item.text),
      ...(catalog.openableControls || []).map((item) => item.text),
      ...(catalog.permissionEntries || []).map((item) => item.text),
      ...(catalog.blockedActions || []).map((item) => item.text),
      ...(node.blockedEdges || []).map((edge) => edge.action?.text),
      ...(node.clickables || []).map((item) => item.text),
      node.bodyTextPreview,
    ]).join('\n'),
  };
}

function buildStaticDocument(item, index) {
  const pathLabels = (item.path || []).map(cleanLabel).filter(Boolean);
  const label = cleanLabel(item.label);
  if (label && pathLabels[pathLabels.length - 1] !== label) pathLabels.push(label);
  const keywords = unique([...pathLabels, label, item.url, item.source]);
  return {
    id: `static:${index}:${hashText(`${item.url}|${pathLabels.join('>')}`)}`,
    nodeId: null,
    source: item.source || 'static',
    confidence: item.confidence ?? 0.5,
    verified: false,
    isAlias: false,
    depth: pathLabels.length,
    path: pathLabels,
    pathText: pathLabels.join(' -> '),
    rawPathText: pathLabels.join(' -> '),
    url: item.url,
    canonicalUrl: item.url,
    functionKey: `static:${hashText(`${item.url}|${pathLabels.join('>')}`)}`,
    title: label,
    headings: [],
    selectedTabs: [],
    hasOverlay: false,
    inCreateFlow: false,
    createFlowDepth: 0,
    keywords,
    evidence: unique([...pathLabels, ...(item.evidence?.labels || [])]).slice(0, 120),
    searchText: unique([...pathLabels, label, item.url, item.source]).join('\n'),
    staticEvidence: item.evidence || {},
  };
}

function hashText(value) {
  let hash = 0;
  for (const char of String(value || '')) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash.toString(36);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(args.input);
  const outPath = path.resolve(args.out);
  const tree = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  const documents = [];
  for (const node of tree.nodes.filter((item) => item.depth > 0)) {
    documents.push(buildDocument(node));
    for (const alias of node.aliasPaths || []) documents.push(buildDocument(node, alias));
  }
  const filteredDocuments = documents.filter((doc) => doc.path.length > 0);
  if (args.staticInput) {
    const staticPath = path.resolve(args.staticInput);
    const staticData = JSON.parse(await fs.readFile(staticPath, 'utf8'));
    const staticDocs = (staticData.staticPaths || []).map(buildStaticDocument).filter((doc) => doc.path.length > 0);
    filteredDocuments.push(...staticDocs);
  }
  const dedupedDocuments = dedupeDocuments(filteredDocuments);

  const index = {
    meta: {
      source: inputPath,
      staticSource: args.staticInput ? path.resolve(args.staticInput) : null,
      createdAt: new Date().toISOString(),
      documentCount: dedupedDocuments.length,
    },
    documents: dedupedDocuments,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  console.log(`完成。路径文档数=${dedupedDocuments.length}`);
  console.log(`输出: ${outPath}`);
}

function dedupeDocuments(documents) {
  const best = new Map();
  for (const doc of documents) {
    const key = `${doc.canonicalUrl || doc.url}|${doc.pathText}`;
    const current = best.get(key);
    if (!current || scoreDoc(doc) > scoreDoc(current)) best.set(key, doc);
  }
  return [...best.values()].sort((a, b) => scoreDoc(b) - scoreDoc(a) || a.pathText.localeCompare(b.pathText, 'zh-CN'));
}

function scoreDoc(doc) {
  return (doc.verified ? 100 : 0) + Number(doc.confidence || 0) * 50 + Math.min(Number(doc.depth || 0), 10);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
