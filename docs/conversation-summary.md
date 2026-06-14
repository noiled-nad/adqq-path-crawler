# Tencent Ads Path Crawler Conversation Summary

Date: 2026-06-14

## Goal

Build a local crawler that can explore Tencent Ads (`ad.qq.com`) paths from a logged-in browser state and produce a reusable path tree / function graph for matching "where is this feature?" queries.

The crawler should safely discover:

- ordinary page/module navigation
- SPA state changes under the same URL
- tab/branch changes
- picker/dropdown/modal states
- create-flow configuration screens
- blocked terminal actions such as submit/save/publish/final create
- permission boundaries such as authorization entry points

It must not actually submit, save, publish, create, delete, recharge, authorize, or perform other write actions.

## Current Architecture

The current design is not a full Computer Use Agent. It is split into:

```text
Crawler core:
  login state reuse
  snapshot collection
  candidate extraction
  rule safety gate
  action replay
  click execution
  state signature / dedupe
  path tree persistence

LLM agent:
  current-node candidate classifier
  short JSON ranking output
```

The LLM only sees a compact current-node summary plus compact candidates. It does not receive or manage the full tree, known URLs, signatures, full body text, or action history.

## LLM Contract

Prompt version:

```text
candidate-ranker-v3-markov-shortcodes
```

The LLM returns sparse short-code JSON:

```json
{"v":3,"items":[{"id":"c1","d":"k","q":9,"e":"branch","r":"s","p":1}]}
```

Codes:

```text
d: k|l|d = keep / later / drop
q: 0..9 value
e: nav|wiz|branch|tab|modal|picker|perm|expand|step|filter|low|unk
r: s|dry|perm|low|unsafe
p: 1|0 promote to child node
```

This fixed prior DeepSeek JSON truncation issues caused by long schemas and too many per-candidate fields.

## Important Safety Rules

Permanent write-like actions are blocked:

- submit / save / confirm / publish / final create
- delete / remove
- pay / recharge / purchase
- authorize / bind / unbind
- launch / start delivery

`dry-create` allows entering a create flow to inspect configuration states, but still blocks terminal write actions. Examples:

- `提交并新建创意` is recorded as `blocked_terminal_write`.
- `视频号授权` is recorded as `permission_boundary`.

## What Worked

Focused validation on the AIM new project page found these nodes:

```text
推直播间
推商品
短直双开
商品聚合页
视频号直播
更多设置
请选择视频号
```

Query tests succeeded:

```text
短直双开在哪里 -> 短直双开
推商品怎么新建项目 -> 推商品
视频号授权在哪里 -> 请选择视频号
新建项目里的提交并新建创意在哪里 -> 更多设置
```

The `请选择视频号` picker records `视频号授权` as a permission boundary without clicking it.

## Overfitting Check

`https://ad.qq.com/atlas/70296195/tool/index` was used as a rough validation page. The crawler did not incorrectly apply create-flow branch logic to the tools page.

However, it exposed a general issue: global top navigation can outrank main-content tool cards. This should be handled by DOM-aware region/group classification:

```text
global_nav
side_nav
main_content
card/list item
form group
modal/picker
```

## DOM / Scrolling Fix

The initial crawler only collected elements inside the current viewport. This could miss long-page elements that are already rendered in the DOM but require scrolling to see.

The snapshot logic was changed from viewport-visible collection to rendered-DOM collection:

- `isRendered`: display/visibility/opacity/size checks
- `isInViewport`: viewport membership
- candidates now include `inViewport`
- source renamed from `visible_clickable` to `rendered_clickable`

Validation on `tool/index` root-only snapshot:

```text
old viewport logic: 13 candidates
new rendered DOM logic: 19 candidates
off-viewport candidates found: 6
```

Off-viewport tool entries included:

- 关键词推荐工具
- 搜索流量分析
- 推广实况
- 搜索投放全局配置
- 搜索投放客户端
- 品牌库存预估

This does not yet solve lazy-loaded or virtual-list content that is not in the DOM until actual scrolling.

## Current Known Defects

1. No scroll sweep yet
   - Rendered off-viewport elements are now captured.
   - Lazy-loaded / virtual-list elements still require actual scroll harvesting.

2. DOM hierarchy is not semantic enough
   - The crawler sees individual clickables.
   - It should next infer DOM groups, sibling actions, nearest heading/label, and region.

3. Global navigation mixes into module subtrees
   - For full-site maps this is acceptable.
   - For module-scoped maps, top nav should be separated from main-content feature cards.

4. Function graph still needs stronger merge rules
   - Same branch under different transient contexts can become multiple nodes.
   - This is useful for raw tree coverage but noisy for query-facing graph output.

5. Full root crawl was started as a stress test and stopped manually
   - It found top-level modules and AIM create-flow branches.
   - It was interrupted before completion at the user's request.

## Suggested Next Steps

1. Add DOM-aware region/group extraction.
2. Add scroll sweep for body and inner scroll containers.
3. Separate full-site global navigation map from module-local feature maps.
4. Build a post-processing merge layer for equivalent functional nodes.
5. Add an evaluation set of representative URLs and queries to track overfitting.
