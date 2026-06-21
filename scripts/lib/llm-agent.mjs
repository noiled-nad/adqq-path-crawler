import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const PROMPT_VERSION = 'candidate-ranker-v3-markov-shortcodes';

const SYSTEM_PROMPT = `
你是复杂 SaaS 后台路径探索的“当前节点动作判别器”。

只看当前节点 n 和候选 c，不还原历史树；历史去重、回放、状态签名、安全执行由脚本处理。

优先 keep：功能入口、tab/分支、展开更多、选择器/弹窗、创建向导入口。
later：筛选、查看、重复但可能改变状态的控件。
drop：客服、帮助、账号、通知、刷新、回到当前页、无探索价值项。
unsafe/drop：提交、保存、发布、支付、删除、确认、最终创建。
授权入口标 perm，不要当普通可点项。
候选里的 rg/gr 是区域和分组短码；main/card/form/modal 通常比 global/side 更像当前局部功能入口。

只输出 JSON object，不要 Markdown，不要 notes/reason/解释。
可稀疏返回：只返回需要覆盖脚本默认判断的候选。
Schema:
{"v":3,"items":[{"id":"c1","d":"k","q":9,"e":"branch","r":"s","p":1}]}
d: k|l|d = keep|later|drop
q: 0..9 整数，越值得探索越高
e: nav|wiz|branch|tab|modal|picker|perm|expand|step|filter|low|unk
r: s|dry|perm|low|unsafe
p: 1|0 是否应形成子节点
`.trim();

export async function loadEnvFile(envFile) {
  if (!envFile) return;
  const envPath = path.resolve(envFile);
  let text;
  try {
    text = await fs.readFile(envPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key]) continue;
    process.env[key] = unquoteEnvValue(rawValue.trim());
  }
}

function unquoteEnvValue(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export async function prepareAgent(options) {
  options.agentStats = { calls: 0, cacheHits: 0, failures: 0 };
  if (options.agent !== 'llm') return;

  await loadEnvFile(options.agentEnvFile);
  options.llmBaseUrl = options.llmBaseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
  options.llmModel = options.llmModel || process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';

  const apiKey = process.env[options.llmApiKeyEnv];
  if (!apiKey) {
    throw new Error(
      `已开启 --agent llm，但未找到 ${options.llmApiKeyEnv}。请在环境变量或 .env 中配置 API key。`
    );
  }

  options.agentRuntime = {
    apiKey,
    cache: await loadAgentCache(options.agentCache),
    cacheDirty: false,
  };
}

export function agentMeta(options) {
  if (options.agent !== 'llm') return { agent: 'off' };
  return {
    agent: 'llm',
    promptVersion: PROMPT_VERSION,
    llmBaseUrl: options.llmBaseUrl,
    llmModel: options.llmModel,
    llmApiKeyEnv: options.llmApiKeyEnv,
    llmThinking: options.llmThinking,
    llmMaxCandidates: options.llmMaxCandidates,
    agentCache: options.agentCache,
  };
}

export async function saveAgentCache(options) {
  if (options.agent !== 'llm' || !options.agentRuntime?.cacheDirty) return;
  const cachePath = path.resolve(options.agentCache);
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const data = Object.fromEntries(options.agentRuntime.cache.entries());
  await fs.writeFile(cachePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  options.agentRuntime.cacheDirty = false;
}

async function loadAgentCache(cachePath) {
  const resolved = path.resolve(cachePath);
  try {
    const data = JSON.parse(await fs.readFile(resolved, 'utf8'));
    return new Map(Object.entries(data));
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
}

export async function rankCandidatesWithAgent(snapshot, candidates, options, context = {}) {
  if (options.agent !== 'llm' || candidates.length <= 1) return rerank(candidates);

  const maxHeadCount = Math.min(candidates.length, options.llmMaxCandidates);
  const headCounts = uniqueNumbers([
    maxHeadCount,
    Math.min(maxHeadCount, 12),
    Math.min(maxHeadCount, 8),
  ]).filter((count) => count > 1);

  let lastError;
  for (const headCount of headCounts) {
    const head = candidates.slice(0, headCount);
    const requestInput = buildAgentRequest(snapshot, head, context);
    const cacheKey = hashJson({
      promptVersion: PROMPT_VERSION,
      model: options.llmModel,
      input: requestInput,
    });

    let agentResult = options.agentRuntime.cache.get(cacheKey);
    if (agentResult) {
      options.agentStats.cacheHits += 1;
    } else {
      try {
        agentResult = await callChatJson(options, requestInput);
        options.agentRuntime.cache.set(cacheKey, agentResult);
        options.agentRuntime.cacheDirty = true;
        options.agentStats.calls += 1;
      } catch (error) {
        lastError = error;
        continue;
      }
    }

    const rankedHead = applyAgentResult(head, agentResult, context);
    return rerank([...rankedHead, ...candidates.slice(headCount)]);
  }

  options.agentStats.failures += 1;
  console.warn(`  ! agent fallback: ${formatError(lastError)}`);
  return rerank(candidates);
}

function buildAgentRequest(snapshot, candidates, context) {
  return {
    n: {
      route: compactUrlPath(snapshot.url),
      title: normalizeText(snapshot.title, 60),
      mode: context.inCreateFlow ? 'create' : 'normal',
      depth: context.createFlowDepth || 0,
      overlay: snapshot.hasOverlay ? 'overlay' : 'none',
      ot: compactList(snapshot.overlayTitles, 2, 32),
      h: compactList(snapshot.headings, 5, 32),
      tabs: compactList(snapshot.selectedTabs, 6, 24),
      fields: compactList([...(snapshot.formFields || []), ...(snapshot.controlPlaceholders || [])], 12, 28),
      opts: compactList(snapshot.optionTexts || [], 12, 24),
    },
    c: candidates.map((candidate, index) => compactCandidateForAgent(candidate, index)),
  };
}

async function callChatJson(options, input) {
  const baseUrl = options.llmBaseUrl.replace(/\/+$/, '');
  const body = {
    model: options.llmModel,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(input) },
    ],
    temperature: 0,
    max_tokens: Math.min(options.llmMaxTokens, 900),
    response_format: { type: 'json_object' },
  };

  if (options.llmThinking !== 'omit') {
    body.thinking = { type: options.llmThinking };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.llmTimeoutMs);
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.agentRuntime.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`LLM HTTP ${response.status}: ${text.slice(0, 500)}`);
    }
    const payload = JSON.parse(text);
    const choice = payload.choices?.[0];
    if (choice?.finish_reason === 'length') {
      throw new Error('LLM response truncated (finish_reason=length)');
    }
    const content = choice?.message?.content;
    if (!content) throw new Error('LLM response missing message content');
    return parseJsonObject(content);
  } finally {
    clearTimeout(timeout);
  }
}

function parseJsonObject(content) {
  try {
    return JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('LLM response is not JSON');
    return JSON.parse(match[0]);
  }
}

function applyAgentResult(candidates, agentResult, context) {
  const decisions = new Map();
  const rawItems = Array.isArray(agentResult?.items)
    ? agentResult.items
    : Array.isArray(agentResult?.candidates)
      ? agentResult.candidates
      : [];
  for (const item of rawItems) {
    if (!item?.id) continue;
    decisions.set(item.id, item);
  }

  const pathTexts = new Set((context.pathLabels || []).filter(Boolean));
  return candidates
    .map((candidate, index) => {
      const id = `c${index + 1}`;
      const decision = normalizeDecision(decisions.get(id), candidate);
      let score = candidate.score;
      score += Math.round(decision.value * 90);

      if (pathTexts.has(candidate.text)) score -= 35;
      if (decision.decision === 'later') score -= 20;
      if (decision.decision === 'drop') score -= 1000;
      if (decision.risk === 'unsafe') score -= 1000;
      if (decision.risk === 'permission_boundary') score -= 1000;
      if (decision.edgeType === 'enter_wizard') score += 15;
      if (decision.edgeType === 'select_branch') score += 18;
      if (decision.edgeType === 'open_picker' || decision.edgeType === 'open_modal') score += 8;
      if (decision.promoteToChild === false) score -= 8;

      return {
        ...candidate,
        heuristicScore: candidate.score,
        score,
        agentDecision: decision.decision,
        agentValue: decision.value,
        agentRisk: decision.risk,
        agentEdgeType: decision.edgeType,
        agentNodeRole: decision.nodeRole,
        agentPromoteToChild: decision.promoteToChild,
      };
    })
    .filter(
      (candidate) =>
        candidate.agentDecision !== 'drop' &&
        candidate.agentRisk !== 'unsafe' &&
        candidate.agentRisk !== 'permission_boundary'
    );
}

function normalizeDecision(item, candidate) {
  const decision = decodeDecision(item?.d || item?.decision);
  const value = decodeValue(item);
  const risk = decodeRisk(item?.r || item?.risk || candidate.risk || 'safe');
  const edgeType = decodeEdge(item?.e || item?.edgeType || item?.edge_type || candidate.edgeType || 'unknown');
  const nodeRole = decodeNodeRole(item?.nr || item?.nodeRole || item?.node_role, edgeType, candidate.nodeRole);
  const promoteToChild = decodePromote(item, candidate);
  return {
    decision,
    value,
    risk,
    edgeType,
    nodeRole,
    promoteToChild,
  };
}

function decodeDecision(value) {
  const text = String(value || 'k').toLowerCase();
  if (text === 'd' || text === 'drop') return 'drop';
  if (text === 'l' || text === 'later') return 'later';
  return 'keep';
}

function decodeValue(item) {
  if (Number.isFinite(Number(item?.q))) return clamp(Number(item.q), 0, 9) / 9;
  if (Number.isFinite(Number(item?.value))) return clamp(Number(item.value), 0, 1);
  return 0.45;
}

function decodeRisk(value) {
  const text = String(value || 's').toLowerCase();
  const map = {
    s: 'safe',
    safe: 'safe',
    dry: 'dry_create_entry',
    dry_create_entry: 'dry_create_entry',
    perm: 'permission_boundary',
    permission_boundary: 'permission_boundary',
    low: 'low_value',
    low_value: 'low_value',
    unsafe: 'unsafe',
    blocked: 'unsafe',
  };
  return map[text] || 'safe';
}

function decodeEdge(value) {
  const text = String(value || 'unk').toLowerCase();
  const map = {
    nav: 'navigate',
    navigate: 'navigate',
    wiz: 'enter_wizard',
    enter_wizard: 'enter_wizard',
    branch: 'select_branch',
    select_branch: 'select_branch',
    tab: 'select_tab',
    select_tab: 'select_tab',
    modal: 'open_modal',
    open_modal: 'open_modal',
    picker: 'open_picker',
    open_picker: 'open_picker',
    perm: 'permission_boundary',
    permission_boundary: 'permission_boundary',
    expand: 'expand_section',
    expand_section: 'expand_section',
    step: 'advance_step',
    advance_step: 'advance_step',
    filter: 'filter',
    low: 'low_value',
    low_value: 'low_value',
    unk: 'unknown',
    unknown: 'unknown',
  };
  return map[text] || 'unknown';
}

function decodeNodeRole(value, edgeType, fallback) {
  const text = String(value || '').toLowerCase();
  const map = {
    page: 'page',
    wizard_entry: 'wizard_entry',
    wizard_branch: 'wizard_branch',
    wizard_step: 'wizard_step',
    modal: 'modal',
    picker: 'picker',
    permission_entry: 'permission_entry',
    setting_panel: 'setting_panel',
    unknown: 'unknown',
  };
  if (map[text]) return map[text];
  if (fallback && fallback !== 'unknown') return fallback;
  if (edgeType === 'enter_wizard') return 'wizard_entry';
  if (edgeType === 'select_branch') return 'wizard_branch';
  if (edgeType === 'open_picker') return 'picker';
  if (edgeType === 'open_modal') return 'modal';
  if (edgeType === 'permission_boundary') return 'permission_entry';
  if (edgeType === 'expand_section') return 'setting_panel';
  if (edgeType === 'advance_step') return 'wizard_step';
  if (edgeType === 'navigate' || edgeType === 'select_tab') return 'page';
  return 'unknown';
}

function decodePromote(item, candidate) {
  if (item && Object.hasOwn(item, 'p')) return item.p === 1 || item.p === true || item.p === '1';
  if (typeof item?.promoteToChild === 'boolean') return item.promoteToChild;
  if (typeof candidate.promoteToChild === 'boolean') return candidate.promoteToChild;
  return true;
}

function rerank(candidates) {
  return candidates
    .slice()
    .sort((a, b) => b.score - a.score)
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

function normalizeText(value, maxLength = 1000) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function trimUrl(url) {
  return normalizeText(url, 300);
}

function compactCandidateForAgent(candidate, index) {
  return {
    id: `c${index + 1}`,
    t: normalizeText(candidate.text, 48),
    k: compactKind(candidate),
    a: candidate.activation === 'goto' ? 'goto' : 'click',
    href: hrefKind(candidate.href),
    r0: riskCode(candidate.risk),
    e0: edgeCode(candidate.edgeType),
    q0: clamp(Math.round((candidate.score || 0) / 10), 0, 9),
    o: candidate.inOverlay ? 1 : 0,
    v: candidate.inViewport === false ? 0 : 1,
    y: rectBucket(candidate.rect?.y),
    rg: regionCode(candidate.region),
    gr: groupRoleCode(candidate.groupRole),
  };
}

function compactKind(candidate) {
  if (candidate.role) return `${candidate.tag || 'el'}:${candidate.role}`;
  if (candidate.activation === 'goto') return `${candidate.tag || 'el'}:route`;
  return candidate.tag || 'el';
}

function hrefKind(href) {
  if (!href) return '';
  try {
    const url = new URL(href);
    return url.pathname ? 'route' : 'same';
  } catch {
    return 'route';
  }
}

function riskCode(value) {
  const risk = String(value || '').toLowerCase();
  if (risk === 'dry_create_entry') return 'dry';
  if (risk === 'permission_boundary') return 'perm';
  if (risk === 'low_value') return 'low';
  if (risk === 'unsafe' || risk === 'blocked') return 'unsafe';
  return 's';
}

function edgeCode(value) {
  const edge = String(value || '').toLowerCase();
  const map = {
    navigate: 'nav',
    enter_wizard: 'wiz',
    select_branch: 'branch',
    select_tab: 'tab',
    open_modal: 'modal',
    open_picker: 'picker',
    permission_boundary: 'perm',
    expand_section: 'expand',
    advance_step: 'step',
    filter: 'filter',
    low_value: 'low',
  };
  return map[edge] || 'unk';
}

function compactUrlPath(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}${parsed.search ? '?hasQuery' : ''}`.slice(0, 140);
  } catch {
    return trimUrl(url);
  }
}

function compactList(values, maxItems, maxLength) {
  const seen = new Set();
  const result = [];
  for (const value of values || []) {
    const text = normalizeText(value, maxLength);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function rectBucket(y) {
  const value = Number(y);
  if (!Number.isFinite(value)) return '';
  if (value < 100) return 'top';
  if (value < 360) return 'upper';
  if (value < 700) return 'middle';
  return 'lower';
}

function regionCode(value) {
  const text = String(value || '').toLowerCase();
  const map = {
    global_nav: 'global',
    side_nav: 'side',
    main_content: 'main',
    overlay: 'modal',
  };
  return map[text] || text.slice(0, 12) || '';
}

function groupRoleCode(value) {
  const text = String(value || '').toLowerCase();
  const map = {
    form_group: 'form',
    modal_picker: 'picker',
    table_row: 'row',
    nav_group: 'nav',
  };
  return map[text] || text.slice(0, 12) || '';
}

function hashJson(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function uniqueNumbers(values) {
  return [...new Set(values.filter((value) => Number.isFinite(value)))];
}

function formatError(error) {
  const parts = [error?.message || String(error)];
  if (error?.cause?.code) parts.push(`cause.code=${error.cause.code}`);
  if (error?.cause?.message) parts.push(`cause.message=${error.cause.message}`);
  return parts.join(' | ');
}
