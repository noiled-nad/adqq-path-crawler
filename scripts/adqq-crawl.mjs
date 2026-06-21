import { chromium } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { agentMeta, prepareAgent, rankCandidatesWithAgent, saveAgentCache } from './lib/llm-agent.mjs';

const DEFAULT_START_URL =
  'https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup';

const NAV_TEXT_RE =
  /入口|管理|设置|资产|工具|报表|数据|账户|计划|项目|单元|创意|组件|素材|定向|人群|营销|商品|直播|视频|表单|线索|转化|落地页|门店|品牌|推广|广告|投放管理|智能投放|AIM|分析|诊断|更多|查看|详情|列表|概览|首页|展开|收起|下一步|上一步|选择|切换|返回/;

const DANGEROUS_TEXT_RE =
  /删除|移除|清空|提交|保存|确认|确定|支付|充值|转账|消耗|授权|解绑|绑定|发布|暂停|启用|关闭|复制|导入|导出|下载|上传|创建|新建|添加|新增|开始投放|开启投放|立即投放|提交投放|暂停投放|下单|审核|修改预算|付款|购买|开通/;

const FINAL_MUTATION_TEXT_RE =
  /删除|移除|清空|提交|保存|确认|确定|支付|充值|转账|消耗|授权|解绑|绑定|发布|暂停|启用|关闭|复制|导入|导出|下载|上传|开始投放|开启投放|立即投放|提交投放|暂停投放|下单|审核|修改预算|付款|购买|开通|完成|创建创意|创建广告|创建计划|创建项目|立即创建|立即提交/;

const HARD_DANGEROUS_TEXT_RE =
  /删除|移除|清空|支付|充值|转账|授权|解绑|绑定|发布|暂停|启用|关闭|开始投放|开启投放|立即投放|提交投放|暂停投放|审核|修改预算|付款|购买|开通|退出|注销/;

const SOFT_WRITE_TEXT_RE =
  /提交|保存|确认|确定|完成|创建|新建|添加|新增|下一步|继续/;

const CREATE_ENTRY_TEXT_RE =
  /(新建|创建|添加|新增).{0,12}(项目|计划|广告|创意|推广|组件|素材|商品|应用|门店|转化|人群|定向|表单|落地页)|^(新建|创建|添加|新增)$/;

const PERMISSION_ENTRY_TEXT_RE =
  /(视频号|微信|小程序|公众号|企业微信|账户|账号).{0,8}授权|授权.{0,8}(视频号|微信|小程序|公众号|企业微信|账户|账号)/;

const LOW_VALUE_TEXT_RE =
  /客服|帮助|通知|消息|头像|个人中心|退出|登录|下载客户端|浏览器|隐私|协议|资质|公司|有限公司|ID:\s*\d+|余额|资金|发票|优惠券|托管功能|设置次日预算|昨日账户日报/;

const ATLAS_EXACT_COVERAGE_TEXTS = [
  '推直播间',
  '推商品',
  '短直双开',
  '商品聚合页',
  '视频号直播',
  '专场放量',
  '日常销售',
  '智能定向',
  '自定义',
  '不限',
  '指定日预算',
];

const VOLATILE_QUERY_KEYS = new Set([
  '_',
  't',
  'ts',
  'timestamp',
  'nonce',
  'cache',
  'spm',
  'from',
  'source',
]);

function parseArgs(argv) {
  const args = {
    startUrl: DEFAULT_START_URL,
    auth: 'adqq_auth_state.json',
    userDataDir: undefined,
    seedAuth: true,
    out: undefined,
    headed: false,
    channel: undefined,
    maxDepth: 2,
    maxAttemptsPerNode: 18,
    maxNewStatesPerNode: 6,
    maxTotalNodes: 80,
    sameHosts: ['ad.qq.com'],
    clickTimeoutMs: 8_000,
    navigationTimeoutMs: 45_000,
    initialNavigationTimeoutMs: 90_000,
    navigationRetries: 1,
    profile: 'safe',
    maxCreateFlowDepth: 3,
    agent: 'off',
    agentEnvFile: '.env',
    llmBaseUrl: undefined,
    llmModel: undefined,
    llmApiKeyEnv: 'DEEPSEEK_API_KEY',
    llmTimeoutMs: 30_000,
    llmMaxCandidates: 18,
    llmMaxTokens: 1_000,
    llmThinking: 'disabled',
    agentCache: 'outputs/agent_cache.json',
    hrefDiscovery: 'visible',
    preferHrefGoto: true,
    explorationMode: 'ranked',
    writeActionPolicy: 'block',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--start-url' || item === '--url') args.startUrl = argv[++i];
    else if (item === '--auth') args.auth = argv[++i];
    else if (item === '--user-data-dir') args.userDataDir = argv[++i];
    else if (item === '--no-seed-auth') args.seedAuth = false;
    else if (item === '--out') args.out = argv[++i];
    else if (item === '--headed') args.headed = true;
    else if (item === '--channel') args.channel = argv[++i];
    else if (item === '--max-depth') args.maxDepth = Number(argv[++i]);
    else if (item === '--max-attempts-per-node') args.maxAttemptsPerNode = Number(argv[++i]);
    else if (item === '--max-new-states-per-node') args.maxNewStatesPerNode = Number(argv[++i]);
    else if (item === '--max-total-nodes') args.maxTotalNodes = Number(argv[++i]);
    else if (item === '--same-host') args.sameHosts.push(argv[++i]);
    else if (item === '--click-timeout-ms') args.clickTimeoutMs = Number(argv[++i]);
    else if (item === '--navigation-timeout-ms') args.navigationTimeoutMs = Number(argv[++i]);
    else if (item === '--initial-navigation-timeout-ms') args.initialNavigationTimeoutMs = Number(argv[++i]);
    else if (item === '--navigation-retries') args.navigationRetries = Number(argv[++i]);
    else if (item === '--profile') args.profile = argv[++i];
    else if (item === '--max-create-flow-depth') args.maxCreateFlowDepth = Number(argv[++i]);
    else if (item === '--agent') args.agent = argv[++i];
    else if (item === '--agent-env-file') args.agentEnvFile = argv[++i];
    else if (item === '--llm-base-url') args.llmBaseUrl = argv[++i];
    else if (item === '--llm-model') args.llmModel = argv[++i];
    else if (item === '--llm-api-key-env') args.llmApiKeyEnv = argv[++i];
    else if (item === '--llm-timeout-ms') args.llmTimeoutMs = Number(argv[++i]);
    else if (item === '--llm-max-candidates') args.llmMaxCandidates = Number(argv[++i]);
    else if (item === '--llm-max-tokens') args.llmMaxTokens = Number(argv[++i]);
    else if (item === '--llm-thinking') args.llmThinking = argv[++i];
    else if (item === '--agent-cache') args.agentCache = argv[++i];
    else if (item === '--href-discovery') args.hrefDiscovery = argv[++i];
    else if (item === '--prefer-href-goto') args.preferHrefGoto = true;
    else if (item === '--no-prefer-href-goto') args.preferHrefGoto = false;
    else if (item === '--exploration-mode') args.explorationMode = argv[++i];
    else if (item === '--write-action-policy') args.writeActionPolicy = argv[++i];
    else if (item === '--help' || item === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${item}`);
    }
  }

  args.sameHosts = [...new Set(args.sameHosts)];
  if (!['safe', 'dry-create'].includes(args.profile)) {
    throw new Error(`未知 profile: ${args.profile}. 可选值: safe, dry-create`);
  }
  if (!['off', 'llm'].includes(args.agent)) {
    throw new Error(`未知 agent: ${args.agent}. 可选值: off, llm`);
  }
  if (!['disabled', 'enabled', 'omit'].includes(args.llmThinking)) {
    throw new Error(`未知 llm thinking: ${args.llmThinking}. 可选值: disabled, enabled, omit`);
  }
  if (!['off', 'visible', 'all'].includes(args.hrefDiscovery)) {
    throw new Error(`未知 href discovery: ${args.hrefDiscovery}. 可选值: off, visible, all`);
  }
  if (!['ranked', 'atlas'].includes(args.explorationMode)) {
    throw new Error(`未知 exploration mode: ${args.explorationMode}. 可选值: ranked, atlas`);
  }
  if (!['block', 'probe-clean'].includes(args.writeActionPolicy)) {
    throw new Error(`未知 write action policy: ${args.writeActionPolicy}. 可选值: block, probe-clean`);
  }
  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run crawl -- --start-url "<ad.qq.com url>" [options]

Options:
  --auth adqq_auth_state.json
  --user-data-dir outputs/adqq_chrome_profile
  --no-seed-auth
  --out outputs/path_tree.json
  --headed
  --channel chrome
  --max-depth 2
  --max-attempts-per-node 18
  --max-new-states-per-node 6
  --max-total-nodes 80
  --same-host ad.qq.com
  --navigation-timeout-ms 45000
  --initial-navigation-timeout-ms 90000
  --navigation-retries 1
  --profile safe|dry-create
  --max-create-flow-depth 3
  --agent off|llm
  --agent-env-file .env
  --llm-base-url https://api.deepseek.com
  --llm-model deepseek-v4-flash
  --llm-api-key-env DEEPSEEK_API_KEY
  --llm-thinking disabled|enabled|omit
  --href-discovery off|visible|all
  --prefer-href-goto / --no-prefer-href-goto
  --exploration-mode ranked|atlas
  --write-action-policy block|probe-clean
`);
}

function shortHash(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function normalizeText(value, maxLength = 6_000) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function uniqueText(values, maxItems = 80, maxLength = 80) {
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

function cleanLabel(value, maxLength = 48) {
  const text = normalizeText(value, 240);
  if (!text) return '';
  const firstSentence = text.split(/[。；;，,]/)[0];
  return firstSentence.slice(0, maxLength);
}

function canonicalizeUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const kept = [];
    for (const [key, value] of url.searchParams.entries()) {
      if (!VOLATILE_QUERY_KEYS.has(key.toLowerCase())) kept.push([key, value]);
    }
    kept.sort(([a], [b]) => a.localeCompare(b));
    url.search = '';
    for (const [key, value] of kept) url.searchParams.append(key, value);
    url.hash = '';
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function isSameAllowedHost(rawUrl, allowedHosts) {
  try {
    const url = new URL(rawUrl);
    return allowedHosts.includes(url.host);
  } catch {
    return true;
  }
}

function buildStateSignature(snapshot) {
  const clickableKeys = snapshot.clickables
    .map((item) => `${item.tag}:${item.role || ''}:${normalizeText(item.text, 80)}:${item.href || ''}`)
    .sort()
    .slice(0, 180)
    .join('|');

  const structural = [
    snapshot.overlayTitles.join('|'),
    snapshot.headings.join('|'),
    snapshot.selectedTabs.join('|'),
    (snapshot.formFields || []).join('|'),
    (snapshot.controlPlaceholders || []).join('|'),
    (snapshot.optionTexts || []).join('|'),
  ]
    .filter(Boolean)
    .join('\n');

  const raw = [
    canonicalizeUrl(snapshot.url),
    snapshot.title,
    normalizeText(snapshot.bodyText),
    clickableKeys,
    structural,
  ].join('\n---\n');

  return {
    hash: shortHash(raw),
    rawSize: raw.length,
  };
}

function buildFunctionKey(snapshot) {
  const parts = [
    canonicalizeUrl(snapshot.url),
    normalizeText(snapshot.title, 120),
    ...(snapshot.breadcrumbs || []).map((item) => normalizeText(item, 80)),
    ...(snapshot.headings || []).slice(0, 5).map((item) => normalizeText(item, 80)),
    ...(snapshot.selectedTabs || []).slice(0, 8).map((item) => normalizeText(item, 80)),
    ...(snapshot.formFields || []).slice(0, 30).map((item) => normalizeText(item, 80)),
    ...(snapshot.controlPlaceholders || []).slice(0, 20).map((item) => normalizeText(item, 80)),
    ...(snapshot.optionTexts || []).slice(0, 30).map((item) => normalizeText(item, 80)),
    ...extractStateHints(snapshot.bodyText),
    ...(snapshot.overlayTitles || []).slice(0, 3).map((item) => normalizeText(item, 80)),
  ].filter(Boolean);
  return shortHash(parts.join('\n'));
}

function extractStateHints(bodyText) {
  const text = normalizeText(bodyText, 6_000);
  const hints = [];
  const patterns = [
    /仅展示已授权的视频号.{0,40}/,
    /视频号授权.{0,20}/,
    /添加产品.{0,80}/,
    /选择已有项目.{0,80}/,
    /提交并新建创意/,
    /投放时间.{0,80}/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) hints.push(match[0]);
  }
  return hints;
}

function buildPathDoc(snapshot, actionPath, context) {
  const pathLabels = actionPath.map((action) => normalizeText(action.text, 80)).filter(Boolean);
  const evidence = [
    ...pathLabels,
    ...(snapshot.breadcrumbs || []),
    ...(snapshot.headings || []),
    ...(snapshot.selectedTabs || []),
    ...(snapshot.overlayTitles || []),
    ...(snapshot.clickables || []).slice(0, 80).map((item) => item.text),
  ];
  return {
    path: pathLabels,
    pathText: pathLabels.join(' > '),
    title: snapshot.title,
    functionKey: snapshot.functionKey,
    inCreateFlow: Boolean(context.inCreateFlow),
    evidence: [...new Set(evidence.map((item) => normalizeText(item, 80)).filter(Boolean))].slice(0, 140),
  };
}

async function waitForSpaReady(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 20_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page
    .waitForFunction(
      () => {
        const text = document.body?.innerText || '';
        const busyNodes = Array.from(
          document.querySelectorAll('[aria-busy="true"], .loading, .is-loading, .ant-spin-spinning')
        ).filter((node) => {
          const style = window.getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 2 && rect.height > 2;
        });
        return text.trim().length > 0 && busyNodes.length === 0;
      },
      { timeout: 20_000 }
    )
    .catch(() => {});

  let lastKey = '';
  let stableCount = 0;
  for (let i = 0; i < 8; i += 1) {
    const key = await page.evaluate(() => {
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      const clickableCount = document.querySelectorAll(
        'a[href],button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[onclick],[tabindex]'
      ).length;
      return `${location.href}|${text.length}|${clickableCount}`;
    });
    if (key === lastKey) stableCount += 1;
    else stableCount = 0;
    if (stableCount >= 2) break;
    lastKey = key;
    await page.waitForTimeout(350);
  }
}

async function hideTransientOverlays(page) {
  await page
    .evaluate(() => {
      const transientSelectors = [
        '#q-feedback-app',
        '.feedback-app',
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[class*="feedback"]',
        '[class*="guide"]',
        '[class*="bubble"]',
        '[class*="tooltip"]',
        '[class*="recommend"]',
        '[class*="promotion"]',
      ];

      for (const element of document.querySelectorAll(transientSelectors.join(','))) {
        const text = (element.innerText || '').replace(/\s+/g, ' ').trim();
        const id = element.id || '';
        const className = typeof element.className === 'string' ? element.className : '';
        const looksTransient =
          id === 'q-feedback-app' ||
          /feedback|guide|bubble|tooltip/.test(className) ||
          /昨日账户日报|快来看看|我知道了|新手|引导|反馈|你正在选择竞价推广|推荐使用AIM|AIM\+.*投放功能指南|使用 AIM\+ 智能投放/.test(text);
        if (!looksTransient) continue;
        element.setAttribute('data-crawler-hidden', 'true');
        element.style.pointerEvents = 'none';
        element.style.display = 'none';
      }
    })
    .catch(() => {});
}

async function clearUnexpectedOverlays(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(250).catch(() => {});
  await page
    .evaluate(() => {
      function textOf(element) {
        return (element.innerText || element.getAttribute('aria-label') || element.getAttribute('title') || '')
          .replace(/\s+/g, ' ')
          .trim();
      }
      function isVisible(element) {
        if (!element || !(element instanceof Element)) return false;
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 3 && rect.height > 3;
      }

      const overlaySelectors = [
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[aria-modal="true"]',
        '.modal.show',
        '.modal.fade.in',
        '.ant-modal',
        '.semi-modal',
        '.tea-dialog',
        '.t-dialog',
        '.dui-modal',
        '.el-dialog',
        '.drawer',
        '.popover',
        '.popup',
      ];

      for (const overlay of Array.from(document.querySelectorAll(overlaySelectors.join(','))).filter(isVisible)) {
        const close = Array.from(
          overlay.querySelectorAll(
            'button,[role="button"],a,[aria-label*="close" i],[aria-label*="关闭"],[class*="close"],[class*="Close"]'
          )
        ).find((element) => {
          if (!isVisible(element)) return false;
          const text = textOf(element);
          const cls = typeof element.className === 'string' ? element.className : element.getAttribute('class') || '';
          return /关闭|取消|知道了|我知道了|×|x|close/i.test(`${text} ${cls}`);
        });
        if (close instanceof HTMLElement) close.click();
      }
    })
    .catch(() => {});
  await page.waitForTimeout(350).catch(() => {});
  await page
    .evaluate(() => {
      function isVisible(element) {
        if (!element || !(element instanceof Element)) return false;
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 3 && rect.height > 3;
      }
      const leftovers = [
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[aria-modal="true"]',
        '.modal.show',
        '.modal.fade.in',
        '.ant-modal',
        '.semi-modal',
        '.tea-dialog',
        '.t-dialog',
        '.dui-modal',
        '.el-dialog',
        '.drawer',
        '.popover',
        '.popup',
        '.modal-backdrop',
        '.ant-modal-mask',
        '.semi-modal-mask',
        '.spaui-modal-mask',
      ];
      for (const element of Array.from(document.querySelectorAll(leftovers.join(','))).filter(isVisible)) {
        element.setAttribute('data-crawler-hidden', 'unexpected-overlay');
        element.style.pointerEvents = 'none';
        element.style.display = 'none';
      }
      document.body.classList.remove('modal-open');
      document.body.style.overflow = '';
    })
    .catch(() => {});
}

async function collectSnapshot(page, allowedHosts, options, context = {}) {
  const raw = await page.evaluate((hrefDiscovery) => {
    const overlaySelectors = [
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[aria-modal="true"]',
      '.ant-modal',
      '.semi-modal',
      '.tea-dialog',
      '.t-dialog',
      '.dui-modal',
      '.el-dialog',
      '.modal',
      '.drawer',
      '.popover',
      '.popup',
    ];

    function textOf(element) {
      return (
        element.innerText ||
        element.getAttribute('aria-label') ||
        element.getAttribute('title') ||
        element.getAttribute('placeholder') ||
        element.value ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
    }

    function isRendered(element) {
      if (!element || !(element instanceof Element)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = element.getBoundingClientRect();
      if (rect.width < 3 || rect.height < 3) return false;
      return true;
    }

    function isInViewport(element) {
      if (!isRendered(element)) return false;
      const rect = element.getBoundingClientRect();
      if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) {
        return false;
      }
      return true;
    }

    function cssString(value) {
      if (window.CSS?.escape) return window.CSS.escape(value);
      return String(value).replace(/["\\]/g, '\\$&');
    }

    function attrString(value) {
      return String(value).replace(/["\\]/g, '\\$&');
    }

    function uniqueSelector(element) {
      if (element.id) {
        const selector = `#${cssString(element.id)}`;
        if (document.querySelectorAll(selector).length === 1) return selector;
      }

      const attrs = ['data-testid', 'data-test', 'data-id', 'data-name', 'name', 'title', 'aria-label'];
      for (const attr of attrs) {
        const value = element.getAttribute(attr);
        if (!value) continue;
        const selector = `${element.tagName.toLowerCase()}[${attr}="${attrString(value)}"]`;
        if (document.querySelectorAll(selector).length === 1) return selector;
      }

      const href = element.getAttribute('href');
      if (element.tagName.toLowerCase() === 'a' && href) {
        const selector = `a[href="${attrString(href)}"]`;
        if (document.querySelectorAll(selector).length === 1) return selector;
      }

      const parts = [];
      let current = element;
      while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body) {
        const tag = current.tagName.toLowerCase();
        const parent = current.parentElement;
        if (!parent) break;
        const index =
          Array.from(parent.children).filter((child) => child.tagName.toLowerCase() === tag).indexOf(current) + 1;
        parts.unshift(`${tag}:nth-of-type(${index})`);
        current = parent;
        if (parts.length >= 8) break;
      }
      parts.unshift('body');
      return parts.join(' > ');
    }

    function classText(element) {
      return typeof element.className === 'string' ? element.className : element.getAttribute('class') || '';
    }

    function elementSignal(element) {
      if (!element || !(element instanceof Element)) return '';
      return [
        element.tagName.toLowerCase(),
        element.getAttribute('role') || '',
        element.id || '',
        classText(element),
        element.getAttribute('aria-label') || '',
      ]
        .join(' ')
        .toLowerCase();
    }

    function closestBySignal(element, predicate, maxDepth = 8) {
      let current = element;
      for (let depth = 0; current && current instanceof Element && depth <= maxDepth; depth += 1) {
        if (predicate(current, elementSignal(current), depth)) return current;
        current = current.parentElement;
      }
      return null;
    }

    function inferRegion(element, overlay) {
      if (overlay && overlay.contains(element)) return 'overlay';
      const ownText = textOf(element);
      const anchor = closestBySignal(
        element,
        (node, signal) =>
          /(^|\s)(nav|header|aside|main)(\s|$)/.test(signal) ||
          /navigation|banner|main/.test(signal) ||
          /top|header|nav|menu|sider|sidebar|aside|layout-content|main-content|content|workspace/.test(signal),
        10
      );
      const target = anchor || element;
      const signal = elementSignal(target);
      const rect = target.getBoundingClientRect();

      if (
        /^(概览|智能投放|竞价推广|品牌推广|报表|财务|资产|工具)$/.test(ownText) &&
        element.getBoundingClientRect().y < 180
      ) {
        return 'global_nav';
      }
      if (/main|layout-content|main-content|content|workspace|page/.test(signal)) return 'main_content';
      if (/header|top|global|banner/.test(signal)) return 'global_nav';
      if (rect.y < 96 && rect.height < 180 && rect.width > window.innerWidth * 0.55) return 'global_nav';
      if (
        /aside|sider|sidebar|side-nav|left-nav/.test(signal) ||
        (rect.x < 280 && rect.width < 360 && rect.height > window.innerHeight * 0.45)
      ) {
        return 'side_nav';
      }
      return 'main_content';
    }

    function inferGroupRole(group, element, overlay) {
      if (overlay && overlay.contains(element)) {
        const text = textOf(group);
        if (/选择|请选择|引用已有|筛选|搜索/.test(text)) return 'modal_picker';
        return 'modal';
      }
      const signal = elementSignal(group);
      if (/form|field|label|control|input|select|radio|checkbox/.test(signal)) return 'form_group';
      if (/card|tile|item|list-item|option|scenario/.test(signal)) return 'card';
      if (/row|table|tbody|tr/.test(signal)) return 'table_row';
      if (/menu|nav|tab|tree/.test(signal)) return 'nav_group';
      if (/section|panel|block|group/.test(signal)) return 'section';
      return 'unknown';
    }

    function inferGroupLabel(group, element) {
      if (!group || group === document.body) return '';
      const ownText = textOf(element);
      const label = Array.from(
        group.querySelectorAll('h1,h2,h3,h4,[role="heading"],label,[class*="title"],[class*="label"]')
      )
        .filter(isRendered)
        .map(textOf)
        .find((text) => text && text !== ownText);
      if (label) return label.slice(0, 80);

      const text = textOf(group);
      if (!text || text === ownText || text.length > 220) return '';
      return text.replace(ownText, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    }

    function elementContext(element, overlay) {
      const group =
        closestBySignal(
          element,
          (node, signal, depth) =>
            depth > 0 &&
            (/form|field|label|control|card|tile|item|list-item|option|scenario|row|table|menu|nav|tab|tree|section|panel|block|group/.test(
              signal
            ) ||
              ['li', 'tr', 'label', 'form', 'section', 'article'].includes(node.tagName.toLowerCase())),
          7
        ) || element.parentElement;
      const region = inferRegion(element, overlay);
      const rawGroupRole = group ? inferGroupRole(group, element, overlay) : 'unknown';
      return {
        region,
        groupRole:
          (region === 'global_nav' || region === 'side_nav') && rawGroupRole === 'card'
            ? 'nav_group'
            : rawGroupRole,
        groupLabel: group ? inferGroupLabel(group, element) : '',
      };
    }

    const overlayCandidates = Array.from(document.querySelectorAll(overlaySelectors.join(',')))
      .filter(isInViewport)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          element,
          area: Math.round(rect.width * rect.height),
          title: textOf(element).slice(0, 120),
        };
      })
      .filter((item) => item.area > 10_000)
      .sort((a, b) => b.area - a.area);

    const overlay = overlayCandidates[0]?.element || null;

    const selector =
      'a[href],button,input[type="button"],input[type="submit"],summary,' +
      '[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="treeitem"],[role="combobox"],' +
      '[aria-haspopup="listbox"],[aria-haspopup="true"],[aria-expanded],[onclick],[tabindex],' +
      'input[readonly][placeholder],[class*="spaui-select"],[class*="select-trigger"],[class*="select-selection"],' +
      '[class*="option-item"],[class*="option-card"],[class*="scenario"] [class*="option"]';

    const clickables = Array.from(document.querySelectorAll(selector))
      .filter(isRendered)
      .filter((element) => {
        if (!overlay) return true;
        return overlay.contains(element);
      })
      .map((element, index) => {
        const rect = element.getBoundingClientRect();
        const tag = element.tagName.toLowerCase();
        const role = element.getAttribute('role') || '';
        const href = element.getAttribute('href') || '';
        const text = textOf(element);
        const ariaLabel = element.getAttribute('aria-label') || '';
        const title = element.getAttribute('title') || '';
        const target = element.getAttribute('target') || '';
        const type = element.getAttribute('type') || '';
        const className =
          typeof element.className === 'string' ? element.className : element.getAttribute('class') || '';

        return {
          index,
          tag,
          role,
          href,
          text,
          ariaLabel,
          title,
          target,
          type,
          className,
          selector: uniqueSelector(element),
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          inOverlay: Boolean(overlay),
          inViewport: isInViewport(element),
          source: 'rendered_clickable',
          activation: 'click',
          ...elementContext(element, overlay),
        };
      });

    const exactBranchTexts = new Set([
      '推直播间',
      '推商品',
      '短直双开',
      '商品聚合页',
      '视频号直播',
      '专场放量',
      '日常销售',
      '智能定向',
      '自定义',
      '不限',
      '指定日预算',
      '统一设置',
      '分商品设置',
      '最大转化量投放',
    ]);

    const branchTextClickables = Array.from(document.querySelectorAll('div,span,label,li,p'))
      .filter(isRendered)
      .filter((element) => {
        if (overlay && !overlay.contains(element)) return false;
        return exactBranchTexts.has(textOf(element));
      })
      .map((element, index) => {
        const rect = element.getBoundingClientRect();
        const tag = element.tagName.toLowerCase();
        const role = element.getAttribute('role') || '';
        const href = element.getAttribute('href') || '';
        const text = textOf(element);
        const ariaLabel = element.getAttribute('aria-label') || '';
        const title = element.getAttribute('title') || '';
        const target = element.getAttribute('target') || '';
        const type = element.getAttribute('type') || '';
        const className =
          typeof element.className === 'string' ? element.className : element.getAttribute('class') || '';

        return {
          index: clickables.length + index,
          tag,
          role,
          href,
          text,
          ariaLabel,
          title,
          target,
          type,
          className,
          selector: uniqueSelector(element),
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          inOverlay: Boolean(overlay),
          inViewport: isInViewport(element),
          source: 'branch_text_probe',
          activation: 'click',
          ...elementContext(element, overlay),
        };
      });

    function routeValue(element) {
      const attrs = ['href', 'data-url', 'data-href', 'data-route', 'data-router', 'to'];
      for (const attr of attrs) {
        const value = element.getAttribute(attr);
        if (value) return value;
      }
      return '';
    }

    function resolveRoute(value) {
      try {
        return new URL(value, location.href).toString();
      } catch {
        return value;
      }
    }

    function routeLabel(element, href) {
      const text = textOf(element);
      if (text) return text;
      try {
        const url = new URL(href);
        const parts = url.pathname.split('/').filter(Boolean);
        return parts.slice(-2).join('/');
      } catch {
        return href;
      }
    }

    const routeSelector = 'a[href],[data-url],[data-href],[data-route],[data-router],[to]';
    const staticRoutes =
      hrefDiscovery === 'off'
        ? []
        : Array.from(document.querySelectorAll(routeSelector))
            .filter((element) => {
              if (overlay && !overlay.contains(element)) return false;
              if (hrefDiscovery === 'all') return true;
              return isRendered(element);
            })
            .map((element, index) => {
              const rawHref = routeValue(element);
              const href = resolveRoute(rawHref);
              const rect = element.getBoundingClientRect();
              const tag = element.tagName.toLowerCase();
              const role = element.getAttribute('role') || '';
              const text = routeLabel(element, href);
              const ariaLabel = element.getAttribute('aria-label') || '';
              const title = element.getAttribute('title') || '';
              const target = element.getAttribute('target') || '';
              const type = element.getAttribute('type') || '';
              const className =
                typeof element.className === 'string' ? element.className : element.getAttribute('class') || '';

              return {
                index,
                tag,
                role,
                href,
                text,
                ariaLabel,
                title,
                target,
                type,
                className,
                selector: uniqueSelector(element),
                rect: {
                  x: Math.round(rect.x),
                  y: Math.round(rect.y),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                },
                inOverlay: Boolean(overlay),
                inViewport: isInViewport(element),
                source: hrefDiscovery === 'all' ? 'static_route_all' : 'static_route_rendered',
                activation: 'goto',
                ...elementContext(element, overlay),
              };
            });

    const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,[role="heading"]'))
      .filter(isRendered)
      .map(textOf)
      .filter(Boolean)
      .slice(0, 40);

    const breadcrumbs = Array.from(
      document.querySelectorAll(
        '[class*="breadcrumb"] a,[class*="breadcrumb"] span,[aria-label*="breadcrumb"] a,[aria-label*="breadcrumb"] span'
      )
    )
      .filter(isRendered)
      .map(textOf)
      .filter(Boolean)
      .slice(0, 20);

    const selectedTabs = Array.from(
      document.querySelectorAll('[aria-selected="true"],.active,.is-active,.selected,.is-selected')
    )
      .filter(isRendered)
      .map(textOf)
      .filter(Boolean)
      .slice(0, 50);

    const formFields = Array.from(
      document.querySelectorAll(
        [
          'label',
          '[class*="form-item-label"]',
          '[class*="formItemLabel"]',
          '[class*="field-label"]',
          '[class*="fieldLabel"]',
          '[class*="control-label"]',
          '[class*="label"]',
          '[data-label]',
        ].join(',')
      )
    )
      .filter(isRendered)
      .map((element) => textOf(element) || element.getAttribute('data-label') || '')
      .map((text) => text.replace(/[：:*?？\s]+$/g, '').trim())
      .filter((text) => text.length > 0 && text.length <= 40)
      .slice(0, 120);

    const controlPlaceholders = Array.from(
      document.querySelectorAll('input[placeholder],textarea[placeholder],select,[role="combobox"],[aria-haspopup="listbox"]')
    )
      .filter(isRendered)
      .map((element) => textOf(element) || element.getAttribute('placeholder') || element.getAttribute('aria-label') || '')
      .filter(Boolean)
      .slice(0, 80);

    const optionTexts = Array.from(
      document.querySelectorAll(
        '[role="radio"],[role="checkbox"],input[type="radio"],input[type="checkbox"],.ant-radio-wrapper,.ant-checkbox-wrapper,.semi-radio,.semi-checkbox'
      )
    )
      .filter(isRendered)
      .map((element) => textOf(element.closest('label') || element.parentElement || element))
      .filter(Boolean)
      .slice(0, 120);

    function isLikelyInteractive(element) {
      const tag = element.tagName.toLowerCase();
      const role = element.getAttribute('role') || '';
      if (['a', 'button', 'summary'].includes(tag)) return true;
      if (/^(button|link|tab|menuitem|treeitem|combobox|switch|checkbox|radio)$/.test(role)) return true;
      if (element.getAttribute('onclick') || element.getAttribute('tabindex')) return true;
      return false;
    }

    function visibleElementKind(element, text) {
      const tag = element.tagName.toLowerCase();
      const role = element.getAttribute('role') || '';
      const signal = elementSignal(element);
      if (/^h[1-6]$/.test(tag) || role === 'heading') return 'heading';
      if (tag === 'label' || /label|form-item-label|field-label|control-label/.test(signal)) return 'label';
      if (tag === 'input' || tag === 'textarea' || role === 'textbox') return 'field';
      if (tag === 'th' || role === 'columnheader' || role === 'rowheader') return 'table_header';
      if (tag === 'td' || role === 'cell') return 'table_cell';
      if (role === 'alert' || role === 'status' || /alert|notice|message|toast|error|warning/.test(signal)) {
        return 'notice';
      }
      if (/empty|no-data|nodata/.test(signal) || /暂无|没有数据|无数据|empty/i.test(text)) return 'empty_state';
      if (/tip|tips|hint|help|desc|description|callout|explain|remark/.test(signal)) return 'description';
      if (/metric|stat|number|amount|count|value|quota/.test(signal) || /^\d+(?:\.\d+)?[%万亿千百十]*$/.test(text)) {
        return 'metric';
      }
      if (/active|selected|current/.test(signal) || role === 'tab') return 'state_text';
      if (isLikelyInteractive(element)) return 'clickable_text';
      return 'text';
    }

    function isUsefulVisibleTextElement(element, text, kind) {
      if (!text || text.length > 180) return false;
      if (/^[·•\-\s]+$/.test(text)) return false;
      if (kind !== 'text') return true;
      const tag = element.tagName.toLowerCase();
      if (['p', 'span', 'li', 'dt', 'dd', 'strong', 'em'].includes(tag)) return true;
      const signal = elementSignal(element);
      if (/text|title|name|label|desc|content|cell|item|option/.test(signal)) return true;
      const childrenWithText = Array.from(element.children || []).filter((child) => textOf(child)).length;
      return childrenWithText === 0;
    }

    function collectVisibleElements() {
      const selector = [
        'h1,h2,h3,h4,h5,h6,p,span,label,li,dt,dd,strong,em,small',
        'th,td,[role="heading"],[role="cell"],[role="columnheader"],[role="rowheader"],[role="alert"],[role="status"],[role="note"]',
        'input[placeholder],textarea[placeholder]',
        '[class*="title"],[class*="Title"],[class*="label"],[class*="Label"],[class*="desc"],[class*="Desc"]',
        '[class*="description"],[class*="Description"],[class*="tip"],[class*="Tip"],[class*="hint"],[class*="Hint"]',
        '[class*="empty"],[class*="Empty"],[class*="notice"],[class*="Notice"],[class*="alert"],[class*="Alert"]',
        '[class*="metric"],[class*="Metric"],[class*="stat"],[class*="Stat"],[class*="value"],[class*="Value"]',
      ].join(',');
      const seen = new Set();
      const elements = [];
      for (const element of Array.from(document.querySelectorAll(selector))) {
        if (!isRendered(element)) continue;
        if (overlay && !overlay.contains(element) && overlayCandidates.length > 0) continue;
        const text = textOf(element);
        const kind = visibleElementKind(element, text);
        if (!isUsefulVisibleTextElement(element, text, kind)) continue;
        const rect = element.getBoundingClientRect();
        const context = elementContext(element, overlay);
        const key = `${kind}|${text}|${context.region}|${context.groupRole}|${Math.round(rect.y / 24)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        elements.push({
          kind,
          text,
          tag: element.tagName.toLowerCase(),
          role: element.getAttribute('role') || '',
          selector: uniqueSelector(element),
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          inViewport: isInViewport(element),
          ...context,
        });
        if (elements.length >= 500) break;
      }
      return elements;
    }

    const activeElement = document.activeElement;
    return {
      url: location.href,
      title: document.title,
      bodyText: document.body?.innerText || '',
      activeText: activeElement ? textOf(activeElement) : '',
      hasOverlay: Boolean(overlay),
      overlayTitles: overlayCandidates.map((item) => item.title).filter(Boolean).slice(0, 5),
      breadcrumbs,
      headings,
      selectedTabs,
      formFields,
      controlPlaceholders,
      optionTexts,
      visibleElements: collectVisibleElements(),
      clickables: [...clickables, ...branchTextClickables, ...staticRoutes],
    };
  }, options.hrefDiscovery);

  const baseSnapshot = {
    ...raw,
    bodyText: normalizeText(raw.bodyText),
  };
  const runtimeContext = {
    ...context,
    bodyText: raw.bodyText || '',
    formFields: raw.formFields || [],
    controlPlaceholders: raw.controlPlaceholders || [],
    optionTexts: raw.optionTexts || [],
    visibleElements: raw.visibleElements || [],
    hasOverlay: raw.hasOverlay,
  };
  const heuristicClickables = filterAndRankClickables(
    raw.clickables,
    raw.url,
    allowedHosts,
    raw.hasOverlay,
    options,
    runtimeContext
  );
  const clickables = await rankCandidatesWithAgent(
    { ...baseSnapshot, clickables: heuristicClickables },
    heuristicClickables,
    options,
    runtimeContext
  );
  const snapshot = { ...baseSnapshot, clickables };
  const signature = buildStateSignature(snapshot);
  const functionKey = buildFunctionKey(snapshot);
  return {
    ...snapshot,
    elementCatalog: buildElementCatalog(raw, clickables, allowedHosts, options, runtimeContext),
    signature: signature.hash,
    signatureRawSize: signature.rawSize,
    functionKey,
  };
}

async function collectSnapshotWithRetry(page, allowedHosts, options, context = {}, retryOptions = {}) {
  let lastSnapshot = null;
  const attempts = retryOptions.attempts ?? 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const snapshot = await collectSnapshot(page, allowedHosts, options, context);
    lastSnapshot = snapshot;
    if (!isEmptySnapshot(snapshot)) return snapshot;
    await page.waitForTimeout(1_500 + attempt * 1_500).catch(() => {});
    if (retryOptions.reload) {
      await safeGoto(page, page.url(), options).catch(() => {});
      await waitForSpaReady(page);
      await hideTransientOverlays(page);
      await clearUnexpectedOverlays(page);
    }
  }
  return lastSnapshot;
}

function isEmptySnapshot(snapshot = {}) {
  return normalizeText(snapshot.bodyText, 200).length === 0 || Number(snapshot.clickables?.length || 0) === 0;
}

function buildElementCatalog(raw, rankedClickables, allowedHosts, options, context) {
  const safeActions = [];
  const blockedActions = [];
  const lowValueActions = [];
  const branches = [];
  const openableControls = [];
  const permissionEntries = [];
  const optionTexts = [...(raw.optionTexts || [])];
  const pageOrigin = new URL(raw.url).origin;

  for (const item of raw.clickables || []) {
    const text = normalizeText(item.text || item.ariaLabel || item.title, 120);
    if (!text) continue;
    const href = item.href ? resolveUrl(item.href, pageOrigin) : '';
    const isLink = item.tag === 'a' || item.role === 'link';
    const isStaticRoute = item.activation === 'goto';
    const isButton = item.tag === 'button' || item.role === 'button' || item.type === 'button' || item.type === 'submit';
    const isTabLike = item.role === 'tab' || item.role === 'menuitem' || item.role === 'treeitem';
    const navText = NAV_TEXT_RE.test(text);
    const decision = classifyCandidate(
      text,
      { isButton, isLink, isStaticRoute, isTabLike, navText, hasOverlay: raw.hasOverlay },
      options,
      context
    );
    const summary = {
      text,
      href,
      tag: item.tag,
      role: item.role,
      activation: item.activation,
      region: item.region || 'unknown',
      groupRole: item.groupRole || 'unknown',
      groupLabel: item.groupLabel || '',
      intent: decision.intent,
      risk: decision.risk,
      reason: decision.reason,
      inOverlay: Boolean(item.inOverlay),
    };

    if (!decision.allow && decision.risk === 'blocked') {
      blockedActions.push(summary);
      continue;
    }
    if (LOW_VALUE_TEXT_RE.test(text)) {
      lowValueActions.push(summary);
      continue;
    }
    if (decision.allow) safeActions.push(summary);
    if (decision.intent === 'permission_entry') permissionEntries.push(summary);
    if (isBranchLikeText(text, decision, context)) branches.push(summary);
    if (/请选择|选择|引用已有|更多设置|展开|收起|管理入口|查看详情|详情/.test(text)) openableControls.push(summary);
    if (isTabLike || /^(推直播间|推商品|短直双开|商品聚合页|视频号直播|专场放量|日常销售)$/.test(text)) {
      optionTexts.push(text);
    }
  }

  const rankedTexts = rankedClickables.map((item) => item.text);
  const visibleElements = dedupeVisibleElementSummaries(raw.visibleElements || [], 300);
  return {
    sections: uniqueText([...(raw.breadcrumbs || []), ...(raw.headings || [])], 60),
    selectedTabs: uniqueText(raw.selectedTabs || [], 60),
    fields: uniqueText([...(raw.formFields || []), ...(raw.controlPlaceholders || [])], 120),
    options: uniqueText(optionTexts, 120),
    visibleElements,
    visibleTexts: uniqueText(visibleElements.map((item) => item.text), 240),
    tableHeaders: uniqueText(
      visibleElements
        .filter((item) => item.kind === 'table_header')
        .map((item) => item.text),
      120
    ),
    descriptions: uniqueText(
      visibleElements
        .filter((item) => item.kind === 'description' || item.kind === 'notice')
        .map((item) => item.text),
      120
    ),
    emptyStates: uniqueText(
      visibleElements
        .filter((item) => item.kind === 'empty_state')
        .map((item) => item.text),
      80
    ),
    metrics: uniqueText(
      visibleElements
        .filter((item) => item.kind === 'metric')
        .map((item) => item.text),
      120
    ),
    branches: dedupeActionSummaries(branches, 60),
    openableControls: dedupeActionSummaries(openableControls, 60),
    permissionEntries: dedupeActionSummaries(permissionEntries, 40),
    blockedActions: dedupeActionSummaries(blockedActions, 80),
    lowValueActions: dedupeActionSummaries(lowValueActions, 40),
    regions: buildRegionSummary(raw.clickables || []),
    rankedCandidateTexts: uniqueText(rankedTexts, 80),
  };
}

function dedupeVisibleElementSummaries(elements, maxItems = 300) {
  const seen = new Set();
  const result = [];
  for (const item of elements || []) {
    const text = normalizeText(item.text, 180);
    if (!text) continue;
    const summary = {
      kind: item.kind || 'text',
      text,
      tag: item.tag || '',
      role: item.role || '',
      region: item.region || 'unknown',
      groupRole: item.groupRole || 'unknown',
      groupLabel: normalizeText(item.groupLabel || '', 80),
      inViewport: Boolean(item.inViewport),
      rect: item.rect || null,
    };
    const key = `${summary.kind}|${summary.text}|${summary.region}|${summary.groupRole}|${summary.groupLabel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(summary);
    if (result.length >= maxItems) break;
  }
  return result;
}

function dedupeActionSummaries(actions, maxItems = 80) {
  const seen = new Set();
  const result = [];
  for (const action of actions || []) {
    const key = `${action.text}|${action.href || ''}|${action.intent || ''}`;
    if (!action.text || seen.has(key)) continue;
    seen.add(key);
    result.push(action);
    if (result.length >= maxItems) break;
  }
  return result;
}

function buildRegionSummary(items, maxItems = 80) {
  const groups = new Map();
  for (const item of items || []) {
    const text = normalizeText(item.text || item.ariaLabel || item.title, 80);
    if (!text) continue;
    const region = item.region || 'unknown';
    const groupRole = item.groupRole || 'unknown';
    const groupLabel = normalizeText(item.groupLabel || '', 80);
    const key = `${region}|${groupRole}|${groupLabel}`;
    const current = groups.get(key) || {
      region,
      groupRole,
      groupLabel,
      count: 0,
      examples: [],
    };
    current.count += 1;
    if (current.examples.length < 8 && !current.examples.includes(text)) current.examples.push(text);
    groups.set(key, current);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || a.region.localeCompare(b.region, 'zh-CN'))
    .slice(0, maxItems);
}

function isBranchLikeText(text, decision, context) {
  if (decision.intent === 'tab') return true;
  if (context.inCreateFlow && /推直播间|推商品|短直双开|商品聚合页|视频号直播|专场放量|日常销售|项目设置|智能创意设置/.test(text)) {
    return true;
  }
  return /^(推直播间|推商品|短直双开|项目|创意|计划|广告|报表|资产|工具|财务)$/.test(text);
}

function filterAndRankClickables(items, pageUrl, allowedHosts, hasOverlay, options, context) {
  const pageOrigin = new URL(pageUrl).origin;
  const seen = new Set();
  const scored = [];

  for (const item of items) {
    const text = normalizeText(item.text || item.ariaLabel || item.title, 120);
    const href = item.href ? resolveUrl(item.href, pageOrigin) : '';
    const key = `${item.selector}|${text}|${href}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (!text) continue;
    if (/^\d+$/.test(text)) continue;
    if (LOW_VALUE_TEXT_RE.test(text)) continue;
    if (href && !isSafeHref(href, allowedHosts)) continue;

    const tag = item.tag;
    const role = item.role;
    const isLink = tag === 'a' || role === 'link';
    const isStaticRoute = item.activation === 'goto';
    const isButton = tag === 'button' || role === 'button' || item.type === 'button' || item.type === 'submit';
    const isTabLike = role === 'tab' || role === 'menuitem' || role === 'treeitem';
    const navText = NAV_TEXT_RE.test(text);
    const decision = classifyCandidate(
      text,
      { isButton, isLink, isStaticRoute, isTabLike, navText, hasOverlay },
      options,
      context
    );
    if (!decision.allow) continue;

    const isConfigOption = decision.intent === 'config_option';
    const isFilterControl = decision.intent === 'filter_control';
    if (isButton && !navText && !hasOverlay && !isStaticRoute && !isConfigOption && !isFilterControl) continue;
    if (!isLink && !isButton && !isTabLike && !navText && !isStaticRoute && !isConfigOption && !isFilterControl) {
      continue;
    }

    let score = 0;
    if (isTabLike) score += 45;
    if (isLink) score += 30;
    if (isStaticRoute) score += 22;
    if (isButton) score += 18;
    if (navText) score += 35;
    if (href && isSameAllowedHost(href, allowedHosts)) score += 18;
    if (/管理|设置|资产|工具|组件|素材|创意|定向|人群|营销|商品|直播|视频|表单|线索/.test(text)) {
      score += 25;
    }
    if (/使用\s*AIM|AIM\+?\s*智能投放|立即体验|进入.*工具|开始.*探索/.test(text)) score += 45;
    if (isConfigOption) score += 42;
    if (isFilterControl) score += 38;
    if (isPrimaryCreateBranchText(text)) score += 90;
    if (/首页|概览|返回|上一步|下一步/.test(text)) score -= 12;
    if (decision.intent === 'create_entry') score += 10;
    if (decision.risk !== 'safe') score -= 5;
    if (text.length > 24 && /支持|将|自动|实时|，|\s/.test(text)) score -= 40;
    if (text.length > 48) score -= 10;
    if (item.rect.y < 96) score -= 3;
    if (context.pathLabels?.length > 0 && isGlobalTopNavText(text)) score -= 80;
    if (item.region === 'global_nav') score -= context.pathLabels?.length > 0 ? 70 : 18;
    if (item.region === 'side_nav') score -= context.pathLabels?.length > 0 ? 34 : 6;
    if (item.region === 'main_content') score += 18;
    if (item.region === 'overlay') score += 16;
    if (item.groupRole === 'card' || item.groupRole === 'table_row') score += 12;
    if (item.groupRole === 'form_group' && (context.inCreateFlow || isConfigOption)) score += 18;
    if (item.groupRole === 'nav_group' && context.pathLabels?.length > 0) score -= 12;
    if (href && (context.knownUrls || []).includes(canonicalizeUrl(href))) score -= 60;

    const semantic = inferCandidateSemantics(text, decision, {
      isButton,
      isLink,
      isStaticRoute,
      isTabLike,
      hasOverlay,
      inCreateFlow: context.inCreateFlow,
    });

    scored.push({
      ...item,
      text,
      href,
      score,
      intent: decision.intent,
      risk: decision.risk,
      decisionReason: decision.reason,
      edgeType: semantic.edgeType,
      nodeRole: semantic.nodeRole,
      promoteToChild: semantic.promoteToChild,
    });
  }

  return scored.sort((a, b) => b.score - a.score).map((item, index) => ({ ...item, rank: index + 1 }));
}

function classifyCandidate(text, traits, options, context) {
  if (
    HARD_DANGEROUS_TEXT_RE.test(text) &&
    shouldTreatAsTerminalMutation(text, traits) &&
    !isSafeFilterControlText(text, traits)
  ) {
    return {
      allow: false,
      intent: 'hard_dangerous_action',
      risk: 'blocked',
      reason: 'hard dangerous action text',
    };
  }

  if (PERMISSION_ENTRY_TEXT_RE.test(text) && shouldTreatAsPermissionBoundary(text)) {
    return {
      allow: false,
      intent: 'permission_entry',
      risk: 'permission_boundary',
      reason: 'permission/authorization flow boundary; record the entry but do not click by default',
    };
  }

  if (isDescriptiveFeatureCardText(text, traits)) {
    return {
      allow: true,
      intent: 'navigation',
      risk: 'safe',
      reason: 'descriptive feature card or tool entry',
    };
  }

  if (PERMISSION_ENTRY_TEXT_RE.test(text)) {
    return {
      allow: false,
      intent: 'permission_entry',
      risk: 'permission_boundary',
      reason: 'permission/authorization flow boundary; record the entry but do not click by default',
    };
  }

  if (isSafeFilterControlText(text, traits)) {
    return {
      allow: true,
      intent: 'filter_control',
      risk: 'safe',
      reason: 'safe filter/dropdown control',
    };
  }

  if (isSafeStatusOrMetricText(text)) {
    return {
      allow: false,
      intent: 'filter',
      risk: 'low_value',
      reason: 'status/filter/metric text, not a terminal mutation action',
    };
  }

  if (FINAL_MUTATION_TEXT_RE.test(text) && shouldTreatAsTerminalMutation(text, traits)) {
    if (shouldAllowRuntimeWriteProbe(text, traits, options, context)) {
      return {
        allow: true,
        intent: 'write_probe',
        risk: 'runtime_probe',
        reason: 'soft write action allowed only as clean-state runtime probe with request guard',
      };
    }
    return {
      allow: false,
      intent: 'mutation',
      risk: 'blocked',
      reason: 'terminal mutation text',
    };
  }

  const createEntry = CREATE_ENTRY_TEXT_RE.test(text) && shouldTreatAsCreateEntry(text);
  if (createEntry) {
    if (options.profile !== 'dry-create') {
      return {
        allow: false,
        intent: 'create_entry',
        risk: 'blocked',
        reason: 'create entry disabled in safe profile',
      };
    }
    if (context.inCreateFlow || traits.hasOverlay) {
      if (shouldAllowRuntimeWriteProbe(text, traits, options, context)) {
        return {
          allow: true,
          intent: 'write_probe',
          risk: 'runtime_probe',
          reason: 'create/add action inside form allowed only as guarded runtime probe',
        };
      }
      return {
        allow: false,
        intent: 'create_or_add_inside_form',
        risk: 'blocked',
        reason: 'create/add action inside a form or overlay',
      };
    }
    return {
      allow: true,
      intent: 'create_entry',
      risk: 'dry_create_entry',
      reason: 'allowed only to inspect the first create-flow states',
    };
  }

  if (
    DANGEROUS_TEXT_RE.test(text) &&
    shouldTreatAsTerminalMutation(text, traits) &&
    !isSafeFilterControlText(text, traits)
  ) {
    if (shouldAllowRuntimeWriteProbe(text, traits, options, context)) {
      return {
        allow: true,
        intent: 'write_probe',
        risk: 'runtime_probe',
        reason: 'soft dangerous-looking action allowed only as guarded runtime probe',
      };
    }
    return {
      allow: false,
      intent: 'dangerous_action',
      risk: 'blocked',
      reason: 'dangerous action text',
    };
  }

  if (context.inCreateFlow && isCreateFlowConfigOption(text)) {
    return {
      allow: true,
      intent: 'config_option',
      risk: 'safe',
      reason: 'safe draft configuration option inside create flow',
    };
  }

  if (context.inCreateFlow && /(支付|账户|授权)/.test(text)) {
    return {
      allow: false,
      intent: 'create_flow_sensitive_setting',
      risk: 'blocked',
      reason: 'sensitive setting inside create flow',
    };
  }

  if (traits.isTabLike) return { allow: true, intent: 'tab', risk: 'safe', reason: 'tab-like navigation' };
  if (traits.navText) return { allow: true, intent: 'navigation', risk: 'safe', reason: 'navigation-like text' };
  if (traits.isStaticRoute) return { allow: true, intent: 'href_route', risk: 'safe', reason: 'safe internal route' };
  if (traits.isLink) return { allow: true, intent: 'link', risk: 'safe', reason: 'safe internal link' };
  if (traits.isButton && traits.hasOverlay) {
    return { allow: true, intent: 'overlay_option', risk: 'safe', reason: 'non-terminal overlay control' };
  }

  return { allow: false, intent: 'low_value', risk: 'low_value', reason: 'not navigation-like' };
}

function isGlobalTopNavText(text) {
  return /^(概览|智能投放|AIM\+?\s*智能投放|竞价推广|品牌推广|报表|财务|资产|工具)$/.test(text);
}

function isSafeFilterControlText(text, traits = {}) {
  if (!traits.isButton && !traits.isTabLike && !traits.isLink && !traits.isStaticRoute) return false;
  return /^(操作状态|投放状态|计划状态|广告状态|创意状态|创建日期|修改日期|所属账户|账户资产|目标|转化目标|投放目标|优化目标|出价目标)\s*[:：]/.test(
    text
  );
}

function isSafeStatusOrMetricText(text) {
  return (
    /^(下单和\d+小时退款率|24小时下单|下单数?|支付ROI|点击率|转化率|消耗|曝光|点击)\s*[:：]/.test(text) ||
    /^所属账户[:：]\s*请选择/.test(text) ||
    /^创建日期[:：]\s*\d{4}-\d{2}-\d{2}/.test(text)
  );
}

function isDescriptiveFeatureCardText(text, traits) {
  if (text.length < 18) return false;
  if (!traits.isLink && !traits.isStaticRoute && !traits.navText) return false;
  if (/^(提交|保存|确认|确定|删除|移除|清空|支付|充值|授权|绑定|解绑|发布|暂停|启用|关闭|开始投放|立即投放|下单|付款|购买|开通)/.test(text)) {
    return false;
  }
  return /工具|管理|中心|助手|平台|推广页|落地页|组件|素材|资产|查看|支持|进行|用于|应用于|一站式|快速复用/.test(text);
}

function shouldTreatAsPermissionBoundary(text) {
  return text.length <= 36 || /^(微信生态账户授权|视频号授权|账户授权|授权管理)/.test(text);
}

function shouldTreatAsCreateEntry(text) {
  return text.length <= 24 || /^(新建|创建|添加|新增)/.test(text);
}

function shouldTreatAsTerminalMutation(text, traits) {
  if (text.length <= 24) return true;
  if (traits.isButton && !traits.isLink && !traits.isStaticRoute) return true;
  return /^(提交|保存|确认|确定|删除|移除|清空|支付|充值|授权|绑定|解绑|发布|暂停|启用|关闭|开始投放|立即投放|下单|付款|购买|开通)/.test(text);
}

function shouldAllowRuntimeWriteProbe(text, traits, options, context = {}) {
  if (options.writeActionPolicy !== 'probe-clean') return false;
  if (!SOFT_WRITE_TEXT_RE.test(text)) return false;
  if (HARD_DANGEROUS_TEXT_RE.test(text)) return false;
  if (PERMISSION_ENTRY_TEXT_RE.test(text)) return false;
  if (!traits.isButton && !traits.hasOverlay && !/^(提交|保存|确认|确定|完成|下一步|继续)$/.test(text)) {
    return false;
  }
  return stateLooksIncompleteForWriteProbe(context);
}

function stateLooksIncompleteForWriteProbe(context = {}) {
  const text = normalizeText(
    [
      context.bodyText || '',
      ...(context.formFields || []),
      ...(context.controlPlaceholders || []),
      ...(context.optionTexts || []),
    ].join(' '),
    8_000
  );
  if (!text) return false;
  if (/已完成所有内容设置|可进行跑量|设置完成|提交成功|保存成功|创建成功|发布成功/.test(text)) {
    return false;
  }
  return /请选择|请先|请输入|不能为空|必填|未选择|未开启|需添加|暂无|为空|选择.{0,12}后|请上传|缺少|补充/.test(text);
}

function isCreateFlowConfigOption(text) {
  return /^(推直播间|推商品|短直双开|商品聚合页|视频号直播|专场放量|日常销售|不限|指定日预算|智能定向|自定义|项目设置|智能创意设置|开启|关闭|是|否)$/.test(text);
}

function isPrimaryCreateBranchText(text) {
  return /^(推直播间|推商品|短直双开)$/.test(text);
}

function inferCandidateSemantics(text, decision, traits) {
  if (decision.intent === 'write_probe' || decision.risk === 'runtime_probe') {
    return { edgeType: 'write_probe', nodeRole: 'validation_boundary', promoteToChild: false };
  }
  if (decision.intent === 'create_entry' || decision.risk === 'dry_create_entry') {
    return { edgeType: 'enter_wizard', nodeRole: 'wizard_entry', promoteToChild: true };
  }
  if (traits.hasOverlay || traits.inOverlay) {
    if (/选择|请选择|引用已有/.test(text)) {
      return { edgeType: 'open_picker', nodeRole: 'picker', promoteToChild: true };
    }
    return { edgeType: 'open_modal', nodeRole: 'modal', promoteToChild: true };
  }
  if (/请选择|选择|引用已有/.test(text)) {
    return { edgeType: 'open_picker', nodeRole: 'picker', promoteToChild: true };
  }
  if (decision.intent === 'permission_entry') {
    return { edgeType: 'permission_boundary', nodeRole: 'permission_entry', promoteToChild: false };
  }
  if (/更多设置|展开|收起/.test(text)) {
    return { edgeType: 'expand_section', nodeRole: 'setting_panel', promoteToChild: true };
  }
  if (/下一步|继续|上一步|返回/.test(text)) {
    return { edgeType: 'advance_step', nodeRole: 'wizard_step', promoteToChild: true };
  }
  if (traits.isTabLike || decision.intent === 'tab') {
    const edgeType = traits.inCreateFlow ? 'select_branch' : 'select_tab';
    const nodeRole = traits.inCreateFlow ? 'wizard_branch' : 'page';
    return { edgeType, nodeRole, promoteToChild: true };
  }
  if (traits.inCreateFlow && /推直播间|推商品|短直双开|商品聚合页|视频号直播|专场放量|日常销售|项目设置|智能创意设置/.test(text)) {
    return { edgeType: 'select_branch', nodeRole: 'wizard_branch', promoteToChild: true };
  }
  if (decision.intent === 'filter') {
    return { edgeType: 'filter', nodeRole: 'page', promoteToChild: false };
  }
  if (decision.intent === 'config_option') {
    return { edgeType: 'select_branch', nodeRole: traits.inCreateFlow ? 'wizard_branch' : 'setting_panel', promoteToChild: true };
  }
  if (traits.isStaticRoute || traits.isLink || decision.intent === 'href_route' || decision.intent === 'link') {
    return { edgeType: 'navigate', nodeRole: 'page', promoteToChild: true };
  }
  if (decision.intent === 'navigation') {
    return { edgeType: 'navigate', nodeRole: 'page', promoteToChild: true };
  }
  return { edgeType: 'unknown', nodeRole: 'unknown', promoteToChild: true };
}

function resolveUrl(href, origin) {
  try {
    return new URL(href, origin).toString();
  } catch {
    return href;
  }
}

function isSafeHref(href, allowedHosts) {
  if (/^(javascript|mailto|tel|data):/i.test(href)) return false;
  return isSameAllowedHost(href, allowedHosts);
}

function summarizeCandidate(candidate) {
  return {
    rank: candidate.rank,
    text: candidate.text,
    tag: candidate.tag,
    role: candidate.role,
    href: candidate.href,
    selector: candidate.selector,
    rect: candidate.rect,
    source: candidate.source,
    activation: candidate.activation,
    score: candidate.score,
    inOverlay: candidate.inOverlay,
    inViewport: candidate.inViewport,
    region: candidate.region,
    groupRole: candidate.groupRole,
    groupLabel: candidate.groupLabel,
    intent: candidate.intent,
    risk: candidate.risk,
    decisionReason: candidate.decisionReason,
    heuristicScore: candidate.heuristicScore,
    agentDecision: candidate.agentDecision,
    agentValue: candidate.agentValue,
    agentIntent: candidate.agentIntent,
    agentRisk: candidate.agentRisk,
    agentEdgeType: candidate.agentEdgeType,
    agentNodeRole: candidate.agentNodeRole,
    agentPromoteToChild: candidate.agentPromoteToChild,
    agentReason: candidate.agentReason,
    edgeType: candidate.agentEdgeType || candidate.edgeType,
    nodeRole: candidate.agentNodeRole || candidate.nodeRole,
    promoteToChild:
      typeof candidate.agentPromoteToChild === 'boolean' ? candidate.agentPromoteToChild : candidate.promoteToChild,
  };
}

function makeNode(id, depth, snapshot, actionPath, viaEdge = null, context = {}) {
  const semantic = buildNodeSemantic(snapshot, actionPath, viaEdge, context);
  return {
    id,
    depth,
    url: snapshot.url,
    canonicalUrl: canonicalizeUrl(snapshot.url),
    title: snapshot.title,
    nodeType: semantic.nodeType,
    semanticPath: semantic.semanticPath,
    pageContext: semantic.pageContext,
    signature: snapshot.signature,
    signatureRawSize: snapshot.signatureRawSize,
    hasOverlay: snapshot.hasOverlay,
    overlayTitles: snapshot.overlayTitles,
    breadcrumbs: snapshot.breadcrumbs,
    headings: snapshot.headings,
    selectedTabs: snapshot.selectedTabs,
    formFields: snapshot.formFields || [],
    controlPlaceholders: snapshot.controlPlaceholders || [],
    optionTexts: snapshot.optionTexts || [],
    activeText: snapshot.activeText,
    inCreateFlow: Boolean(context.inCreateFlow),
    createFlowDepth: context.createFlowDepth || 0,
    bodyTextPreview: normalizeText(snapshot.bodyText, 1_200),
    clickableCount: snapshot.clickables.length,
    clickables: snapshot.clickables.map(summarizeCandidate),
    elementCatalog: snapshot.elementCatalog,
    blockedEdges: buildBlockedEdges(snapshot.elementCatalog),
    actionPath: actionPath.map(summarizeCandidate),
    functionKey: snapshot.functionKey,
    pathDoc: buildPathDoc(snapshot, actionPath, context),
    aliasPaths: [],
    viaEdge,
  };
}

function buildNodeSemantic(snapshot, actionPath, viaEdge, context) {
  const semanticPath = buildSemanticPath(snapshot, actionPath, context);
  const lastAction = actionPath[actionPath.length - 1] || null;
  const actionNodeRole = viaEdge?.nodeRole || lastAction?.agentNodeRole || lastAction?.nodeRole;
  let nodeType = 'page_state';
  if (semanticPath.length === 0) nodeType = 'root';
  else if (snapshot.hasOverlay) nodeType = /选择|请选择|引用已有/.test(snapshot.overlayTitles?.join(' ') || '') ? 'picker_state' : 'modal_state';
  else if (context.inCreateFlow) nodeType = actionNodeRole && actionNodeRole !== 'unknown' ? actionNodeRole : 'wizard_state';
  else if (actionNodeRole && actionNodeRole !== 'unknown') nodeType = actionNodeRole;

  return {
    nodeType,
    semanticPath,
    pageContext: {
      pathText: semanticPath.join(' > '),
      topNav: semanticPath[0] || null,
      page: inferCurrentPageLabel(snapshot, semanticPath),
      wizard: context.inCreateFlow ? inferCreateFlowLabel(actionPath) : null,
      branch: context.inCreateFlow ? inferBranchLabel(actionPath, snapshot) : null,
      step: inferStepLabel(snapshot),
      modal: snapshot.hasOverlay ? snapshot.overlayTitles?.[0] || null : null,
    },
  };
}

function buildSemanticPath(snapshot, actionPath, context) {
  const labels = actionPath.map((action) => cleanLabel(action.text)).filter(Boolean);
  if (labels.length > 0) return labels;
  const fallback = uniqueText([...(snapshot.breadcrumbs || []), ...(snapshot.headings || [])], 4, 48);
  return context.inCreateFlow ? ['创建流程', ...fallback] : fallback;
}

function inferCurrentPageLabel(snapshot, semanticPath) {
  const breadcrumb = (snapshot.breadcrumbs || []).map(cleanLabel).filter(Boolean).at(-1);
  const heading = (snapshot.headings || []).map(cleanLabel).filter(Boolean)[0];
  return breadcrumb || semanticPath.at(-1) || heading || cleanLabel(snapshot.title) || null;
}

function inferCreateFlowLabel(actionPath) {
  const createAction = actionPath.find((action) => action.risk === 'dry_create_entry' || action.intent === 'create_entry');
  return createAction ? cleanLabel(createAction.text) : '创建流程';
}

function inferBranchLabel(actionPath, snapshot) {
  const branchAction = [...actionPath]
    .reverse()
    .find((action) => /select_branch|select_tab/.test(action.agentEdgeType || action.edgeType || ''));
  if (branchAction) return cleanLabel(branchAction.text);
  const selected = (snapshot.selectedTabs || []).map(cleanLabel).filter(Boolean);
  return selected.find((item) => /推直播间|推商品|短直双开|项目设置|智能创意设置/.test(item)) || null;
}

function inferStepLabel(snapshot) {
  const selected = (snapshot.selectedTabs || []).map(cleanLabel).filter(Boolean);
  const step = selected.find((item) => /项目设置|智能创意设置|广告设置|创意设置|计划设置|单元设置/.test(item));
  if (step) return step;
  return (snapshot.headings || []).map(cleanLabel).filter(Boolean).find((item) => /设置|管理|详情|列表|概览/.test(item)) || null;
}

function buildBlockedEdges(elementCatalog) {
  const blockedLikeActions = [
    ...(elementCatalog?.blockedActions || []),
    ...(elementCatalog?.permissionEntries || []).map((action) => ({
      ...action,
      intent: 'permission_entry',
      risk: 'permission_boundary',
      reason: action.reason || 'permission/authorization flow boundary',
    })),
  ];
  return blockedLikeActions
    .filter((action) =>
      /permission|授权|terminal|dangerous|mutation|create|blocked|unsafe/.test(
        action.intent || action.reason || action.risk || action.text || ''
      )
    )
    .map((action) => ({
      action,
      edgeType: /permission|授权/.test(action.intent || action.risk || action.text || '')
        ? 'permission_boundary'
        : /提交|保存|发布|投放|完成|创建创意|创建广告|创建计划|创建项目|立即创建|立即提交/.test(action.text)
          ? 'blocked_terminal_write'
          : 'blocked_action',
      to_node: null,
      status: 'blocked_by_safety_gate',
    }));
}

async function gotoRootAndReplay(page, startUrl, actionPath, options, replayOptions = {}) {
  const timeoutMs = actionPath.length === 0 ? options.initialNavigationTimeoutMs : options.navigationTimeoutMs;
  await safeGoto(page, startUrl, options, 0, timeoutMs);
  await waitForSpaReady(page);
  await hideTransientOverlays(page);
  await clearUnexpectedOverlays(page);
  for (let index = 0; index < actionPath.length; index += 1) {
    const action = actionPath[index];
    const isLastReplayAction = index === actionPath.length - 1;
    await clickCandidate(page, action, options);
    await waitForSpaReady(page);
    await hideTransientOverlays(page);
    if (!replayOptions.preserveOverlays || !isLastReplayAction) await clearUnexpectedOverlays(page);
  }
}

async function clickCandidate(page, candidate, options) {
  const canOpenHref =
    candidate.href &&
    isSafeHref(candidate.href, options.sameHosts) &&
    (candidate.activation === 'goto' ||
      (options.preferHrefGoto && candidate.tag === 'a' && !candidate.inOverlay && candidate.intent !== 'tab'));

  if (canOpenHref) {
    await safeGoto(page, candidate.href, options);
    return;
  }

  let locator = null;
  try {
    locator = await resolveLocator(page, candidate);
  } catch (error) {
    if (canUseCoordinateFallback(candidate)) {
      await clickCandidateByCoordinate(page, candidate);
      return;
    }
    throw error;
  }
  await locator.scrollIntoViewIfNeeded({ timeout: options.clickTimeoutMs }).catch(() => {});
  await locator.evaluate((element) => {
    if (element instanceof HTMLAnchorElement) element.target = '_self';
  }).catch(() => {});
  try {
    await locator.click({ timeout: options.clickTimeoutMs });
  } catch (error) {
    if (canUseCoordinateFallback(candidate)) {
      await clickCandidateByCoordinate(page, candidate);
      return;
    }
    throw error;
  }
}

function canUseCoordinateFallback(candidate = {}) {
  if (!candidate.rect) return false;
  if (candidate.risk && candidate.risk !== 'safe') return false;
  return (
    candidate.intent === 'filter_control' ||
    candidate.intent === 'config_option' ||
    candidate.edgeType === 'open_picker' ||
    candidate.edgeType === 'select_branch' ||
    candidate.edgeType === 'expand_section'
  );
}

async function clickCandidateByCoordinate(page, candidate) {
  const rect = candidate.rect || {};
  const x = Math.round(Number(rect.x) + Number(rect.width || 0) / 2);
  const y = Math.round(Number(rect.y) + Number(rect.height || 0) / 2);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`无法重新定位候选元素: ${candidate.text || candidate.selector}`);
  }
  await page.mouse.click(x, y);
}

async function safeGoto(page, url, options, attempt = 0, timeoutMs = options.navigationTimeoutMs) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await recoverFromAuthRedirect(page, url, options, timeoutMs);
  } catch (error) {
    if (/Timeout/i.test(error.message || '') && (await pageLooksCommitted(page))) {
      console.warn(`  ! navigation timeout tolerated after commit: ${url}`);
      await recoverFromAuthRedirect(page, url, options, timeoutMs);
      return;
    }
    const retryable =
      attempt < options.navigationRetries &&
      /ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_TIMED_OUT|Timeout|chrome-error|interrupted by another navigation/i.test(
        error.message || ''
      );
    if (!retryable) throw error;
    await page.waitForTimeout(1_000 + attempt * 1_500).catch(() => {});
    await safeGoto(page, url, options, attempt + 1, timeoutMs);
  }
}

async function recoverFromAuthRedirect(page, targetUrl, options, timeoutMs) {
  const attempts = Math.max(1, options.navigationRetries + 1);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const currentUrl = page.url();
    if (!isAuthRedirectUrl(currentUrl)) return;

    console.warn(`  ! auth redirect detected, waiting for SSO return: ${currentUrl}`);
    const waitMs = Math.min(30_000, Math.max(8_000, Math.floor(timeoutMs / 3)));
    await page
      .waitForURL((url) => {
        const href = typeof url === 'string' ? url : url.href;
        return !isAuthRedirectUrl(href) && isSameAllowedHost(href, options.sameHosts);
      }, { timeout: waitMs })
      .catch(() => {});
    await waitForSpaReady(page).catch(() => {});
    if (!isAuthRedirectUrl(page.url())) return;

    if (attempt < attempts - 1) {
      await page.waitForTimeout(1_000 + attempt * 1_500).catch(() => {});
      try {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      } catch (error) {
        if (!/Timeout/i.test(error.message || '') || !(await pageLooksCommitted(page))) throw error;
      }
    }
  }

  if (isAuthRedirectUrl(page.url())) {
    throw new Error(`stuck on auth redirect: ${page.url()}`);
  }
}

function isAuthRedirectUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return (
      url.hostname === 'sso.e.qq.com' ||
      /\/login\//.test(url.pathname) ||
      /\/ap\/sso\/check_ticket/.test(url.pathname)
    );
  } catch {
    return /sso\.e\.qq\.com|\/login\/|\/ap\/sso\/check_ticket/.test(String(rawUrl || ''));
  }
}

async function pageLooksCommitted(page) {
  try {
    const currentUrl = page.url();
    if (!currentUrl || /^chrome-error:/.test(currentUrl)) return false;
    return await page.evaluate(() => {
      const body = document.body;
      return Boolean(
        location.href &&
          !location.href.startsWith('chrome-error:') &&
          (document.readyState === 'interactive' ||
            document.readyState === 'complete' ||
            document.title ||
            (body && body.innerHTML.length > 200))
      );
    });
  } catch {
    return false;
  }
}

function isRuntimeWriteProbeCandidate(candidate = {}) {
  return (
    candidate.risk === 'runtime_probe' ||
    candidate.agentRisk === 'runtime_probe' ||
    candidate.intent === 'write_probe' ||
    candidate.agentIntent === 'write_probe' ||
    candidate.edgeType === 'write_probe' ||
    candidate.agentEdgeType === 'write_probe'
  );
}

function isCloseOrCancelAction(candidate = {}) {
  const text = normalizeText(candidate.text || candidate.ariaLabel || candidate.title, 80);
  const className = normalizeText(candidate.className || '', 120);
  return /^(Close|关闭|取消|×|x)$/i.test(text) || /(?:^|\s)(close|cancel)(?:\s|$)/i.test(className);
}

async function runCandidateActionWithGuard(page, candidate, options, actionFn) {
  if (!isRuntimeWriteProbeCandidate(candidate)) {
    await actionFn();
    return {
      enabled: false,
      blockedRequests: [],
      observedWriteRequests: [],
      validationMessages: [],
      successSignals: [],
    };
  }

  const result = {
    enabled: true,
    blockedRequests: [],
    observedWriteRequests: [],
    ignoredWriteRequests: [],
    validationMessages: [],
    successSignals: [],
  };

  const handler = async (route) => {
    const request = route.request();
    const method = request.method().toUpperCase();
    if (isWriteRequestMethod(method)) {
      const compact = compactRequestForGuard(request);
      result.observedWriteRequests.push(compact);
      if (isIgnorableWriteRequest(request)) {
        result.ignoredWriteRequests.push(compact);
        await route.continue().catch(() => {});
        return;
      }
      result.blockedRequests.push(compact);
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    await route.continue().catch(() => {});
  };

  await page.route('**/*', handler);
  try {
    await actionFn();
    await page.waitForTimeout(900).catch(() => {});
  } catch (error) {
    result.actionError = error.message;
    if (result.blockedRequests.length === 0) throw error;
  } finally {
    await page.unroute('**/*', handler).catch(() => {});
  }

  result.validationMessages = await collectValidationMessages(page);
  result.successSignals = await collectSuccessSignals(page);
  return result;
}

function isWriteRequestMethod(method) {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
}

function isIgnorableWriteRequest(request) {
  const url = request.url().toLowerCase();
  const postData = (request.postData() || '').toLowerCase();
  if (
    /(?:monitor|batchreport|report|beacon|log|logger|trace|metric|metrics|performance|perf|rum|collect|analytics|heartbeat|ping)/.test(
      url
    )
  ) {
    return true;
  }
  if (request.resourceType() === 'beacon') return true;
  if (/("rate"|"version"|"order"|"duration"|"timing"|"trace"|performance|breadcrumb|metric)/.test(postData)) {
    return true;
  }
  return false;
}

function compactRequestForGuard(request) {
  const url = request.url();
  const postData = request.postData() || '';
  return {
    method: request.method(),
    url: normalizeText(url, 240),
    resourceType: request.resourceType(),
    postDataHash: postData ? shortHash(postData) : '',
    postDataPreview: normalizeText(redactRequestBody(postData), 180),
  };
}

function redactRequestBody(value) {
  return String(value || '')
    .replace(/(api[_-]?key|access[_-]?token|token|secret|password|passwd|authorization)["'=:\s]+[^&",}\s]+/gi, '$1=<redacted>')
    .replace(/\d{6,}/g, '<num>');
}

async function collectValidationMessages(page) {
  return page
    .evaluate(() => {
      function textOf(element) {
        return (element.innerText || element.textContent || element.getAttribute('aria-label') || '')
          .replace(/\s+/g, ' ')
          .trim();
      }
      function isVisible(element) {
        if (!element || !(element instanceof Element)) return false;
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 2 && rect.height > 2;
      }

      const selectors = [
        '[aria-invalid="true"]',
        '.ant-form-item-explain-error',
        '.semi-form-field-error-message',
        '.spaui-form-error',
        '.form-error',
        '.error',
        '.has-error',
        '[class*="error"]',
        '[class*="invalid"]',
        '[role="alert"]',
        '.toast',
        '.message',
        '.notice',
      ];
      const candidates = Array.from(document.querySelectorAll(selectors.join(',')))
        .filter(isVisible)
        .map(textOf)
        .filter(Boolean);

      const bodyText = document.body?.innerText || '';
      const inlineMatches = Array.from(
        bodyText.matchAll(/.{0,18}(请选择|请先|请输入|不能为空|必填|未选择|未开启|需添加|请上传|缺少|补充|校验失败|格式不正确).{0,28}/g)
      ).map((match) => match[0].replace(/\s+/g, ' ').trim());

      return [...new Set([...candidates, ...inlineMatches])].slice(0, 20);
    })
    .catch(() => []);
}

async function collectSuccessSignals(page) {
  return page
    .evaluate(() => {
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      const matches = Array.from(
        text.matchAll(/.{0,18}(提交成功|保存成功|创建成功|发布成功|操作成功|已创建|已保存|已提交|成功创建|成功保存).{0,28}/g)
      ).map((match) => match[0].trim());
      return [...new Set(matches)].slice(0, 10);
    })
    .catch(() => []);
}

async function resolveLocator(page, candidate) {
  const selectors = [candidate.selector].filter(Boolean);
  if (candidate.href) {
    const href = candidate.href.replace(/["\\]/g, '\\$&');
    selectors.push(`a[href="${href}"]`);
  }

  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) return locator;
  }

  if (candidate.role && candidate.text) {
    const locator = page.getByRole(candidate.role, { name: candidate.text, exact: true }).first();
    if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) return locator;
  }

  if (candidate.text) {
    const locator = page.getByText(candidate.text, { exact: true }).first();
    if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) return locator;

    const fuzzyLocator = await findNearestTextLocator(page, candidate);
    if (fuzzyLocator) return fuzzyLocator;
  }

  throw new Error(`无法重新定位候选元素: ${candidate.text || candidate.selector}`);
}

async function findNearestTextLocator(page, candidate) {
  const text = normalizeText(candidate.text, 120);
  if (!text) return null;
  const selector = [
    'button',
    'a',
    'label',
    'li',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="radio"]',
    '[role="checkbox"]',
    'div',
    'span',
  ].join(',');
  const candidates = page.locator(selector).filter({ hasText: text });
  const count = Math.min(await candidates.count().catch(() => 0), 80);
  let best = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let index = 0; index < count; index += 1) {
    const locator = candidates.nth(index);
    if (!(await locator.isVisible().catch(() => false))) continue;
    const info = await locator
      .evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const text = (element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
        return {
          text,
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        };
      })
      .catch(() => null);
    if (!info?.text) continue;
    const exactBonus = info.text === text ? -500 : 0;
    const lengthPenalty = Math.max(0, info.text.length - text.length);
    const distance = candidate.rect ? rectDistance(candidate.rect, info.rect) : 0;
    const score = distance + lengthPenalty * 4 + exactBonus;
    if (score < bestScore) {
      bestScore = score;
      best = locator;
    }
  }

  return best;
}

function rectDistance(a = {}, b = {}) {
  const ax = Number(a.x) + Number(a.width || 0) / 2;
  const ay = Number(a.y) + Number(a.height || 0) / 2;
  const bx = Number(b.x) + Number(b.width || 0) / 2;
  const by = Number(b.y) + Number(b.height || 0) / 2;
  return Math.hypot(ax - bx, ay - by);
}

async function writeTree(tree, outPath) {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(tree, null, 2)}\n`, 'utf8');

  const latestPath = path.join(path.dirname(outPath), 'path_tree_latest.json');
  await fs.writeFile(latestPath, `${JSON.stringify(tree, null, 2)}\n`, 'utf8');
}

async function writeAtlasOutputs(tree, outPath) {
  const dir = path.dirname(outPath);
  const stem = path.basename(outPath, '.json').replace(/^path_tree_/, '');
  const outputs = [
    ['coverage_report', buildCoverageReport(tree)],
    ['unexplored_frontiers', buildUnexploredFrontiers(tree)],
    ['agent_hints', buildAgentHints(tree)],
  ];

  await fs.mkdir(dir, { recursive: true });
  for (const [name, payload] of outputs) {
    const specificPath = path.join(dir, `${name}_${stem}.json`);
    const latestPath = path.join(dir, `${name}_latest.json`);
    const json = `${JSON.stringify(payload, null, 2)}\n`;
    await fs.writeFile(specificPath, json, 'utf8');
    await fs.writeFile(latestPath, json, 'utf8');
  }
}

function buildCoverageReport(tree) {
  const edgesByNode = groupEdgesBySource(tree.edges);
  const statusCounts = countBy(tree.edges, (edge) => edge.status || 'unknown');
  const edgeTypeCounts = countBy(tree.edges, (edge) => edge.edgeType || 'unknown');
  const sameUrlStates = buildSameUrlStateSummary(tree.nodes);
  const nodes = tree.nodes.map((node) => buildNodeCoverage(node, edgesByNode.get(node.id) || []));

  return {
    meta: {
      ...tree.meta,
      reportType: 'coverage_report',
      generatedAt: new Date().toISOString(),
    },
    totals: {
      nodes: tree.nodes.length,
      edges: tree.edges.length,
      statuses: statusCounts,
      edgeTypes: edgeTypeCounts,
      sameUrlGroups: sameUrlStates.length,
      frontierActions: nodes.reduce((sum, node) => sum + node.frontierCount, 0),
    },
    sameUrlStates,
    nodes,
  };
}

function buildNodeCoverage(node, edges) {
  const attempted = new Set(edges.map((edge) => candidateAttemptKey(edge.action || {})));
  const familyCounts = countBy(node.clickables || [], atlasCandidateFamily);
  const attemptedFamilyCounts = countBy(edges.map((edge) => edge.action || {}), atlasCandidateFamily);
  const statusCounts = countBy(edges, (edge) => edge.status || 'unknown');
  const frontiers = buildNodeFrontiers(node, attempted, 20);

  return {
    id: node.id,
    depth: node.depth,
    url: node.url,
    signature: node.signature,
    nodeType: node.nodeType,
    pathText: node.pathDoc?.pathText || '',
    inCreateFlow: node.inCreateFlow,
    clickableCount: node.clickableCount,
    blockedEdgeCount: node.blockedEdges?.length || 0,
    candidateFamilies: familyCounts,
    attemptedFamilies: attemptedFamilyCounts,
    edgeStatuses: statusCounts,
    newStateCount: edges.filter((edge) => edge.status === 'new_state').length,
    frontierCount: frontiers.length,
    frontiers,
  };
}

function buildUnexploredFrontiers(tree) {
  const edgesByNode = groupEdgesBySource(tree.edges);
  const frontiers = [];
  for (const node of tree.nodes) {
    const attempted = new Set((edgesByNode.get(node.id) || []).map((edge) => candidateAttemptKey(edge.action || {})));
    for (const candidate of buildNodeFrontiers(node, attempted, 80)) {
      frontiers.push({
        nodeId: node.id,
        depth: node.depth,
        url: node.url,
        nodePathText: node.pathDoc?.pathText || '',
        family: candidate.family,
        actionPathText: [...(node.actionPath || []).map((item) => item.text).filter(Boolean), candidate.text].join(' > '),
        action: candidate.action,
      });
    }
  }

  return {
    meta: {
      ...tree.meta,
      reportType: 'unexplored_frontiers',
      generatedAt: new Date().toISOString(),
    },
    total: frontiers.length,
    frontiers: frontiers.sort(
      (a, b) =>
        a.depth - b.depth ||
        atlasFamilyOrder({ depth: a.depth, hasOverlay: false, inCreateFlow: false }).indexOf(a.family) -
          atlasFamilyOrder({ depth: b.depth, hasOverlay: false, inCreateFlow: false }).indexOf(b.family)
    ),
  };
}

function buildNodeFrontiers(node, attempted, maxItems) {
  const seen = new Set();
  return (node.clickables || [])
    .filter((candidate) => candidate.promoteToChild !== false || isRuntimeWriteProbeCandidate(candidate))
    .filter((candidate) => !attempted.has(candidateAttemptKey(candidate)))
    .filter((candidate) => {
      const key = `${atlasCandidateFamily(candidate)}|${normalizeText(candidate.text, 80)}|${
        candidate.href ? canonicalizeUrl(candidate.href) : ''
      }`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((candidate) => ({
      family: atlasCandidateFamily(candidate),
      action: summarizeCandidate(candidate),
      text: candidate.text,
      score: candidate.score,
    }))
    .sort((a, b) => atlasFrontierPriority(a, node) - atlasFrontierPriority(b, node) || (b.score || 0) - (a.score || 0))
    .slice(0, maxItems);
}

function atlasFrontierPriority(frontier, node) {
  const order = atlasFamilyOrder(node);
  const index = order.indexOf(frontier.family);
  return index === -1 ? 999 : index;
}

function buildAgentHints(tree) {
  const edgesByNode = groupEdgesBySource(tree.edges);
  const states = tree.nodes.map((node) => {
    const edges = edgesByNode.get(node.id) || [];
    const stateKey = `${node.canonicalUrl}#${node.signature}`;
    return {
      id: node.id,
      stateKey,
      url: node.url,
      nodeType: node.nodeType,
      pathText: node.pathDoc?.pathText || '',
      semanticPath: node.semanticPath || [],
      pageContext: node.pageContext,
      inCreateFlow: node.inCreateFlow,
      visibleSummary: {
        headings: node.headings || [],
        selectedTabs: node.selectedTabs || [],
        fields: node.elementCatalog?.fields || [],
        options: node.elementCatalog?.options || [],
        branches: node.elementCatalog?.branches || [],
        openableControls: node.elementCatalog?.openableControls || [],
      },
      nextActions: edges.map((edge) => ({
        status: edge.status,
        toNode: edge.to_node,
        duplicateOf: edge.duplicate_of,
        edgeType: edge.edgeType,
        action: edge.action,
        effect: edge.effect || null,
      })),
      stopPoints: node.blockedEdges || [],
    };
  });

  const replayPaths = tree.edges
    .filter((edge) => edge.status === 'new_state' && edge.to_node)
    .map((edge) => {
      const node = tree.nodes.find((item) => item.id === edge.to_node);
      return {
        toNode: edge.to_node,
        pathText: node?.pathDoc?.pathText || edge.action?.text || '',
        url: node?.url || '',
        stateKey: node ? `${node.canonicalUrl}#${node.signature}` : '',
        actionPath: node?.actionPath || [edge.action],
      };
    });

  return {
    meta: {
      ...tree.meta,
      reportType: 'agent_hints',
      generatedAt: new Date().toISOString(),
    },
    states,
    replayPaths,
  };
}

function buildEdgeEffect(parentNode, childSnapshot, runtimeGuard = {}) {
  const before = comparableElementsFromNode(parentNode);
  const after = comparableElementsFromSnapshot(childSnapshot);
  const added = {};
  const removed = {};
  for (const key of Object.keys(after)) {
    added[key] = diffTextList(before[key] || [], after[key] || [], 80);
  }
  for (const key of Object.keys(before)) {
    removed[key] = diffTextList(after[key] || [], before[key] || [], 40);
  }

  return {
    added,
    removed,
    targetSummary: {
      url: childSnapshot.url,
      signature: childSnapshot.signature,
      hasOverlay: Boolean(childSnapshot.hasOverlay),
      overlayTitles: childSnapshot.overlayTitles || [],
      headings: childSnapshot.headings || [],
      selectedTabs: childSnapshot.selectedTabs || [],
      fields: after.fields.slice(0, 80),
      options: after.options.slice(0, 80),
      visibleElements: after.visibleElements.slice(0, 160),
      tableHeaders: after.tableHeaders.slice(0, 120),
      descriptions: after.descriptions.slice(0, 80),
      emptyStates: after.emptyStates.slice(0, 60),
      metrics: after.metrics.slice(0, 80),
      clickables: after.clickables.slice(0, 120),
      blockedActions: after.blockedActions.slice(0, 60),
      permissionEntries: after.permissionEntries.slice(0, 40),
    },
    validationMessages: runtimeGuard.validationMessages || [],
    successSignals: runtimeGuard.successSignals || [],
    blockedRequests: runtimeGuard.blockedRequests || [],
  };
}

function comparableElementsFromNode(node = {}) {
  return normalizeComparableElements({
    sections: node.elementCatalog?.sections || node.headings || [],
    selectedTabs: node.elementCatalog?.selectedTabs || node.selectedTabs || [],
    fields: node.elementCatalog?.fields || [],
    options: node.elementCatalog?.options || node.optionTexts || [],
    visibleElements: (node.elementCatalog?.visibleElements || []).map((item) => item.text),
    tableHeaders: node.elementCatalog?.tableHeaders || [],
    descriptions: node.elementCatalog?.descriptions || [],
    emptyStates: node.elementCatalog?.emptyStates || [],
    metrics: node.elementCatalog?.metrics || [],
    branches: (node.elementCatalog?.branches || []).map((item) => item.text),
    openableControls: (node.elementCatalog?.openableControls || []).map((item) => item.text),
    blockedActions: [
      ...(node.elementCatalog?.blockedActions || []).map((item) => item.text),
      ...(node.blockedEdges || []).map((edge) => edge.action?.text),
    ],
    permissionEntries: (node.elementCatalog?.permissionEntries || []).map((item) => item.text),
    clickables: (node.clickables || []).map((item) => item.text),
  });
}

function comparableElementsFromSnapshot(snapshot = {}) {
  return normalizeComparableElements({
    sections: snapshot.elementCatalog?.sections || snapshot.headings || [],
    selectedTabs: snapshot.elementCatalog?.selectedTabs || snapshot.selectedTabs || [],
    fields: snapshot.elementCatalog?.fields || [],
    options: snapshot.elementCatalog?.options || snapshot.optionTexts || [],
    visibleElements: (snapshot.elementCatalog?.visibleElements || []).map((item) => item.text),
    tableHeaders: snapshot.elementCatalog?.tableHeaders || [],
    descriptions: snapshot.elementCatalog?.descriptions || [],
    emptyStates: snapshot.elementCatalog?.emptyStates || [],
    metrics: snapshot.elementCatalog?.metrics || [],
    branches: (snapshot.elementCatalog?.branches || []).map((item) => item.text),
    openableControls: (snapshot.elementCatalog?.openableControls || []).map((item) => item.text),
    blockedActions: (snapshot.elementCatalog?.blockedActions || []).map((item) => item.text),
    permissionEntries: (snapshot.elementCatalog?.permissionEntries || []).map((item) => item.text),
    clickables: (snapshot.clickables || []).map((item) => item.text),
  });
}

function normalizeComparableElements(groups) {
  const result = {};
  for (const [key, values] of Object.entries(groups)) {
    result[key] = uniqueText(values || [], 200, 120);
  }
  return result;
}

function diffTextList(beforeValues, afterValues, maxItems = 80) {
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

function groupEdgesBySource(edges) {
  const map = new Map();
  for (const edge of edges || []) {
    const list = map.get(edge.from) || [];
    list.push(edge);
    map.set(edge.from, list);
  }
  return map;
}

function buildSameUrlStateSummary(nodes) {
  const byUrl = new Map();
  for (const node of nodes || []) {
    const list = byUrl.get(node.canonicalUrl) || [];
    list.push(node);
    byUrl.set(node.canonicalUrl, list);
  }
  return [...byUrl.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([canonicalUrl, list]) => ({
      canonicalUrl,
      states: list.map((node) => ({
        id: node.id,
        signature: node.signature,
        nodeType: node.nodeType,
        pathText: node.pathDoc?.pathText || '',
        selectedTabs: node.selectedTabs || [],
        fields: node.elementCatalog?.fields || [],
        options: node.elementCatalog?.options || [],
      })),
    }));
}

function countBy(items, keyFn) {
  const counts = {};
  for (const item of items || []) {
    const key = keyFn(item) || 'unknown';
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function defaultOutPath() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.resolve('outputs', `path_tree_${stamp}.json`);
}

async function fileExists(filePath) {
  return fs
    .access(filePath)
    .then(() => true)
    .catch(() => false);
}

async function seedContextFromStorageState(context, authPath) {
  const state = JSON.parse(await fs.readFile(authPath, 'utf8'));
  const cookies = Array.isArray(state.cookies) ? state.cookies : [];
  const origins = Array.isArray(state.origins) ? state.origins : [];

  if (cookies.length > 0) {
    await context.addCookies(cookies);
  }

  const localStorageByOrigin = {};
  for (const origin of origins) {
    if (!origin?.origin || !Array.isArray(origin.localStorage) || origin.localStorage.length === 0) continue;
    localStorageByOrigin[origin.origin] = origin.localStorage
      .filter((item) => item?.name)
      .map((item) => ({ name: item.name, value: String(item.value || '') }));
  }

  if (Object.keys(localStorageByOrigin).length > 0) {
    await context.addInitScript((storage) => {
      const entries = storage[location.origin];
      if (!entries) return;
      for (const item of entries) {
        try {
          localStorage.setItem(item.name, item.value);
        } catch {
          // Ignore quota/security failures; cookies may still be enough for some pages.
        }
      }
    }, localStorageByOrigin);
  }

  return {
    cookies: cookies.length,
    origins: Object.keys(localStorageByOrigin).length,
    localStorageItems: Object.values(localStorageByOrigin).reduce((sum, items) => sum + items.length, 0),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const authPath = path.resolve(options.auth);
  const outPath = path.resolve(options.out || defaultOutPath());

  await prepareAgent(options);

  const hasAuthFile = await fileExists(authPath);
  if (!options.userDataDir && !hasAuthFile) {
    throw new Error(`找不到登录态文件: ${authPath}\n请先运行 npm run login。`);
  }

  let browser = null;
  let context = null;
  let seededStorageState = null;

  if (options.userDataDir) {
    const userDataDir = path.resolve(options.userDataDir);
    await fs.mkdir(userDataDir, { recursive: true });
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: !options.headed,
      channel: options.channel,
      locale: 'zh-CN',
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 920 },
    });
    browser = context.browser();
    if (options.seedAuth && hasAuthFile) {
      seededStorageState = await seedContextFromStorageState(context, authPath);
    }
  } else {
    browser = await chromium.launch({
      headless: !options.headed,
      channel: options.channel,
    });

    context = await browser.newContext({
      storageState: authPath,
      locale: 'zh-CN',
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 920 },
    });
  }

  const page = await context.newPage();
  page.setDefaultTimeout(12_000);

  const tree = {
    meta: {
      startUrl: options.startUrl,
      createdAt: new Date().toISOString(),
      options: {
        maxDepth: options.maxDepth,
        maxAttemptsPerNode: options.maxAttemptsPerNode,
        maxNewStatesPerNode: options.maxNewStatesPerNode,
        maxTotalNodes: options.maxTotalNodes,
        sameHosts: options.sameHosts,
        navigationTimeoutMs: options.navigationTimeoutMs,
        initialNavigationTimeoutMs: options.initialNavigationTimeoutMs,
        navigationRetries: options.navigationRetries,
        profile: options.profile,
        maxCreateFlowDepth: options.maxCreateFlowDepth,
        hrefDiscovery: options.hrefDiscovery,
        preferHrefGoto: options.preferHrefGoto,
        explorationMode: options.explorationMode,
        writeActionPolicy: options.writeActionPolicy,
        authMode: options.userDataDir ? 'persistent-profile' : 'storage-state',
        userDataDir: options.userDataDir ? path.resolve(options.userDataDir) : undefined,
        seededStorageState,
        agent: agentMeta(options),
      },
    },
    nodes: [],
    edges: [],
  };

  const signatureToNodeId = new Map();
  const functionKeyToNodeId = new Map();
  const canonicalUrlToNodeId = new Map();
  const validationProbeMemo = new Map();
  const queue = [];

  await gotoRootAndReplay(page, options.startUrl, [], options);
  const initialContext = inferInitialContext(options.startUrl);
  const rootSnapshot = await collectSnapshotWithRetry(
    page,
    options.sameHosts,
    options,
    {
      ...initialContext,
      pathLabels: initialContext.pathLabels || [],
      knownUrls: [],
    },
    { reload: true, attempts: 3 }
  );
  const rootNode = makeNode('n0', 0, rootSnapshot, [], null, initialContext);
  if (isEmptySnapshot(rootSnapshot)) {
    throw new Error(`root snapshot is empty after retries: ${rootSnapshot.url}`);
  }
  tree.nodes.push(rootNode);
  signatureToNodeId.set(rootSnapshot.signature, rootNode.id);
  functionKeyToNodeId.set(rootSnapshot.functionKey, rootNode.id);
  canonicalUrlToNodeId.set(rootNode.canonicalUrl, rootNode.id);
  queue.push(rootNode);
  await writeTree(tree, outPath);

  console.log(`root: ${rootNode.id} clickables=${rootNode.clickableCount} signature=${rootNode.signature}`);

  while (queue.length > 0 && tree.nodes.length < options.maxTotalNodes) {
    const node = queue.shift();
    if (node.depth >= options.maxDepth) continue;
    if (node.inCreateFlow && node.createFlowDepth >= options.maxCreateFlowDepth) {
      console.log(`\nskip ${node.id} create-flow-depth=${node.createFlowDepth}`);
      continue;
    }

    let attempts = 0;
    let newStates = 0;
    const candidates = selectExplorationCandidates(node, options.maxAttemptsPerNode * 2, options);

    console.log(
      `\nexplore ${node.id} depth=${node.depth} candidates=${candidates.length} overlay=${node.hasOverlay}`
    );

    for (const candidateSummary of candidates) {
      if (attempts >= options.maxAttemptsPerNode) break;
      if (newStates >= options.maxNewStatesPerNode) break;
      if (tree.nodes.length >= options.maxTotalNodes) break;

      const candidate = findFullCandidate(node, candidateSummary);
      if (!candidate) continue;

      attempts += 1;
      const edge = {
        from: node.id,
        action: summarizeCandidate(candidate),
        edgeType: candidate.agentEdgeType || candidate.edgeType || 'unknown',
        nodeRole: candidate.agentNodeRole || candidate.nodeRole || 'unknown',
        promoteToChild:
          typeof candidate.agentPromoteToChild === 'boolean' ? candidate.agentPromoteToChild : candidate.promoteToChild,
        status: 'pending',
        to_node: null,
        duplicate_of: null,
        error: null,
      };
      tree.edges.push(edge);

      try {
        const knownUrlId = candidate.href ? canonicalUrlToNodeId.get(canonicalizeUrl(candidate.href)) : null;
        if (knownUrlId && candidate.activation === 'goto') {
          edge.status = 'known_url_skipped';
          edge.duplicate_of = knownUrlId;
          addAliasPath(tree, knownUrlId, [...inflateActionPath(node.actionPath), candidate]);
          console.log(`  - known url skipped: ${candidate.text} -> ${knownUrlId}`);
          await writeTree(tree, outPath);
          continue;
        }

        await gotoRootAndReplay(page, options.startUrl, inflateActionPath(node.actionPath), options, {
          preserveOverlays: node.hasOverlay,
        });

        const popupPromise = page.waitForEvent('popup', { timeout: 2_000 }).catch(() => null);
        const runtimeGuard = await runCandidateActionWithGuard(page, candidate, options, () =>
          clickCandidate(page, candidate, options)
        );
        if (runtimeGuard.enabled) {
          edge.runtimeGuard = runtimeGuard;
        }
        const popup = await popupPromise;
        if (popup) {
          edge.status = 'popup_opened_skipped';
          edge.error = await popup.url().catch(() => 'popup opened');
          await popup.close().catch(() => {});
          console.log(`  - popup skipped: ${candidate.text}`);
          await writeTree(tree, outPath);
          continue;
        }

        await waitForSpaReady(page);

        if (runtimeGuard.blockedRequests.length > 0) {
          edge.status = 'mutation_request_blocked';
          edge.error = `${runtimeGuard.blockedRequests.length} write-like request(s) blocked`;
          edge.effect = {
            added: {},
            removed: {},
            targetSummary: null,
            validationMessages: runtimeGuard.validationMessages || [],
            successSignals: runtimeGuard.successSignals || [],
            blockedRequests: runtimeGuard.blockedRequests || [],
          };
          console.log(`  - mutation request blocked: ${candidate.text}`);
          await writeTree(tree, outPath);
          continue;
        }

        const childActionPath = [...inflateActionPath(node.actionPath), candidate];
        const childContext = deriveChildContext(node, candidate, childActionPath, tree.nodes);
        const childSnapshot = await collectSnapshotWithRetry(page, options.sameHosts, options, childContext, {
          reload: false,
          attempts: 2,
        });
        edge.effect = buildEdgeEffect(node, childSnapshot, runtimeGuard);

        if (isEmptySnapshot(childSnapshot)) {
          edge.status = 'empty_snapshot_skipped';
          edge.error = childSnapshot.url;
          console.log(`  - empty snapshot skipped: ${candidate.text}`);
          await writeTree(tree, outPath);
          continue;
        }

        if (node.hasOverlay && isCloseOrCancelAction(candidate)) {
          edge.status = 'overlay_closed_skipped';
          edge.duplicate_of = node.viaEdge?.from || null;
          console.log(`  - overlay closed skipped: ${candidate.text}`);
          await writeTree(tree, outPath);
          continue;
        }

        if (isRuntimeWriteProbeCandidate(candidate)) {
          if (runtimeGuard.successSignals.length > 0) {
            edge.status = 'mutation_success_suspected';
            edge.error = runtimeGuard.successSignals.join(' | ');
            console.log(`  ! mutation success suspected: ${candidate.text}`);
            await writeTree(tree, outPath);
            continue;
          }
          if (runtimeGuard.validationMessages.length > 0) {
            const validationKey = `${candidateAttemptKey(candidate)}|${shortHash(
              runtimeGuard.validationMessages.join('|')
            )}`;
            const seenValidationCount = validationProbeMemo.get(validationKey) || 0;
            validationProbeMemo.set(validationKey, seenValidationCount + 1);
            edge.status = seenValidationCount > 0 ? 'stable_validation_noop' : 'validation_blocked';
            edge.validationMessages = runtimeGuard.validationMessages;
            console.log(`  - ${edge.status}: ${candidate.text}`);
            await writeTree(tree, outPath);
            continue;
          }
          if (childSnapshot.signature === node.signature) {
            edge.status = 'write_probe_no_change';
            console.log(`  - write probe no change: ${candidate.text}`);
            await writeTree(tree, outPath);
            continue;
          }
          edge.status = 'write_probe_state_change_skipped';
          edge.error = `state changed to ${childSnapshot.signature}; skipped enqueue for write probe`;
          console.log(`  - write probe state change skipped: ${candidate.text}`);
          await writeTree(tree, outPath);
          continue;
        }

        if (!isSameAllowedHost(childSnapshot.url, options.sameHosts)) {
          edge.status = 'external_skipped';
          edge.error = childSnapshot.url;
          console.log(`  - external skipped: ${candidate.text} -> ${childSnapshot.url}`);
          await writeTree(tree, outPath);
          continue;
        }

        if (childSnapshot.signature === node.signature) {
          edge.status = 'no_change';
          console.log(`  - no change: ${candidate.text}`);
          await writeTree(tree, outPath);
          continue;
        }

        const duplicateId = signatureToNodeId.get(childSnapshot.signature);
        if (duplicateId) {
          edge.status = 'duplicate_skipped';
          edge.duplicate_of = duplicateId;
          addAliasPath(tree, duplicateId, childActionPath);
          console.log(`  - duplicate: ${candidate.text} -> ${duplicateId}`);
          await writeTree(tree, outPath);
          continue;
        }

        const functionDuplicateId = shouldUseFunctionDedupe(candidate)
          ? functionKeyToNodeId.get(childSnapshot.functionKey)
          : null;
        if (functionDuplicateId) {
          edge.status = 'function_duplicate_skipped';
          edge.duplicate_of = functionDuplicateId;
          addAliasPath(tree, functionDuplicateId, childActionPath);
          console.log(`  - function duplicate: ${candidate.text} -> ${functionDuplicateId}`);
          await writeTree(tree, outPath);
          continue;
        }

        const childId = `n${tree.nodes.length}`;
        const childNode = makeNode(childId, node.depth + 1, childSnapshot, childActionPath, edge.action, childContext);
        edge.status = 'new_state';
        edge.to_node = childId;
        tree.nodes.push(childNode);
        signatureToNodeId.set(childSnapshot.signature, childId);
        functionKeyToNodeId.set(childSnapshot.functionKey, childId);
        canonicalUrlToNodeId.set(childNode.canonicalUrl, childId);
        if (shouldPrioritizeNode(childNode, candidate)) queue.unshift(childNode);
        else queue.push(childNode);
        newStates += 1;

        console.log(
          `  + new ${childId}: ${candidate.text} clickables=${childNode.clickableCount} signature=${childNode.signature}`
        );
        await writeTree(tree, outPath);
      } catch (error) {
        edge.status = 'click_failed';
        edge.error = error.message;
        console.log(`  ! failed: ${candidate.text || candidate.selector} :: ${error.message}`);
        await writeTree(tree, outPath);
      }
    }
  }

  await writeTree(tree, outPath);
  if (options.explorationMode === 'atlas') await writeAtlasOutputs(tree, outPath);
  await saveAgentCache(options);
  await context.close();
  if (!options.userDataDir && browser) await browser.close();

  console.log(`\n完成。节点数=${tree.nodes.length} 边数=${tree.edges.length}`);
  if (options.agent === 'llm') {
    console.log(
      `Agent: calls=${options.agentStats.calls} cacheHits=${options.agentStats.cacheHits} failures=${options.agentStats.failures}`
    );
  }
  console.log(`输出: ${outPath}`);
}

function deriveChildContext(node, candidate, childActionPath, knownNodes) {
  const entersCreateFlow =
    candidate.risk === 'dry_create_entry' ||
    candidate.agentRisk === 'dry_create_entry' ||
    candidate.edgeType === 'enter_wizard' ||
    candidate.agentEdgeType === 'enter_wizard' ||
    isCreateFlowUrl(candidate.href);
  const inCreateFlow = Boolean(node.inCreateFlow || entersCreateFlow);
  const createFlowDepth = inCreateFlow ? (node.inCreateFlow ? node.createFlowDepth + 1 : 1) : 0;
  return {
    inCreateFlow,
    createFlowDepth,
    pathLabels: childActionPath.map((item) => item.text).filter(Boolean),
    knownUrls: knownNodes.map((knownNode) => knownNode.canonicalUrl).filter(Boolean),
  };
}

function inferInitialContext(startUrl) {
  const inCreateFlow = isCreateFlowUrl(startUrl);
  return {
    inCreateFlow,
    createFlowDepth: inCreateFlow ? 1 : 0,
    pathLabels: inCreateFlow ? ['创建流程入口'] : [],
  };
}

function isCreateFlowUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    return /(?:^|\/)(?:adgroups-add|campaigns-add|ad-add|ads-add|creatives-add|creative-add|create|add)(?:$|[/?#])/.test(
      url.pathname
    );
  } catch {
    return /adgroups-add|campaigns-add|ads-add|creatives-add|creative-add/.test(String(rawUrl));
  }
}

function shouldPrioritizeNode(node, candidate) {
  if (node.inCreateFlow || /wizard/.test(node.nodeType || '')) return true;
  if (candidate.agentEdgeType === 'enter_wizard' || candidate.edgeType === 'enter_wizard') return true;
  return false;
}

function shouldUseFunctionDedupe(candidate) {
  const edgeType = candidate.agentEdgeType || candidate.edgeType || '';
  if (['open_picker', 'open_modal', 'expand_section', 'select_branch', 'select_tab'].includes(edgeType)) return false;
  return true;
}

function selectExplorationCandidates(nodeOrClickables, limit, options = {}) {
  const clickables = Array.isArray(nodeOrClickables) ? nodeOrClickables : nodeOrClickables.clickables || [];
  if (options.explorationMode === 'atlas' && !Array.isArray(nodeOrClickables)) {
    return selectAtlasExplorationCandidates(nodeOrClickables, limit);
  }

  const seen = new Map();
  const selected = [];
  const pool = prioritizeBranchCoverage(clickables || []);
  for (const candidate of pool) {
    const key = candidateAttemptKey(candidate);
    const count = seen.get(key) || 0;
    if (count >= attemptAllowance(candidate)) continue;
    seen.set(key, count + 1);
    selected.push(candidate);
    if (selected.length >= limit) break;
  }
  return selected;
}

function selectAtlasExplorationCandidates(node, limit) {
  const candidates = (node.clickables || [])
    .filter((candidate) => candidate.promoteToChild !== false || isRuntimeWriteProbeCandidate(candidate))
    .filter((candidate) => !shouldSkipAtlasCandidate(candidate, node));
  const families = atlasFamilyOrder(node);
  const selected = [];
  const used = new Set();
  const seenAttempts = new Map();

  if (node.depth === 0) {
    selected.push(...takeAtlasExactCoverageCandidates(candidates, limit, seenAttempts, used));
  }

  for (const family of families) {
    if (selected.length >= limit) break;
    const quota = atlasFamilyQuota(family, node, limit);
    if (quota <= 0) continue;
    const familyCandidates = candidates.filter((candidate) => atlasCandidateFamily(candidate) === family);
    const familySelected = takeRoundRobinByAtlasGroup(familyCandidates, quota, seenAttempts, used);
    selected.push(...familySelected);
    if (selected.length >= limit) break;
  }

  if (selected.length < limit) {
    selected.push(...takeRoundRobinByAtlasGroup(candidates, limit - selected.length, seenAttempts, used));
  }

  return selected.slice(0, limit);
}

function shouldSkipAtlasCandidate(candidate, node) {
  const text = normalizeText(candidate.text, 160);
  if (!text) return true;
  if (node.inCreateFlow && atlasCandidateFamily(candidate) === 'branch_group') {
    if (text.length > 18 && /支持|将|自动|实时|同时投放|帮助/.test(text)) return true;
    if (text.length > 36) return true;
  }
  return false;
}

function takeAtlasExactCoverageCandidates(candidates, quota, seenAttempts, used) {
  const selected = [];
  for (const text of ATLAS_EXACT_COVERAGE_TEXTS) {
    if (selected.length >= quota) break;
    const candidate = candidates
      .filter((item) => !used.has(item))
      .filter((item) => item.text === text)
      .filter((item) => atlasCandidateFamily(item) === 'branch_group' || isBranchCandidate(item))
      .sort((a, b) => atlasCandidatePreferenceScore(b) - atlasCandidatePreferenceScore(a))[0];
    if (!candidate) continue;
    const attemptKey = candidateAttemptKey(candidate);
    const attemptCount = seenAttempts.get(attemptKey) || 0;
    if (attemptCount >= attemptAllowance(candidate)) continue;
    seenAttempts.set(attemptKey, attemptCount + 1);
    used.add(candidate);
    selected.push(candidate);
  }
  return selected;
}

function atlasFamilyOrder(node) {
  if (node.hasOverlay) {
    return [
      'overlay_control',
      'picker_opener',
      'branch_group',
      'tab_group',
      'expander',
      'main_content_entry',
      'side_nav',
      'global_nav',
      'navigation',
      'other_safe',
    ];
  }

  if (/picker|modal/.test(node.nodeType || '')) {
    return [
      'overlay_control',
      'picker_opener',
      'expander',
      'write_probe',
      'main_content_entry',
      'branch_group',
      'tab_group',
      'navigation',
      'side_nav',
      'global_nav',
      'other_safe',
    ];
  }

  if (node.inCreateFlow) {
    if (node.depth > 0) {
      return [
        'picker_opener',
        'expander',
        'main_content_entry',
        'write_probe',
        'branch_group',
        'tab_group',
        'navigation',
        'side_nav',
        'global_nav',
        'other_safe',
      ];
    }
    return [
      'branch_group',
      'tab_group',
      'picker_opener',
      'expander',
      'main_content_entry',
      'write_probe',
      'navigation',
      'side_nav',
      'global_nav',
      'other_safe',
    ];
  }

  return [
    'branch_group',
    'tab_group',
    'main_content_entry',
    'picker_opener',
    'expander',
    'write_probe',
    'side_nav',
    'global_nav',
    'navigation',
    'overlay_control',
    'other_safe',
  ];
}

function atlasFamilyQuota(family, node, limit) {
  const root = node.depth === 0;
  if (node.inCreateFlow && !root && (family === 'global_nav' || family === 'side_nav')) return 0;
  if (node.inCreateFlow && root && (family === 'global_nav' || family === 'side_nav')) return 1;
  const quotas = {
    branch_group: 12,
    tab_group: 12,
    overlay_control: 8,
    picker_opener: 4,
    expander: 4,
    write_probe: root ? 1 : 2,
    main_content_entry: 10,
    navigation: 6,
    side_nav: root ? 3 : 2,
    global_nav: root ? 5 : 1,
    other_safe: 4,
  };
  return Math.min(quotas[family] || 2, limit);
}

function takeRoundRobinByAtlasGroup(candidates, quota, seenAttempts, used) {
  const buckets = new Map();
  for (const candidate of candidates) {
    if (used.has(candidate)) continue;
    const attemptKey = candidateAttemptKey(candidate);
    const attemptCount = seenAttempts.get(attemptKey) || 0;
    if (attemptCount >= attemptAllowance(candidate)) continue;
    const groupKey = atlasGroupKey(candidate);
    const bucket = buckets.get(groupKey) || [];
    bucket.push(candidate);
    buckets.set(groupKey, bucket);
  }

  const bucketList = [...buckets.values()].filter((bucket) => bucket.length > 0);
  for (const bucket of bucketList) {
    bucket.sort((a, b) => atlasCandidatePreferenceScore(b) - atlasCandidatePreferenceScore(a));
  }
  const selected = [];
  let cursor = 0;
  while (selected.length < quota && bucketList.length > 0) {
    const bucket = bucketList[cursor % bucketList.length];
    const candidate = bucket.shift();
    if (candidate) {
      const attemptKey = candidateAttemptKey(candidate);
      seenAttempts.set(attemptKey, (seenAttempts.get(attemptKey) || 0) + 1);
      used.add(candidate);
      selected.push(candidate);
    }
    if (bucket.length === 0) bucketList.splice(cursor % bucketList.length, 1);
    else cursor += 1;
  }
  return selected;
}

function atlasCandidatePreferenceScore(candidate) {
  const text = normalizeText(candidate.text, 160);
  let score = candidate.score || 0;
  if (ATLAS_EXACT_COVERAGE_TEXTS.includes(text)) score += 1_000;
  if (candidate.source === 'branch_text_probe') score += 160;
  if (text.length <= 12) score += 80;
  if (text.length > 32) score -= 120;
  if (text.length > 64) score -= 240;
  if (/支持|将|自动|实时|，|\s/.test(text) && text.length > 20) score -= 160;
  if (candidate.region === 'main_content') score += 20;
  if (candidate.groupRole === 'form_group') score += 12;
  return score;
}

function atlasCandidateFamily(candidate) {
  const edgeType = candidate.agentEdgeType || candidate.edgeType || '';
  const intent = candidate.agentIntent || candidate.intent || '';
  const region = candidate.region || 'unknown';
  const groupRole = candidate.groupRole || 'unknown';
  const text = normalizeText(candidate.text, 120);

  if (edgeType === 'write_probe' || isRuntimeWriteProbeCandidate(candidate)) return 'write_probe';
  if (candidate.inOverlay || region === 'overlay') return 'overlay_control';
  if (edgeType === 'open_picker' || /请选择|选择|引用已有/.test(text)) return 'picker_opener';
  if (edgeType === 'expand_section' || /更多设置|展开|收起/.test(text)) return 'expander';
  if (edgeType === 'select_branch' || intent === 'config_option') return 'branch_group';
  if (edgeType === 'select_tab' || candidate.role === 'tab') return 'tab_group';
  if (region === 'main_content' && ['card', 'table_row', 'section', 'form_group'].includes(groupRole)) {
    return 'main_content_entry';
  }
  if (region === 'side_nav') return 'side_nav';
  if (region === 'global_nav') return 'global_nav';
  if (edgeType === 'navigate' || edgeType === 'enter_wizard') return 'navigation';
  return 'other_safe';
}

function atlasGroupKey(candidate) {
  const family = atlasCandidateFamily(candidate);
  const region = candidate.region || 'unknown';
  const groupRole = candidate.groupRole || 'unknown';
  const groupLabel = normalizeText(candidate.groupLabel || '', 64);
  const row = candidate.rect ? Math.round(candidate.rect.y / 72) : 'x';
  const column = candidate.rect ? Math.round(candidate.rect.x / 160) : 'x';

  if (['branch_group', 'tab_group', 'main_content_entry', 'overlay_control'].includes(family)) {
    return `${family}|${region}|${groupRole}|${groupLabel || `row:${row}`}`;
  }
  if (family === 'side_nav' || family === 'global_nav') {
    return `${family}|${region}|${groupRole}|${groupLabel || `col:${column}`}`;
  }
  return `${family}|${region}|${groupRole}|${groupLabel || `row:${row}:col:${column}`}`;
}

function prioritizeBranchCoverage(clickables) {
  const result = [];
  const used = new Set();
  for (const text of ['推直播间', '推商品', '短直双开', '商品聚合页', '视频号直播', '专场放量', '日常销售']) {
    const candidate = clickables.find((item) => item.text === text && isBranchCandidate(item));
    if (!candidate) continue;
    result.push(candidate);
    used.add(candidate);
  }
  for (const candidate of clickables) {
    if (!used.has(candidate)) result.push(candidate);
  }
  return result;
}

function isBranchCandidate(candidate) {
  const edgeType = candidate.agentEdgeType || candidate.edgeType || '';
  return edgeType === 'select_branch' || edgeType === 'select_tab' || candidate.intent === 'config_option';
}

function candidateAttemptKey(candidate) {
  const text = normalizeText(candidate.text, 80);
  const edgeType = candidate.agentEdgeType || candidate.edgeType || '';
  const href = candidate.href ? canonicalizeUrl(candidate.href) : '';
  const region = candidate.region || '';
  const groupRole = candidate.groupRole || '';
  if (isBranchCandidate(candidate)) return `${text}|${edgeType}|${href}`;
  return `${text}|${edgeType}|${href}|${region}|${groupRole}`;
}

function attemptAllowance(candidate) {
  const text = candidate.text || '';
  if (/请选择|选择|引用已有|更多设置|展开|收起/.test(text)) return 2;
  return 1;
}

function addAliasPath(tree, nodeId, actionPath) {
  const node = tree.nodes.find((item) => item.id === nodeId);
  if (!node) return;
  const alias = actionPath.map(summarizeCandidate);
  const aliasText = alias.map((item) => item.text).filter(Boolean).join(' > ');
  if (!aliasText) return;
  node.aliasPaths ||= [];
  const exists = node.aliasPaths.some((item) => item.pathText === aliasText);
  if (exists || node.pathDoc?.pathText === aliasText) return;
  node.aliasPaths.push({
    pathText: aliasText,
    actionPath: alias,
  });
}

function inflateActionPath(pathItems) {
  return pathItems.map((item) => ({
    rank: item.rank,
    text: item.text,
    tag: item.tag,
    role: item.role,
    href: item.href,
    selector: item.selector,
    rect: item.rect,
    source: item.source,
    activation: item.activation,
    score: item.score,
    inOverlay: item.inOverlay,
    inViewport: item.inViewport,
    region: item.region,
    groupRole: item.groupRole,
    groupLabel: item.groupLabel,
    intent: item.intent,
    risk: item.risk,
    decisionReason: item.decisionReason,
    heuristicScore: item.heuristicScore,
    agentDecision: item.agentDecision,
    agentValue: item.agentValue,
    agentIntent: item.agentIntent,
    agentRisk: item.agentRisk,
    agentEdgeType: item.agentEdgeType,
    agentNodeRole: item.agentNodeRole,
    agentPromoteToChild: item.agentPromoteToChild,
    agentReason: item.agentReason,
    edgeType: item.edgeType,
    nodeRole: item.nodeRole,
    promoteToChild: item.promoteToChild,
  }));
}

function findFullCandidate(node, candidateSummary) {
  return inflateActionPath([candidateSummary])[0];
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
