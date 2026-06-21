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
  return firstSentence.slice(0, 40);
}

function cleanElementText(text, maxLength = 160) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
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
  const visibleElements = (catalog.visibleElements || []).map((item) => cleanLabel(item.text)).filter(Boolean);
  const visibleTexts = (catalog.visibleTexts || []).map(cleanLabel).filter(Boolean);
  const tableHeaders = (catalog.tableHeaders || []).map(cleanLabel).filter(Boolean);
  const descriptions = (catalog.descriptions || []).map(cleanLabel).filter(Boolean);
  const emptyStates = (catalog.emptyStates || []).map(cleanLabel).filter(Boolean);
  const metrics = (catalog.metrics || []).map(cleanLabel).filter(Boolean);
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
    ...visibleElements,
    ...visibleTexts,
    ...tableHeaders,
    ...descriptions,
    ...emptyStates,
    ...metrics,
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
    visibleElements,
    visibleTexts,
    tableHeaders,
    descriptions,
    emptyStates,
    metrics,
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
      ...visibleElements,
      ...visibleTexts,
      ...tableHeaders,
      ...descriptions,
      ...emptyStates,
      ...metrics,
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
      ...(catalog.visibleElements || []).map((item) => item.text),
      ...(catalog.visibleTexts || []),
      ...(catalog.tableHeaders || []),
      ...(catalog.descriptions || []),
      ...(catalog.emptyStates || []),
      ...(catalog.metrics || []),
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

function buildEdgeDocument(edge, nodesById) {
  const fromNode = nodesById.get(edge.from);
  const targetNode = nodesById.get(edge.to_node || edge.duplicate_of);
  if (!fromNode || !edge.action?.text) return null;

  const parentPath = (fromNode.semanticPath || fromNode.actionPath?.map((action) => action.text) || [])
    .map(cleanLabel)
    .filter(Boolean);
  const actionText = cleanLabel(edge.action.text);
  const rawActionText = edge.action.text;
  const effect = edge.effect || synthesizeEdgeEffect(edge, fromNode, targetNode);
  const added = flattenEffectAdded(effect.added || {});
  const target = effect.targetSummary || {};
  const targetTexts = unique([
    ...(target.fields || []),
    ...(target.options || []),
    ...(target.visibleElements || []),
    ...(target.tableHeaders || []),
    ...(target.descriptions || []),
    ...(target.emptyStates || []),
    ...(target.metrics || []),
    ...(target.clickables || []),
    ...(target.blockedActions || []),
    ...(target.permissionEntries || []),
  ]).map(cleanLabel);
  const validationMessages = (effect.validationMessages || []).map(cleanLabel).filter(Boolean);
  const path = unique([...parentPath, actionText]).filter(Boolean);
  if (path.length === 0) return null;

  const keywords = unique([
    ...path,
    rawActionText,
    edge.edgeType,
    edge.status,
    ...added,
    ...targetTexts,
    ...validationMessages,
  ]);

  return {
    id: `edge:${edge.from}:${edge.to_node || edge.duplicate_of || 'none'}:${hashText(
      `${edge.action.text}|${edge.status}|${edge.edgeType}`
    )}`,
    nodeId: edge.to_node || edge.duplicate_of || null,
    fromNodeId: edge.from,
    source: 'edge_effect',
    confidence: edge.status === 'new_state' ? 0.95 : 0.75,
    verified: true,
    isAlias: false,
    depth: Number(fromNode.depth || 0) + 1,
    path,
    pathText: path.join(' -> '),
    rawPathText: [...(fromNode.actionPath || []).map((action) => action.text), rawActionText].join(' -> '),
    semanticPath: path,
    edgeType: edge.edgeType,
    edgeStatus: edge.status,
    action: edge.action,
    pageContext: fromNode.pageContext || {},
    url: target.url || targetNode?.url || fromNode.url,
    canonicalUrl: targetNode?.canonicalUrl || fromNode.canonicalUrl || fromNode.url,
    functionKey: targetNode?.functionKey || fromNode.functionKey,
    title: targetNode?.title || fromNode.title,
    headings: target.headings || targetNode?.headings || [],
    selectedTabs: target.selectedTabs || targetNode?.selectedTabs || [],
    fields: (target.fields || []).map(cleanLabel).filter(Boolean),
    options: (target.options || []).map(cleanLabel).filter(Boolean),
    visibleElements: (target.visibleElements || []).map(cleanLabel).filter(Boolean),
    tableHeaders: (target.tableHeaders || []).map(cleanLabel).filter(Boolean),
    descriptions: (target.descriptions || []).map(cleanLabel).filter(Boolean),
    emptyStates: (target.emptyStates || []).map(cleanLabel).filter(Boolean),
    metrics: (target.metrics || []).map(cleanLabel).filter(Boolean),
    branches: [],
    openableControls: (target.clickables || []).map(cleanLabel).filter(Boolean).slice(0, 120),
    permissionEntries: (target.permissionEntries || []).map(cleanLabel).filter(Boolean),
    blockedActions: unique([...(target.blockedActions || []), ...validationMessages]).map(cleanLabel).filter(Boolean),
    hasOverlay: Boolean(target.hasOverlay || targetNode?.hasOverlay),
    inCreateFlow: Boolean(fromNode.inCreateFlow || targetNode?.inCreateFlow),
    createFlowDepth: targetNode?.createFlowDepth || fromNode.createFlowDepth || 0,
    keywords,
    evidence: unique([...added, ...targetTexts, ...validationMessages]).slice(0, 180),
    effect,
    searchText: unique([
      path.join(' '),
      rawActionText,
      edge.edgeType,
      edge.status,
      ...(added || []),
      ...(target.fields || []),
      ...(target.options || []),
      ...(target.visibleElements || []),
      ...(target.tableHeaders || []),
      ...(target.descriptions || []),
      ...(target.emptyStates || []),
      ...(target.metrics || []),
      ...(target.clickables || []),
      ...(target.blockedActions || []),
      ...(target.permissionEntries || []),
      ...(effect.validationMessages || []),
      targetNode?.bodyTextPreview,
    ]).join('\n'),
  };
}

function buildElementDocuments(edge, nodesById) {
  const edgeDoc = buildEdgeDocument(edge, nodesById);
  if (!edgeDoc) return [];

  const effect = edgeDoc.effect || {};
  const entries = effectElementEntries(effect);
  if (entries.length === 0) return [];

  return entries.map((entry) => {
    const label = cleanLabel(entry.text);
    const rawText = entry.text;
    const targetPathText = `${edgeDoc.pathText} => ${cleanElementText(rawText, 80) || label}`;
    const keywords = unique([
      ...(edgeDoc.keywords || []),
      label,
      rawText,
      entry.kind,
      entry.source,
      edgeDoc.action?.text,
    ]);

    return {
      ...edgeDoc,
      id: `element:${edgeDoc.id}:${entry.kind}:${hashText(`${entry.source}|${rawText}`)}`,
      source: 'element_effect',
      confidence: Math.min(1, Number(edgeDoc.confidence || 0.75) + 0.03),
      pathText: targetPathText,
      targetPathText,
      targetElement: rawText,
      targetElementLabel: label,
      targetElementKind: entry.kind,
      targetElementSource: entry.source,
      revealAction: edgeDoc.action,
      revealPath: edgeDoc.path,
      revealPathText: edgeDoc.pathText,
      keywords,
      evidence: unique([rawText, label, edgeDoc.action?.text, ...(edgeDoc.evidence || [])]).slice(0, 180),
      searchText: unique([
        rawText,
        label,
        entry.kind,
        entry.source,
        edgeDoc.pathText,
        edgeDoc.rawPathText,
        edgeDoc.action?.text,
        edgeDoc.searchText,
      ]).join('\n'),
    };
  });
}

function effectElementEntries(effect = {}) {
  const entries = [];
  for (const [kind, values] of Object.entries(effect.added || {})) {
    for (const value of values || []) {
      const text = String(value || '').trim();
      if (text) entries.push({ kind, source: `added.${kind}`, text });
    }
  }
  for (const value of effect.validationMessages || []) {
    const text = String(value || '').trim();
    if (text) entries.push({ kind: 'validationMessages', source: 'validationMessages', text });
  }
  for (const value of effect.successSignals || []) {
    const text = String(value || '').trim();
    if (text) entries.push({ kind: 'successSignals', source: 'successSignals', text });
  }

  const seen = new Set();
  return entries.filter((entry) => {
    const key = `${entry.kind}|${entry.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function synthesizeEdgeEffect(edge, fromNode, targetNode) {
  if (!targetNode) {
    return {
      added: {},
      targetSummary: null,
      validationMessages: edge.validationMessages || edge.runtimeGuard?.validationMessages || [],
      successSignals: edge.runtimeGuard?.successSignals || [],
      blockedRequests: edge.runtimeGuard?.blockedRequests || [],
    };
  }
  const before = comparableNodeTexts(fromNode);
  const after = comparableNodeTexts(targetNode);
  const added = {};
  for (const key of Object.keys(after)) added[key] = after[key].filter((item) => !before[key]?.includes(item));
  return {
    added,
    targetSummary: {
      url: targetNode.url,
      signature: targetNode.signature,
      hasOverlay: Boolean(targetNode.hasOverlay),
      overlayTitles: targetNode.overlayTitles || [],
      headings: targetNode.headings || [],
      selectedTabs: targetNode.selectedTabs || [],
      fields: after.fields,
      options: after.options,
      visibleElements: after.visibleElements,
      tableHeaders: after.tableHeaders,
      descriptions: after.descriptions,
      emptyStates: after.emptyStates,
      metrics: after.metrics,
      clickables: after.clickables,
      blockedActions: after.blockedActions,
      permissionEntries: after.permissionEntries,
    },
    validationMessages: edge.validationMessages || edge.runtimeGuard?.validationMessages || [],
    successSignals: edge.runtimeGuard?.successSignals || [],
    blockedRequests: edge.runtimeGuard?.blockedRequests || [],
  };
}

function comparableNodeTexts(node = {}) {
  return {
    fields: unique(node.elementCatalog?.fields || [])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    options: unique(node.elementCatalog?.options || node.optionTexts || [])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    visibleElements: unique((node.elementCatalog?.visibleElements || []).map((item) => item.text))
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    tableHeaders: unique(node.elementCatalog?.tableHeaders || [])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    descriptions: unique(node.elementCatalog?.descriptions || [])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    emptyStates: unique(node.elementCatalog?.emptyStates || [])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    metrics: unique(node.elementCatalog?.metrics || [])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    clickables: unique((node.clickables || []).map((item) => item.text))
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    blockedActions: unique([
      ...(node.elementCatalog?.blockedActions || []).map((item) => item.text),
      ...(node.blockedEdges || []).map((edge) => edge.action?.text),
    ])
      .map((item) => cleanElementText(item))
      .filter(Boolean),
    permissionEntries: unique((node.elementCatalog?.permissionEntries || []).map((item) => item.text))
      .map((item) => cleanElementText(item))
      .filter(Boolean),
  };
}

function flattenEffectAdded(added = {}) {
  return unique(Object.values(added).flat()).map(cleanLabel).filter(Boolean);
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
  const nodesById = new Map((tree.nodes || []).map((node) => [node.id, node]));
  for (const node of tree.nodes.filter((item) => item.depth > 0)) {
    documents.push(buildDocument(node));
    for (const alias of node.aliasPaths || []) documents.push(buildDocument(node, alias));
  }
  for (const edge of tree.edges || []) {
    const doc = buildEdgeDocument(edge, nodesById);
    if (doc) documents.push(doc);
    documents.push(...buildElementDocuments(edge, nodesById));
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
    const key = documentDedupeKey(doc);
    const current = best.get(key);
    if (!current || scoreDoc(doc) > scoreDoc(current)) best.set(key, doc);
  }
  return [...best.values()].sort((a, b) => scoreDoc(b) - scoreDoc(a) || a.pathText.localeCompare(b.pathText, 'zh-CN'));
}

function documentDedupeKey(doc) {
  if (doc.source === 'element_effect') {
    return [
      doc.source,
      doc.canonicalUrl || doc.url,
      doc.revealPathText || doc.pathText,
      doc.targetElementKind || '',
      doc.targetElementLabel || doc.targetElement || '',
    ].join('|');
  }
  if (doc.source === 'edge_effect') {
    return [
      doc.source,
      doc.canonicalUrl || doc.url,
      doc.pathText,
      doc.edgeType || '',
      doc.edgeStatus || '',
      doc.action?.text || '',
    ].join('|');
  }
  return `${doc.canonicalUrl || doc.url}|${doc.pathText}`;
}

function scoreDoc(doc) {
  return (doc.verified ? 100 : 0) + Number(doc.confidence || 0) * 50 + Math.min(Number(doc.depth || 0), 10);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
