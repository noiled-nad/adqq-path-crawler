import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_INPUT = 'outputs/path_tree_latest.json';
const DEFAULT_TOP_PATHS = 15;
const DEFAULT_TOP_CANDIDATES = 15;

const CREATE_ENTRY_TEXT_RE =
  /(新建|创建|添加|新增).{0,12}(项目|计划|广告|创意|推广|组件|素材|商品|应用|门店|转化|人群|定向|表单|落地页)|^(新建|创建|添加|新增)$/;

const LOW_VALUE_TEXT_RE =
  /客服|帮助|通知|消息|头像|个人中心|退出|登录|下载客户端|浏览器|隐私|协议|资质|公司|有限公司|ID:\s*\d+|余额|资金|发票|优惠券|托管功能|设置次日预算|昨日账户日报|首页|概览|返回|上一步|下一步/;

function parseArgs(argv) {
  const args = {
    input: DEFAULT_INPUT,
    topPaths: DEFAULT_TOP_PATHS,
    topCandidates: DEFAULT_TOP_CANDIDATES,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--input') args.input = argv[++i];
    else if (item === '--top-paths') args.topPaths = Number(argv[++i]);
    else if (item === '--top-candidates') args.topCandidates = Number(argv[++i]);
    else if (item === '--top') {
      const top = Number(argv[++i]);
      args.topPaths = top;
      args.topCandidates = top;
    } else if (item === '--help' || item === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${item}`);
    }
  }

  if (!Number.isInteger(args.topPaths) || args.topPaths <= 0) {
    throw new Error('--top-paths 必须是正整数');
  }
  if (!Number.isInteger(args.topCandidates) || args.topCandidates <= 0) {
    throw new Error('--top-candidates 必须是正整数');
  }

  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run analyze:tree
  npm run analyze:tree -- --input outputs/path_tree_latest.json --top 20

Options:
  --input path_tree_latest.json
  --top-paths 15
  --top-candidates 15
  --top 15
`);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeText(value, maxLength = 80) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanLabel(value, maxLength = 42) {
  const text = normalizeText(value, 240);
  if (!text) return '';
  const firstSentence = text.split(/[。；;，,]/)[0];
  return firstSentence.slice(0, maxLength);
}

function actionLabel(action, maxLength = 42) {
  return cleanLabel(action?.text, maxLength) || cleanLabel(action?.href, maxLength) || cleanLabel(action?.selector, maxLength);
}

function pathText(node) {
  const labels = asArray(node?.actionPath).map((action) => actionLabel(action)).filter(Boolean);
  return labels.length > 0 ? labels.join(' -> ') : '(root)';
}

function firstPathGroup(node) {
  if (!node || Number(node.depth || 0) === 0) return '(root)';
  return actionLabel(asArray(node.actionPath)[0]) || '(unknown)';
}

function canonicalUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    url.hash = '';
    return url.toString();
  } catch {
    return String(value);
  }
}

function percent(count, total) {
  if (!total) return '0.0%';
  return `${((count / total) * 100).toFixed(1)}%`;
}

function inc(map, key, amount = 1) {
  map.set(key, (map.get(key) || 0) + amount);
}

function sortedEntries(map) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh-CN'));
}

function statusOf(edge) {
  return edge?.status || 'unknown';
}

function isDuplicateEdge(edge) {
  return Boolean(edge?.duplicate_of) || /duplicate/i.test(statusOf(edge));
}

function isFailedEdge(edge) {
  return /fail|error/i.test(statusOf(edge));
}

function isPopupEdge(edge) {
  return /popup/i.test(statusOf(edge));
}

function isExternalEdge(edge) {
  return /external/i.test(statusOf(edge));
}

function isNoChangeEdge(edge) {
  return /no_change/i.test(statusOf(edge));
}

function isNewStateEdge(edge) {
  return /new_state/i.test(statusOf(edge));
}

function isCreateAction(action) {
  const text = normalizeText(action?.text, 160);
  return (
    CREATE_ENTRY_TEXT_RE.test(text) ||
    /create/i.test(action?.intent || '') ||
    /create/i.test(action?.risk || '') ||
    /create/i.test(action?.agentIntent || '') ||
    /create/i.test(action?.agentRisk || '')
  );
}

function isCreateNode(node) {
  return Boolean(node?.inCreateFlow) || Number(node?.createFlowDepth || 0) > 0;
}

function nodeStatus(node, outgoingEdges) {
  if (node.status) return node.status;
  if (Number(node.depth || 0) === 0) return 'root';
  if (isCreateNode(node)) return 'create_flow';
  if (node.hasOverlay) return 'overlay';
  if (!outgoingEdges.length) return 'leaf_unexplored';
  return 'reached';
}

function printCountMap(title, map, total, emptyText = '无') {
  console.log(`\n${title}`);
  if (map.size === 0) {
    console.log(`- ${emptyText}`);
    return;
  }
  for (const [key, count] of sortedEntries(map)) {
    console.log(`- ${key}: ${count} (${percent(count, total)})`);
  }
}

function makeNodeIndex(nodes, edges) {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const outgoingByNode = new Map(nodes.map((node) => [node.id, []]));
  const incomingByNode = new Map(nodes.map((node) => [node.id, []]));

  for (const edge of edges) {
    if (outgoingByNode.has(edge.from)) outgoingByNode.get(edge.from).push(edge);
    if (edge.to_node && incomingByNode.has(edge.to_node)) incomingByNode.get(edge.to_node).push(edge);
    if (edge.duplicate_of && incomingByNode.has(edge.duplicate_of)) incomingByNode.get(edge.duplicate_of).push(edge);
  }

  return { nodeById, outgoingByNode, incomingByNode };
}

function collectBasicDistributions(nodes, edges, outgoingByNode) {
  const nodeStatusCounts = new Map();
  const edgeStatusCounts = new Map();
  const depthCounts = new Map();
  const depthEdgeCounts = new Map();
  const depthClickableTotals = new Map();

  for (const node of nodes) {
    const outgoing = outgoingByNode.get(node.id) || [];
    const clickableCount = Number(node.clickableCount ?? asArray(node.clickables).length ?? 0);
    inc(nodeStatusCounts, nodeStatus(node, outgoing));
    inc(depthCounts, Number(node.depth || 0));
    inc(depthClickableTotals, Number(node.depth || 0), clickableCount);
  }

  for (const edge of edges) {
    inc(edgeStatusCounts, statusOf(edge));
  }

  for (const node of nodes) {
    const depth = Number(node.depth || 0);
    const outgoing = outgoingByNode.get(node.id) || [];
    inc(depthEdgeCounts, depth, outgoing.length);
  }

  return { nodeStatusCounts, edgeStatusCounts, depthCounts, depthEdgeCounts, depthClickableTotals };
}

function printDepthDistribution(depthCounts, depthEdgeCounts, depthClickableTotals) {
  console.log('\n深度分布');
  for (const [depth, count] of [...depthCounts.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))) {
    const outgoing = depthEdgeCounts.get(depth) || 0;
    const avgClickables = count ? ((depthClickableTotals.get(depth) || 0) / count).toFixed(1) : '0.0';
    console.log(`- depth=${depth}: nodes=${count}, outgoing_edges=${outgoing}, avg_clickables=${avgClickables}`);
  }
}

function topPaths(nodes, limit) {
  return nodes
    .filter((node) => Number(node.depth || 0) > 0)
    .sort((a, b) => {
      const depthDelta = Number(b.depth || 0) - Number(a.depth || 0);
      if (depthDelta) return depthDelta;
      const clickableDelta = Number(b.clickableCount || 0) - Number(a.clickableCount || 0);
      if (clickableDelta) return clickableDelta;
      return Number(b.signatureRawSize || 0) - Number(a.signatureRawSize || 0);
    })
    .slice(0, limit);
}

function printTopPaths(nodes, limit) {
  console.log(`\nTop Paths`);
  const ranked = topPaths(nodes, limit);
  if (ranked.length === 0) {
    console.log('- 无路径节点');
    return;
  }

  ranked.forEach((node, index) => {
    const flags = [
      node.hasOverlay ? 'overlay' : '',
      isCreateNode(node) ? `create_flow:${node.createFlowDepth || 1}` : '',
    ]
      .filter(Boolean)
      .join(',');
    const flagText = flags ? ` flags=${flags}` : '';
    console.log(
      `${index + 1}. depth=${node.depth} clickables=${node.clickableCount ?? asArray(node.clickables).length}${flagText} ${pathText(node)}`
    );
    if (node.title) console.log(`   title=${normalizeText(node.title, 100)}`);
    if (node.canonicalUrl || node.url) console.log(`   url=${node.canonicalUrl || node.url}`);
  });
}

function collectSpecialStats(nodes, edges) {
  const duplicateEdges = edges.filter(isDuplicateEdge);
  const failedEdges = edges.filter(isFailedEdge);
  const popupEdges = edges.filter(isPopupEdge);
  const externalEdges = edges.filter(isExternalEdge);
  const createNodes = nodes.filter(isCreateNode);
  const createEdges = edges.filter((edge) => isCreateAction(edge.action));

  const duplicateTargets = new Map();
  const failureMessages = new Map();
  const popupActions = new Map();
  const createEdgeStatuses = new Map();

  for (const edge of duplicateEdges) inc(duplicateTargets, edge.duplicate_of || '(unknown)');
  for (const edge of failedEdges) inc(failureMessages, normalizeText(edge.error, 120) || statusOf(edge));
  for (const edge of popupEdges) inc(popupActions, actionLabel(edge.action) || normalizeText(edge.error, 80) || '(unknown)');
  for (const edge of createEdges) inc(createEdgeStatuses, statusOf(edge));

  return {
    duplicateEdges,
    failedEdges,
    popupEdges,
    externalEdges,
    createNodes,
    createEdges,
    duplicateTargets,
    failureMessages,
    popupActions,
    createEdgeStatuses,
  };
}

function printSpecialStats(stats, totalEdges, totalNodes) {
  console.log('\n重复/失败/弹窗/创建流程统计');
  console.log(`- 重复边: ${stats.duplicateEdges.length} (${percent(stats.duplicateEdges.length, totalEdges)})`);
  console.log(`- 失败边: ${stats.failedEdges.length} (${percent(stats.failedEdges.length, totalEdges)})`);
  console.log(`- 弹窗跳过边: ${stats.popupEdges.length} (${percent(stats.popupEdges.length, totalEdges)})`);
  console.log(`- 外部跳过边: ${stats.externalEdges.length} (${percent(stats.externalEdges.length, totalEdges)})`);
  console.log(`- 创建流程节点: ${stats.createNodes.length} (${percent(stats.createNodes.length, totalNodes)})`);
  console.log(`- 创建入口边: ${stats.createEdges.length} (${percent(stats.createEdges.length, totalEdges)})`);

  if (stats.duplicateTargets.size > 0) {
    console.log('  重复目标 Top:');
    for (const [target, count] of sortedEntries(stats.duplicateTargets).slice(0, 8)) {
      console.log(`  - ${target}: ${count}`);
    }
  }

  if (stats.failureMessages.size > 0) {
    console.log('  失败原因 Top:');
    for (const [message, count] of sortedEntries(stats.failureMessages).slice(0, 8)) {
      console.log(`  - ${message}: ${count}`);
    }
  }

  if (stats.popupActions.size > 0) {
    console.log('  弹窗动作 Top:');
    for (const [action, count] of sortedEntries(stats.popupActions).slice(0, 8)) {
      console.log(`  - ${action}: ${count}`);
    }
  }

  if (stats.createEdgeStatuses.size > 0) {
    console.log('  创建入口状态:');
    for (const [status, count] of sortedEntries(stats.createEdgeStatuses)) {
      console.log(`  - ${status}: ${count}`);
    }
  }
}

function candidateKey(action) {
  const text = actionLabel(action, 80);
  const href = canonicalUrl(action?.href);
  const selector = normalizeText(action?.selector, 120);
  return `${text}|${href || selector}`;
}

function ensureCandidate(recordMap, action) {
  const key = candidateKey(action);
  if (!recordMap.has(key)) {
    recordMap.set(key, {
      key,
      text: actionLabel(action, 80) || '(empty)',
      href: canonicalUrl(action?.href),
      selector: normalizeText(action?.selector, 120),
      scoreTotal: 0,
      scoreCount: 0,
      clickableCount: 0,
      attemptedCount: 0,
      statuses: new Map(),
      groups: new Set(),
      nodeIds: new Set(),
      examples: new Set(),
      lowText: false,
      createLike: false,
      duplicateCount: 0,
      noChangeCount: 0,
      popupCount: 0,
      failedCount: 0,
      externalCount: 0,
      newStateCount: 0,
    });
  }
  return recordMap.get(key);
}

function collectLowValueCandidates(nodes, edges, nodeById) {
  const records = new Map();

  for (const node of nodes) {
    const group = firstPathGroup(node);
    for (const clickable of asArray(node.clickables)) {
      const record = ensureCandidate(records, clickable);
      record.clickableCount += 1;
      record.groups.add(group);
      record.nodeIds.add(node.id);
      record.examples.add(pathText(node));
      if (Number.isFinite(Number(clickable.score))) {
        record.scoreTotal += Number(clickable.score);
        record.scoreCount += 1;
      }
      if (LOW_VALUE_TEXT_RE.test(normalizeText(clickable.text, 160))) record.lowText = true;
      if (isCreateAction(clickable)) record.createLike = true;
    }
  }

  for (const edge of edges) {
    const record = ensureCandidate(records, edge.action || {});
    const fromNode = nodeById.get(edge.from);
    record.attemptedCount += 1;
    record.groups.add(firstPathGroup(fromNode));
    if (fromNode) {
      record.nodeIds.add(fromNode.id);
      record.examples.add(pathText(fromNode));
    }
    inc(record.statuses, statusOf(edge));
    if (Number.isFinite(Number(edge.action?.score))) {
      record.scoreTotal += Number(edge.action.score);
      record.scoreCount += 1;
    }
    if (LOW_VALUE_TEXT_RE.test(normalizeText(edge.action?.text, 160))) record.lowText = true;
    if (isCreateAction(edge.action)) record.createLike = true;
    if (isDuplicateEdge(edge)) record.duplicateCount += 1;
    if (isNoChangeEdge(edge)) record.noChangeCount += 1;
    if (isPopupEdge(edge)) record.popupCount += 1;
    if (isFailedEdge(edge)) record.failedCount += 1;
    if (isExternalEdge(edge)) record.externalCount += 1;
    if (isNewStateEdge(edge)) record.newStateCount += 1;
  }

  return [...records.values()]
    .map((record) => {
      const avgScore = record.scoreCount ? record.scoreTotal / record.scoreCount : 0;
      const reasons = [];
      let lowValueScore = 0;

      if (record.duplicateCount > 0) {
        lowValueScore += record.duplicateCount * 4;
        reasons.push(`重复${record.duplicateCount}`);
      }
      if (record.noChangeCount > 0) {
        lowValueScore += record.noChangeCount * 4;
        reasons.push(`无变化${record.noChangeCount}`);
      }
      if (record.popupCount > 0) {
        lowValueScore += record.popupCount * 3;
        reasons.push(`弹窗${record.popupCount}`);
      }
      if (record.failedCount > 0) {
        lowValueScore += record.failedCount * 2;
        reasons.push(`失败${record.failedCount}`);
      }
      if (record.externalCount > 0) {
        lowValueScore += record.externalCount * 2;
        reasons.push(`外部跳转${record.externalCount}`);
      }
      if (record.lowText) {
        lowValueScore += 3;
        reasons.push('低价值文案');
      }
      if (record.groups.size >= 3) {
        lowValueScore += 2;
        reasons.push(`多分组重复${record.groups.size}`);
      }
      if (avgScore > 0 && avgScore < 60) {
        lowValueScore += 1;
        reasons.push(`低分${avgScore.toFixed(1)}`);
      }
      if (record.newStateCount > 0) lowValueScore -= record.newStateCount * 5;
      if (record.createLike) lowValueScore -= 3;

      return { ...record, avgScore, lowValueScore, reasons };
    })
    .filter((record) => record.lowValueScore > 0)
    .sort((a, b) => b.lowValueScore - a.lowValueScore || b.attemptedCount - a.attemptedCount);
}

function printLowValueCandidates(records, limit) {
  console.log('\n疑似低价值候选');
  if (records.length === 0) {
    console.log('- 未发现明显候选');
    return;
  }

  records.slice(0, limit).forEach((record, index) => {
    const statusText = sortedEntries(record.statuses)
      .map(([status, count]) => `${status}:${count}`)
      .join(', ');
    const examples = [...record.examples].slice(0, 2).join(' | ');
    console.log(
      `${index + 1}. score=${record.lowValueScore} action=${record.text} attempts=${record.attemptedCount} seen=${record.clickableCount} groups=${record.groups.size}`
    );
    console.log(`   reasons=${record.reasons.join(', ')}`);
    if (statusText) console.log(`   statuses=${statusText}`);
    if (record.href) console.log(`   href=${record.href}`);
    if (examples) console.log(`   examples=${examples}`);
  });
}

function emptyGroup(name) {
  return {
    name,
    nodes: 0,
    maxDepth: 0,
    overlays: 0,
    createNodes: 0,
    zeroClickableNodes: 0,
    clickables: 0,
    urls: new Set(),
    entryEdges: 0,
    branchEdges: 0,
    statuses: new Map(),
  };
}

function ensureGroup(groups, name) {
  if (!groups.has(name)) groups.set(name, emptyGroup(name));
  return groups.get(name);
}

function edgeGroup(edge, nodeById) {
  const fromNode = nodeById.get(edge.from);
  if (!fromNode || Number(fromNode.depth || 0) !== 0) return firstPathGroup(fromNode);

  const targetNode = nodeById.get(edge.to_node) || nodeById.get(edge.duplicate_of);
  if (targetNode && Number(targetNode.depth || 0) > 0) return firstPathGroup(targetNode);
  return actionLabel(edge.action) || '(root action)';
}

function collectCoverageByTopPath(nodes, edges, nodeById) {
  const groups = new Map();

  for (const node of nodes) {
    if (Number(node.depth || 0) === 0) continue;
    const group = ensureGroup(groups, firstPathGroup(node));
    group.nodes += 1;
    group.maxDepth = Math.max(group.maxDepth, Number(node.depth || 0));
    group.overlays += node.hasOverlay ? 1 : 0;
    group.createNodes += isCreateNode(node) ? 1 : 0;
    const clickableCount = Number(node.clickableCount ?? asArray(node.clickables).length ?? 0);
    group.clickables += clickableCount;
    group.zeroClickableNodes += clickableCount === 0 ? 1 : 0;
    if (node.canonicalUrl || node.url) group.urls.add(node.canonicalUrl || node.url);
  }

  for (const edge of edges) {
    const groupName = edgeGroup(edge, nodeById);
    const group = ensureGroup(groups, groupName);
    const fromNode = nodeById.get(edge.from);
    if (fromNode && Number(fromNode.depth || 0) === 0) group.entryEdges += 1;
    else group.branchEdges += 1;
    inc(group.statuses, statusOf(edge));
  }

  return [...groups.values()].sort((a, b) => b.nodes - a.nodes || b.maxDepth - a.maxDepth || a.name.localeCompare(b.name, 'zh-CN'));
}

function statusCount(statuses, matcher) {
  let total = 0;
  for (const [status, count] of statuses) {
    if (matcher(status)) total += count;
  }
  return total;
}

function printCoverageByTopPath(groups) {
  console.log('\n按一级路径分组的覆盖统计');
  if (groups.length === 0) {
    console.log('- 无一级路径');
    return;
  }

  for (const group of groups) {
    const attempts = group.branchEdges;
    const attemptRate = group.clickables ? percent(attempts, group.clickables) : '0.0%';
    const newStates = group.statuses.get('new_state') || 0;
    const duplicates = statusCount(group.statuses, (status) => /duplicate/i.test(status));
    const noChange = statusCount(group.statuses, (status) => /no_change/i.test(status));
    const failed = statusCount(group.statuses, (status) => /fail|error/i.test(status));
    const popup = statusCount(group.statuses, (status) => /popup/i.test(status));
    const external = statusCount(group.statuses, (status) => /external/i.test(status));
    console.log(
      `- ${group.name}: nodes=${group.nodes}, max_depth=${group.maxDepth}, urls=${group.urls.size}, clickables=${group.clickables}, branch_attempts=${attempts} (${attemptRate}), entry_edges=${group.entryEdges}, new=${newStates}, dup=${duplicates}, no_change=${noChange}, failed=${failed}, popup=${popup}, external=${external}, overlay_nodes=${group.overlays}, create_nodes=${group.createNodes}`
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(args.input);
  const tree = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  const nodes = asArray(tree.nodes);
  const edges = asArray(tree.edges);
  const { nodeById, outgoingByNode } = makeNodeIndex(nodes, edges);
  const { nodeStatusCounts, edgeStatusCounts, depthCounts, depthEdgeCounts, depthClickableTotals } =
    collectBasicDistributions(nodes, edges, outgoingByNode);
  const specialStats = collectSpecialStats(nodes, edges);
  const lowValueCandidates = collectLowValueCandidates(nodes, edges, nodeById);
  const coverageGroups = collectCoverageByTopPath(nodes, edges, nodeById);

  console.log('路径树覆盖分析');
  console.log(`input=${inputPath}`);
  if (tree.meta?.createdAt) console.log(`createdAt=${tree.meta.createdAt}`);
  if (tree.meta?.startUrl) console.log(`startUrl=${tree.meta.startUrl}`);
  if (tree.meta?.options) console.log(`options=${JSON.stringify(tree.meta.options)}`);
  console.log(`nodes=${nodes.length}, edges=${edges.length}`);

  printCountMap('节点状态/特征分布', nodeStatusCounts, nodes.length);
  printCountMap('边状态分布', edgeStatusCounts, edges.length);
  printDepthDistribution(depthCounts, depthEdgeCounts, depthClickableTotals);
  printTopPaths(nodes, args.topPaths);
  printSpecialStats(specialStats, edges.length, nodes.length);
  printLowValueCandidates(lowValueCandidates, args.topCandidates);
  printCoverageByTopPath(coverageGroups);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
