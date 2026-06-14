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

const CREATE_ENTRY_TEXT_RE =
  /(新建|创建|添加|新增).{0,12}(项目|计划|广告|创意|推广|组件|素材|商品|应用|门店|转化|人群|定向|表单|落地页)|^(新建|创建|添加|新增)$/;

const PERMISSION_ENTRY_TEXT_RE =
  /(视频号|微信|小程序|公众号|企业微信|账户|账号).{0,8}授权|授权.{0,8}(视频号|微信|小程序|公众号|企业微信|账户|账号)/;

const LOW_VALUE_TEXT_RE =
  /客服|帮助|通知|消息|头像|个人中心|退出|登录|下载客户端|浏览器|隐私|协议|资质|公司|有限公司|ID:\s*\d+|余额|资金|发票|优惠券|托管功能|设置次日预算|昨日账户日报/;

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
    out: undefined,
    headed: false,
    channel: undefined,
    maxDepth: 2,
    maxAttemptsPerNode: 18,
    maxNewStatesPerNode: 6,
    maxTotalNodes: 80,
    sameHosts: ['ad.qq.com'],
    clickTimeoutMs: 8_000,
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
  };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--start-url' || item === '--url') args.startUrl = argv[++i];
    else if (item === '--auth') args.auth = argv[++i];
    else if (item === '--out') args.out = argv[++i];
    else if (item === '--headed') args.headed = true;
    else if (item === '--channel') args.channel = argv[++i];
    else if (item === '--max-depth') args.maxDepth = Number(argv[++i]);
    else if (item === '--max-attempts-per-node') args.maxAttemptsPerNode = Number(argv[++i]);
    else if (item === '--max-new-states-per-node') args.maxNewStatesPerNode = Number(argv[++i]);
    else if (item === '--max-total-nodes') args.maxTotalNodes = Number(argv[++i]);
    else if (item === '--same-host') args.sameHosts.push(argv[++i]);
    else if (item === '--click-timeout-ms') args.clickTimeoutMs = Number(argv[++i]);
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
  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run crawl -- --start-url "<ad.qq.com url>" [options]

Options:
  --auth adqq_auth_state.json
  --out outputs/path_tree.json
  --headed
  --channel chrome
  --max-depth 2
  --max-attempts-per-node 18
  --max-new-states-per-node 6
  --max-total-nodes 80
  --same-host ad.qq.com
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
    snapshot.activeText,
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
      clickables: [...clickables, ...branchTextClickables, ...staticRoutes],
    };
  }, options.hrefDiscovery);

  const baseSnapshot = {
    ...raw,
    bodyText: normalizeText(raw.bodyText),
  };
  const heuristicClickables = filterAndRankClickables(
    raw.clickables,
    raw.url,
    allowedHosts,
    raw.hasOverlay,
    options,
    context
  );
  const clickables = await rankCandidatesWithAgent(
    { ...baseSnapshot, clickables: heuristicClickables },
    heuristicClickables,
    options,
    context
  );
  const snapshot = { ...baseSnapshot, clickables };
  const signature = buildStateSignature(snapshot);
  const functionKey = buildFunctionKey(snapshot);
  return {
    ...snapshot,
    elementCatalog: buildElementCatalog(raw, clickables, allowedHosts, options, context),
    signature: signature.hash,
    signatureRawSize: signature.rawSize,
    functionKey,
  };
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
  return {
    sections: uniqueText([...(raw.breadcrumbs || []), ...(raw.headings || [])], 60),
    selectedTabs: uniqueText(raw.selectedTabs || [], 60),
    fields: uniqueText([...(raw.formFields || []), ...(raw.controlPlaceholders || [])], 120),
    options: uniqueText(optionTexts, 120),
    branches: dedupeActionSummaries(branches, 60),
    openableControls: dedupeActionSummaries(openableControls, 60),
    permissionEntries: dedupeActionSummaries(permissionEntries, 40),
    blockedActions: dedupeActionSummaries(blockedActions, 80),
    lowValueActions: dedupeActionSummaries(lowValueActions, 40),
    rankedCandidateTexts: uniqueText(rankedTexts, 80),
  };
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
    if (isButton && !navText && !hasOverlay && !isStaticRoute && !isConfigOption) continue;
    if (!isLink && !isButton && !isTabLike && !navText && !isStaticRoute && !isConfigOption) continue;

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
    if (isConfigOption) score += 42;
    if (isPrimaryCreateBranchText(text)) score += 90;
    if (/首页|概览|返回|上一步|下一步/.test(text)) score -= 12;
    if (decision.intent === 'create_entry') score += 10;
    if (decision.risk !== 'safe') score -= 5;
    if (text.length > 24 && /支持|将|自动|实时|，|\s/.test(text)) score -= 40;
    if (text.length > 48) score -= 10;
    if (item.rect.y < 96) score -= 3;
    if (context.pathLabels?.length > 0 && isGlobalTopNavText(text)) score -= 80;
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
  if (PERMISSION_ENTRY_TEXT_RE.test(text)) {
    return {
      allow: false,
      intent: 'permission_entry',
      risk: 'permission_boundary',
      reason: 'permission/authorization flow boundary; record the entry but do not click by default',
    };
  }

  if (FINAL_MUTATION_TEXT_RE.test(text)) {
    return {
      allow: false,
      intent: 'mutation',
      risk: 'blocked',
      reason: 'terminal mutation text',
    };
  }

  const createEntry = CREATE_ENTRY_TEXT_RE.test(text);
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

  if (DANGEROUS_TEXT_RE.test(text)) {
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

  return { allow: false, intent: 'low_value', risk: 'blocked', reason: 'not navigation-like' };
}

function isGlobalTopNavText(text) {
  return /^(概览|智能投放|AIM\+?\s*智能投放|竞价推广|品牌推广|报表|财务|资产|工具)$/.test(text);
}

function isCreateFlowConfigOption(text) {
  return /^(推直播间|推商品|短直双开|商品聚合页|视频号直播|专场放量|日常销售|不限|指定日预算|智能定向|自定义|项目设置|智能创意设置|开启|关闭|是|否)$/.test(text);
}

function isPrimaryCreateBranchText(text) {
  return /^(推直播间|推商品|短直双开)$/.test(text);
}

function inferCandidateSemantics(text, decision, traits) {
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
    source: candidate.source,
    activation: candidate.activation,
    score: candidate.score,
    inOverlay: candidate.inOverlay,
    inViewport: candidate.inViewport,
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
  await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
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
    await page.goto(candidate.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    return;
  }

  const locator = await resolveLocator(page, candidate);
  await locator.scrollIntoViewIfNeeded({ timeout: options.clickTimeoutMs }).catch(() => {});
  await locator.evaluate((element) => {
    if (element instanceof HTMLAnchorElement) element.target = '_self';
  }).catch(() => {});
  await locator.click({ timeout: options.clickTimeoutMs });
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
  }

  throw new Error(`无法重新定位候选元素: ${candidate.text || candidate.selector}`);
}

async function writeTree(tree, outPath) {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(tree, null, 2)}\n`, 'utf8');

  const latestPath = path.join(path.dirname(outPath), 'path_tree_latest.json');
  await fs.writeFile(latestPath, `${JSON.stringify(tree, null, 2)}\n`, 'utf8');
}

function defaultOutPath() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.resolve('outputs', `path_tree_${stamp}.json`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const authPath = path.resolve(options.auth);
  const outPath = path.resolve(options.out || defaultOutPath());

  await prepareAgent(options);

  await fs.access(authPath).catch(() => {
    throw new Error(`找不到登录态文件: ${authPath}\n请先运行 npm run login。`);
  });

  const browser = await chromium.launch({
    headless: !options.headed,
    channel: options.channel,
  });

  const context = await browser.newContext({
    storageState: authPath,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 920 },
  });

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
        profile: options.profile,
        maxCreateFlowDepth: options.maxCreateFlowDepth,
        hrefDiscovery: options.hrefDiscovery,
        preferHrefGoto: options.preferHrefGoto,
        agent: agentMeta(options),
      },
    },
    nodes: [],
    edges: [],
  };

  const signatureToNodeId = new Map();
  const functionKeyToNodeId = new Map();
  const canonicalUrlToNodeId = new Map();
  const queue = [];

  await gotoRootAndReplay(page, options.startUrl, [], options);
  const initialContext = inferInitialContext(options.startUrl);
  const rootSnapshot = await collectSnapshot(page, options.sameHosts, options, {
    ...initialContext,
    pathLabels: initialContext.pathLabels || [],
    knownUrls: [],
  });
  const rootNode = makeNode('n0', 0, rootSnapshot, [], null, initialContext);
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
    const candidates = selectExplorationCandidates(node.clickables, options.maxAttemptsPerNode * 2);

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
        await clickCandidate(page, candidate, options);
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
        const childActionPath = [...inflateActionPath(node.actionPath), candidate];
        const childContext = deriveChildContext(node, candidate, childActionPath, tree.nodes);
        const childSnapshot = await collectSnapshot(page, options.sameHosts, options, childContext);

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
  await saveAgentCache(options);
  await browser.close();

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
  if (/智能投放|AIM/.test(candidate.text || '')) return true;
  return false;
}

function shouldUseFunctionDedupe(candidate) {
  const edgeType = candidate.agentEdgeType || candidate.edgeType || '';
  if (['open_picker', 'open_modal', 'expand_section', 'select_branch', 'select_tab'].includes(edgeType)) return false;
  return true;
}

function selectExplorationCandidates(clickables, limit) {
  const seen = new Map();
  const selected = [];
  for (const candidate of clickables || []) {
    const key = candidateAttemptKey(candidate);
    const count = seen.get(key) || 0;
    if (count >= attemptAllowance(candidate)) continue;
    seen.set(key, count + 1);
    selected.push(candidate);
    if (selected.length >= limit) break;
  }
  return selected;
}

function candidateAttemptKey(candidate) {
  const text = normalizeText(candidate.text, 80);
  const edgeType = candidate.agentEdgeType || candidate.edgeType || '';
  const href = candidate.href ? canonicalizeUrl(candidate.href) : '';
  return `${text}|${edgeType}|${href}`;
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
    source: item.source,
    activation: item.activation,
    score: item.score,
    inOverlay: item.inOverlay,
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
