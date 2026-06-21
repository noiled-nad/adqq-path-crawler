import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_INPUT = 'outputs/path_tree_latest.json';
const DEFAULT_OUT = 'outputs/function_graph_latest.json';

function parseArgs(argv) {
  const args = {
    input: DEFAULT_INPUT,
    out: DEFAULT_OUT,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--input') args.input = argv[++i];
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
  npm run build:graph -- --input outputs/path_tree_latest.json --out outputs/function_graph_latest.json
`);
}

function normalizeText(value, maxLength = 120) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanLabel(value, maxLength = 48) {
  const text = normalizeText(value, 240);
  if (!text) return '';
  return text.split(/[。；;，,]/)[0].slice(0, maxLength);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function unique(values, maxItems = 120) {
  const seen = new Set();
  const result = [];
  for (const value of values || []) {
    const text = normalizeText(value);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function inferSemanticPath(node) {
  const existing = asArray(node.semanticPath).map(cleanLabel).filter(Boolean);
  if (existing.length > 0) return existing;
  return asArray(node.actionPath).map((action) => cleanLabel(action.text)).filter(Boolean);
}

function inferLabel(node) {
  const semanticPath = inferSemanticPath(node);
  const pathDocLabel = cleanLabel(String(node.pathDoc?.pathText || '').split(/\s*>\s*/).filter(Boolean).at(-1));
  return (
    pathDocLabel ||
    semanticPath.at(-1) ||
    cleanLabel(node.pageContext?.page) ||
    cleanLabel(asArray(node.headings)[0]) ||
    cleanLabel(node.title) ||
    node.id
  );
}

function compactEffect(effect = {}) {
  const added = effect.added || {};
  const target = effect.targetSummary || {};
  return {
    added: {
      sections: unique(added.sections || [], 40),
      selectedTabs: unique(added.selectedTabs || [], 40),
      fields: unique(added.fields || [], 80),
      options: unique(added.options || [], 80),
      visibleElements: unique(added.visibleElements || [], 120),
      tableHeaders: unique(added.tableHeaders || [], 80),
      descriptions: unique(added.descriptions || [], 60),
      emptyStates: unique(added.emptyStates || [], 40),
      metrics: unique(added.metrics || [], 60),
      branches: unique(added.branches || [], 80),
      openableControls: unique(added.openableControls || [], 80),
      blockedActions: unique(added.blockedActions || [], 60),
      permissionEntries: unique(added.permissionEntries || [], 40),
      clickables: unique(added.clickables || [], 100),
    },
    targetSummary: effect.targetSummary
      ? {
          url: target.url || '',
          signature: target.signature || '',
          hasOverlay: Boolean(target.hasOverlay),
          overlayTitles: unique(target.overlayTitles || [], 10),
          headings: unique(target.headings || [], 20),
          selectedTabs: unique(target.selectedTabs || [], 40),
          fields: unique(target.fields || [], 80),
          options: unique(target.options || [], 80),
          visibleElements: unique(target.visibleElements || [], 160),
          tableHeaders: unique(target.tableHeaders || [], 120),
          descriptions: unique(target.descriptions || [], 80),
          emptyStates: unique(target.emptyStates || [], 60),
          metrics: unique(target.metrics || [], 80),
          clickables: unique(target.clickables || [], 120),
          blockedActions: unique(target.blockedActions || [], 60),
          permissionEntries: unique(target.permissionEntries || [], 40),
        }
      : null,
    validationMessages: unique(effect.validationMessages || [], 20),
    successSignals: unique(effect.successSignals || [], 10),
    blockedRequests: asArray(effect.blockedRequests)
      .map((request) => ({
        method: request.method || '',
        url: normalizeText(request.url || '', 200),
        resourceType: request.resourceType || '',
      }))
      .slice(0, 20),
  };
}

function compactAction(action) {
  return {
    text: cleanLabel(action?.text),
    href: action?.href || '',
    region: action?.region || '',
    groupRole: action?.groupRole || '',
    groupLabel: cleanLabel(action?.groupLabel || ''),
    intent: action?.agentIntent || action?.intent || '',
    risk: action?.agentRisk || action?.risk || '',
    edgeType: inferEdgeType(action),
    nodeRole: action?.agentNodeRole || action?.nodeRole || '',
    reason: normalizeText(action?.agentReason || action?.decisionReason || action?.reason || '', 160),
  };
}

function inferEdgeType(action, fallback = 'unknown') {
  const explicit = action?.agentEdgeType || action?.edgeType;
  if (explicit && explicit !== 'unknown') return explicit;
  const text = normalizeText(action?.text, 160);
  const intent = normalizeText(action?.agentIntent || action?.intent, 80);
  const risk = normalizeText(action?.agentRisk || action?.risk, 80);
  if (/dry_create|create_entry/.test(`${intent} ${risk}`) || /(新建|创建|添加|新增)/.test(text)) return 'enter_wizard';
  if (/tab/.test(intent)) return 'select_tab';
  if (/请选择|选择|引用已有/.test(text)) return 'open_picker';
  if (/更多设置|展开|收起/.test(text)) return 'expand_section';
  if (/下一步|继续|上一步|返回/.test(text)) return 'advance_step';
  if (/filter/.test(intent)) return 'filter';
  if (/href_route|navigation|link/.test(intent) || action?.href) return 'navigate';
  return fallback;
}

function compactCatalog(catalog = {}) {
  return {
    sections: unique(catalog.sections, 80),
    selectedTabs: unique(catalog.selectedTabs, 80),
    fields: unique(catalog.fields, 160),
    options: unique(catalog.options, 160),
    visibleElements: asArray(catalog.visibleElements)
      .map((item) => ({
        kind: item.kind || 'text',
        text: cleanLabel(item.text, 80),
        region: item.region || 'unknown',
        groupRole: item.groupRole || 'unknown',
        groupLabel: cleanLabel(item.groupLabel || ''),
        inViewport: Boolean(item.inViewport),
      }))
      .filter((item) => item.text)
      .slice(0, 240),
    visibleTexts: unique(catalog.visibleTexts, 240),
    tableHeaders: unique(catalog.tableHeaders, 120),
    descriptions: unique(catalog.descriptions, 120),
    emptyStates: unique(catalog.emptyStates, 80),
    metrics: unique(catalog.metrics, 120),
    branches: asArray(catalog.branches).map(compactAction).filter((item) => item.text).slice(0, 80),
    openableControls: asArray(catalog.openableControls).map(compactAction).filter((item) => item.text).slice(0, 80),
    permissionEntries: asArray(catalog.permissionEntries).map(compactAction).filter((item) => item.text).slice(0, 40),
    blockedActions: asArray(catalog.blockedActions).map(compactAction).filter((item) => item.text).slice(0, 120),
    regions: asArray(catalog.regions)
      .map((item) => ({
        region: item.region || 'unknown',
        groupRole: item.groupRole || 'unknown',
        groupLabel: cleanLabel(item.groupLabel || ''),
        count: Number(item.count) || 0,
        examples: unique(item.examples || [], 8),
      }))
      .slice(0, 80),
    rankedCandidateTexts: unique(catalog.rankedCandidateTexts, 120),
  };
}

function nodeToFunctionNode(node, incomingEdges) {
  const semanticPath = inferSemanticPath(node);
  const blockedActions = asArray(node.blockedEdges).length
    ? asArray(node.blockedEdges).map((edge) => ({
        text: cleanLabel(edge.action?.text),
        edgeType: edge.edgeType,
        status: edge.status,
        reason: normalizeText(edge.action?.reason || '', 160),
      }))
    : asArray(node.elementCatalog?.blockedActions).map((action) => ({
        text: cleanLabel(action.text),
        edgeType: 'blocked_action',
        status: 'blocked_by_safety_gate',
        reason: normalizeText(action.reason || '', 160),
      }));
  const permissionEntries = asArray(node.elementCatalog?.permissionEntries).map((action) => ({
    text: cleanLabel(action.text),
    edgeType: 'permission_boundary',
    status: 'blocked_by_safety_gate',
    reason: normalizeText(action.reason || 'permission/authorization flow boundary', 160),
  }));

  return {
    id: node.id,
    label: inferLabel(node),
    nodeType: node.nodeType || (node.inCreateFlow ? 'wizard_state' : 'page_state'),
    semanticPath,
    pathText: semanticPath.join(' > '),
    depth: node.depth,
    url: node.url,
    canonicalUrl: node.canonicalUrl,
    title: node.title,
    inCreateFlow: Boolean(node.inCreateFlow),
    createFlowDepth: node.createFlowDepth || 0,
    hasOverlay: Boolean(node.hasOverlay),
    pageContext: node.pageContext || {},
    elementCatalog: compactCatalog(node.elementCatalog || {}),
    blockedActions: [...blockedActions, ...permissionEntries].filter((item) => item.text),
    incoming: incomingEdges.map((edge) => ({
      from: edge.from,
      text: cleanLabel(edge.action?.text),
      edgeType: edge.edgeType || edge.action?.edgeType || 'unknown',
      status: edge.status,
    })),
    aliases: asArray(node.aliasPaths).map((alias) => alias.pathText).filter(Boolean),
  };
}

function edgeToFunctionEdge(edge, rawNodesById = new Map()) {
  const edgeType = edge.edgeType && edge.edgeType !== 'unknown' ? edge.edgeType : inferEdgeType(edge.action);
  const effect = edge.effect || synthesizeEffectFromNodes(edge, rawNodesById);
  return {
    from: edge.from,
    to: edge.to_node,
    duplicateOf: edge.duplicate_of || null,
    text: cleanLabel(edge.action?.text),
    edgeType,
    nodeRole: edge.nodeRole || edge.action?.nodeRole || 'unknown',
    promoteToChild: edge.promoteToChild ?? edge.action?.promoteToChild ?? true,
    status: edge.status,
    action: compactAction(edge.action),
    effect: compactEffect(effect || {}),
    error: edge.error || null,
  };
}

function synthesizeEffectFromNodes(edge, rawNodesById) {
  const from = rawNodesById.get(edge.from);
  const target = rawNodesById.get(edge.to_node || edge.duplicate_of);
  if (!target) {
    return {
      added: {},
      targetSummary: null,
      validationMessages: edge.validationMessages || edge.runtimeGuard?.validationMessages || [],
      successSignals: edge.runtimeGuard?.successSignals || [],
      blockedRequests: edge.runtimeGuard?.blockedRequests || [],
    };
  }
  const before = comparableNodeTexts(from);
  const after = comparableNodeTexts(target);
  const added = {};
  for (const key of Object.keys(after)) added[key] = diffTexts(before[key] || [], after[key] || [], 100);
  return {
    added,
    targetSummary: {
      url: target.url,
      signature: target.signature,
      hasOverlay: Boolean(target.hasOverlay),
      overlayTitles: target.overlayTitles || [],
      headings: target.headings || [],
      selectedTabs: target.selectedTabs || [],
      fields: after.fields || [],
      options: after.options || [],
      visibleElements: after.visibleElements || [],
      tableHeaders: after.tableHeaders || [],
      descriptions: after.descriptions || [],
      emptyStates: after.emptyStates || [],
      metrics: after.metrics || [],
      clickables: after.clickables || [],
      blockedActions: after.blockedActions || [],
      permissionEntries: after.permissionEntries || [],
    },
    validationMessages: edge.validationMessages || edge.runtimeGuard?.validationMessages || [],
    successSignals: edge.runtimeGuard?.successSignals || [],
    blockedRequests: edge.runtimeGuard?.blockedRequests || [],
  };
}

function comparableNodeTexts(node = {}) {
  return {
    sections: unique([...(node.elementCatalog?.sections || []), ...(node.headings || [])], 160),
    selectedTabs: unique([...(node.elementCatalog?.selectedTabs || []), ...(node.selectedTabs || [])], 160),
    fields: unique(node.elementCatalog?.fields || [], 200),
    options: unique(node.elementCatalog?.options || node.optionTexts || [], 200),
    visibleElements: unique(asArray(node.elementCatalog?.visibleElements).map((item) => item.text), 240),
    tableHeaders: unique(node.elementCatalog?.tableHeaders || [], 160),
    descriptions: unique(node.elementCatalog?.descriptions || [], 160),
    emptyStates: unique(node.elementCatalog?.emptyStates || [], 120),
    metrics: unique(node.elementCatalog?.metrics || [], 160),
    branches: unique(asArray(node.elementCatalog?.branches).map((item) => item.text), 200),
    openableControls: unique(asArray(node.elementCatalog?.openableControls).map((item) => item.text), 200),
    blockedActions: unique(
      [
        ...asArray(node.elementCatalog?.blockedActions).map((item) => item.text),
        ...asArray(node.blockedEdges).map((item) => item.action?.text),
      ],
      200
    ),
    permissionEntries: unique(asArray(node.elementCatalog?.permissionEntries).map((item) => item.text), 100),
    clickables: unique(asArray(node.clickables).map((item) => item.text), 240),
  };
}

function diffTexts(beforeValues, afterValues, maxItems = 80) {
  const before = new Set((beforeValues || []).map((item) => normalizeText(item, 120)).filter(Boolean));
  const result = [];
  const seen = new Set();
  for (const value of afterValues || []) {
    const text = normalizeText(value, 120);
    if (!text || before.has(text) || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function buildHierarchy(nodeId, functionNodesById, childrenByNode, seen = new Set()) {
  if (seen.has(nodeId)) {
    return { id: nodeId, label: functionNodesById.get(nodeId)?.label || nodeId, circular: true, children: [] };
  }
  seen.add(nodeId);
  const node = functionNodesById.get(nodeId);
  return {
    id: nodeId,
    label: node?.label || nodeId,
    nodeType: node?.nodeType || 'unknown',
    pathText: node?.pathText || '',
    elementSummary: {
      sections: node?.elementCatalog?.sections?.slice(0, 8) || [],
      fields: node?.elementCatalog?.fields?.slice(0, 16) || [],
      options: node?.elementCatalog?.options?.slice(0, 16) || [],
      visibleTexts: node?.elementCatalog?.visibleTexts?.slice(0, 16) || [],
      tableHeaders: node?.elementCatalog?.tableHeaders?.slice(0, 12) || [],
      descriptions: node?.elementCatalog?.descriptions?.slice(0, 8) || [],
      emptyStates: node?.elementCatalog?.emptyStates?.slice(0, 8) || [],
      permissionEntries: node?.elementCatalog?.permissionEntries?.map((item) => item.text).slice(0, 8) || [],
      blockedActions: node?.blockedActions?.map((item) => item.text).slice(0, 12) || [],
    },
    children: asArray(childrenByNode.get(nodeId)).map((edge) => ({
      edgeText: edge.text,
      edgeType: edge.edgeType,
      effect: edge.effect
        ? {
            addedFields: edge.effect.added?.fields?.slice(0, 12) || [],
            addedOptions: edge.effect.added?.options?.slice(0, 12) || [],
            addedVisible: edge.effect.added?.visibleElements?.slice(0, 12) || [],
            addedTableHeaders: edge.effect.added?.tableHeaders?.slice(0, 12) || [],
            addedDescriptions: edge.effect.added?.descriptions?.slice(0, 8) || [],
            addedClickables: edge.effect.added?.clickables?.slice(0, 12) || [],
          }
        : null,
      to: buildHierarchy(edge.to, functionNodesById, childrenByNode, new Set(seen)),
    })),
  };
}

function countBy(items, getKey) {
  const map = new Map();
  for (const item of items) {
    const key = getKey(item) || 'unknown';
    map.set(key, (map.get(key) || 0) + 1);
  }
  return Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(args.input);
  const outPath = path.resolve(args.out);
  const tree = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  const nodes = asArray(tree.nodes);
  const edges = asArray(tree.edges);

  const incomingByNode = new Map(nodes.map((node) => [node.id, []]));
  const childrenByNode = new Map(nodes.map((node) => [node.id, []]));
  const rawNodesById = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of edges) {
    if (edge.to_node && incomingByNode.has(edge.to_node)) incomingByNode.get(edge.to_node).push(edge);
    if (edge.status === 'new_state' && edge.to_node && childrenByNode.has(edge.from)) {
      childrenByNode.get(edge.from).push(edgeToFunctionEdge(edge, rawNodesById));
    }
  }

  const functionNodes = nodes.map((node) => nodeToFunctionNode(node, incomingByNode.get(node.id) || []));
  const functionNodesById = new Map(functionNodes.map((node) => [node.id, node]));
  const functionEdges = edges.map((edge) => edgeToFunctionEdge(edge, rawNodesById));
  const rootId = nodes[0]?.id || 'n0';

  const graph = {
    meta: {
      source: inputPath,
      createdAt: new Date().toISOString(),
      nodeCount: functionNodes.length,
      edgeCount: functionEdges.length,
    },
    coverage: {
      nodeTypes: countBy(functionNodes, (node) => node.nodeType),
      edgeTypes: countBy(functionEdges, (edge) => edge.edgeType),
      edgeStatuses: countBy(functionEdges, (edge) => edge.status),
      createFlowNodes: functionNodes.filter((node) => node.inCreateFlow).length,
      nodesWithBlockedActions: functionNodes.filter((node) => node.blockedActions.length > 0).length,
    },
    nodes: functionNodes,
    edges: functionEdges,
    hierarchy: buildHierarchy(rootId, functionNodesById, childrenByNode),
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');
  console.log(`完成。功能节点=${functionNodes.length} 功能边=${functionEdges.length}`);
  console.log(`输出: ${outPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
