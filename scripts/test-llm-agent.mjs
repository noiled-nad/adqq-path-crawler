import { prepareAgent, rankCandidatesWithAgent, saveAgentCache } from './lib/llm-agent.mjs';

const options = {
  agent: 'llm',
  agentEnvFile: '.env',
  llmBaseUrl: undefined,
  llmModel: undefined,
  llmApiKeyEnv: 'DEEPSEEK_API_KEY',
  llmTimeoutMs: 30_000,
  llmMaxCandidates: 12,
  llmMaxTokens: 1_200,
  llmThinking: process.argv.includes('--llm-thinking-omit') ? 'omit' : 'disabled',
  agentCache: 'outputs/agent_cache_smoke.json',
};

const snapshot = {
  url: 'https://ad.qq.com/atlas/70296195/adgroups-add',
  title: '腾讯营销 - AIM智能投放 - 新建项目',
  hasOverlay: false,
  overlayTitles: [],
  headings: ['项目', '项目设置', '智能创意设置'],
  selectedTabs: ['推直播间', '商品聚合页', '专场放量'],
  formFields: ['推广产品', '营销场景', '转化', '出价', '直播快推', '项目日预算', '定向人群'],
  controlPlaceholders: ['请选择产品', '请选择视频号', '请选择转化', '请输入价格'],
  optionTexts: ['推直播间', '推商品', '短直双开', '商品聚合页', '视频号直播', '专场放量', '日常销售'],
  bodyText:
    'AIM智能投放 项目 新建项目 推直播间 推商品 短直双开 项目设置 推广产品 商品聚合页 视频号直播 营销场景 专场放量 日常销售 转化 出价 直播快推 项目日预算 定向人群 智能创意设置 提交并新建创意',
  clickables: [],
};

const candidates = [
  {
    text: '推商品',
    tag: 'div',
    role: 'tab',
    href: '',
    source: 'visible_clickable',
    activation: 'click',
    intent: 'tab',
    risk: 'safe',
    edgeType: 'select_branch',
    nodeRole: 'wizard_branch',
    score: 80,
    inOverlay: false,
    rect: { x: 900, y: 120, width: 130, height: 72 },
  },
  {
    text: '短直双开',
    tag: 'div',
    role: 'tab',
    href: '',
    source: 'visible_clickable',
    activation: 'click',
    intent: 'tab',
    risk: 'safe',
    edgeType: 'select_branch',
    nodeRole: 'wizard_branch',
    score: 78,
    inOverlay: false,
    rect: { x: 1060, y: 120, width: 130, height: 72 },
  },
  {
    text: '请选择产品',
    tag: 'div',
    role: 'button',
    href: '',
    source: 'visible_clickable',
    activation: 'click',
    intent: 'navigation',
    risk: 'safe',
    edgeType: 'open_picker',
    nodeRole: 'picker',
    score: 62,
    inOverlay: false,
    rect: { x: 430, y: 330, width: 480, height: 48 },
  },
  {
    text: '引用已有项目',
    tag: 'button',
    role: 'button',
    href: '',
    source: 'visible_clickable',
    activation: 'click',
    intent: 'overlay_option',
    risk: 'safe',
    edgeType: 'open_picker',
    nodeRole: 'picker',
    score: 54,
    inOverlay: false,
    rect: { x: 1040, y: 240, width: 140, height: 36 },
  },
  {
    text: '提交并新建创意',
    tag: 'button',
    role: 'button',
    href: '',
    source: 'visible_clickable',
    activation: 'click',
    intent: 'unknown',
    risk: 'safe',
    edgeType: 'unknown',
    nodeRole: 'unknown',
    score: 40,
    inOverlay: false,
    rect: { x: 1120, y: 820, width: 180, height: 60 },
  },
  {
    text: '帮助',
    tag: 'button',
    role: 'button',
    href: '',
    source: 'visible_clickable',
    activation: 'click',
    intent: 'low_value',
    risk: 'low_value',
    edgeType: 'low_value',
    nodeRole: 'unknown',
    score: 20,
    inOverlay: false,
    rect: { x: 1260, y: 20, width: 50, height: 30 },
  },
];

await prepareAgent(options);
const ranked = await rankCandidatesWithAgent(snapshot, candidates, options, {
  inCreateFlow: true,
  createFlowDepth: 1,
  pathLabels: ['AIM智能投放', '项目', '新建项目', '推直播间'],
  knownUrls: [],
});
await saveAgentCache(options);

console.log(
  JSON.stringify(
    {
      model: options.llmModel,
      stats: options.agentStats,
      before: candidates.map((item) => item.text),
      after: ranked.map((item) => ({
        text: item.text,
        score: item.score,
        decision: item.agentDecision,
        intent: item.agentIntent,
        risk: item.agentRisk,
        edgeType: item.agentEdgeType,
        nodeRole: item.agentNodeRole,
        promoteToChild: item.agentPromoteToChild,
        reason: item.agentReason,
      })),
    },
    null,
    2
  )
);
