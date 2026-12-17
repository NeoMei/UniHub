// Simplified Chinese for the self-hosted PostHog console. No external
// translations, network calls, persisted preferences or application state.
(() => {
  'use strict';
  if (!document.getElementById('root') || window.top !== window) return;
  const labels = {
    'Skip to content': '跳至内容', Apps: '应用', Files: '文件', Chat: '对话', Home: '首页',
    Activity: '活动', 'People and groups': '用户与群组', Starred: '收藏', 'See all products': '全部产品',
    'Product analytics': '产品分析', Dashboards: '数据看板', Dashboard: '数据看板', 'Web analytics': '网站分析',
    'Error tracking': '异常追踪', 'Session replay': '会话回放', Settings: '设置', More: '更多',
    Popular: '常用', 'AI observability': 'AI 可观测性', 'Replay vision': '回放分析', 'Feature flags': '功能开关',
    Experiments: '实验', Logs: '日志', 'AI engineering': 'AI 工程', Clusters: '聚类', Evaluations: '评估',
    'MCP analytics': 'MCP 分析', Playground: '调试场', Prompts: '提示词', Data: '数据',
    'Business intelligence': '商业智能', 'Business knowledge': '业务知识', 'Data catalog': '数据目录',
    Endpoints: '接口', 'SQL editor': 'SQL 编辑器', Monitoring: '监测', Metrics: '指标', Support: '支持',
    Tracing: '链路追踪', 'Product engineering': '产品工程', 'Early access features': '抢先体验',
    Heatmaps: '热力图', Surveys: '问卷', Messaging: '消息', Broadcasts: '群发', Transactional: '事务通知',
    Workflows: '工作流', Destinations: '数据目标', 'Event ingestion filtering': '事件接收过滤',
    'Managed migrations': '托管迁移', Sources: '数据源', Transformations: '数据转换', Schema: '数据结构',
    Actions: '操作', Annotations: '标注', 'Event definitions': '事件定义', 'SQL variables': 'SQL 变量',
    Tools: '工具', Notebooks: '笔记本', Skills: '技能', Toolbar: '工具栏', 'Web scripts': '网站脚本',
    'Quick start': '快速入门', 'Get started': '开始使用', 'Welcome to PostHog!': '欢迎使用 PostHog！',
    "We're setting up PostHog in your repo in the background. In the meantime, here's what you can do with it:":
      '正在后台为你的代码仓库配置 PostHog。现在可以先了解这些功能。',
    "Here's what your team has been working on.": '查看团队最近的工作。',
    'What you get with PostHog': 'PostHog 的主要功能',
    'One platform, one set of events. Click any product to see how it works.': '各项功能共用一套事件。点击下方任一功能了解详情。',
    'Insights, funnels, trends, and retention - understand exactly what users do in your product, with the events you already send.':
      '根据已上报的事件，通过趋势、漏斗和留存分析了解用户如何使用产品。',
    'Visitors, pageviews, and conversions on one simple dashboard. Like GA, without the pain - and no extra setup, ready for you to use.':
      '在一张看板上查看访客、浏览量和转化情况，无需额外配置。',
    'Lights, camera, action - watch real users move through your product and see exactly where they get stuck.':
      '回看用户的操作过程，找到使用中遇到的问题。',
    'Catch exceptions before your users tweet about them - errors grouped, triaged, and linked to the sessions that hit them.':
      '主动发现异常，将错误分组、分级并关联到发生异常的会话。',
    "Traces, costs, and latency for every LLM call - know what your AI is doing, and what it's costing you.":
      '查看每次大模型调用的链路、成本和延迟。',
    'Got questions? Ask PostHog AI': '有疑问？问问 PostHog AI',
    'Find anything in your data or ask how to use a feature': '查询数据或了解功能用法',
    'Suggested next steps': '推荐操作', 'Explore the project home': '查看项目首页',
    "See your team's dashboards and insights": '查看团队看板和分析报告', Docs: '文档',
    'Products your team uses': '团队正在使用的产品', 'Click to read the docs.': '点击查看文档。',
    'What your team has been doing': '团队动态', 'created an insight': '创建了分析报告',
    'created a dashboard': '创建了看板', 'Popular dashboards': '常用看板',
    "Don't show again": '不再显示', 'Start exploring': '开始探索', 'What can I help you with?': '想了解什么？',
    '/ for commands': '按 / 查看命令', 'Tab to search': '按 Tab 搜索', 'Ask PostHog AI': '询问 PostHog AI',
    'Find anomalies': '查找异常', 'Run a funnel analysis': '分析转化漏斗',
    'Conversion and drop-off across the Pirate Metrics (AARRR)': '查看 AARRR 各环节的转化与流失',
    'Find impactful errors': '查找影响较大的错误', 'The exceptions hitting the most users': '影响用户最多的异常',
    'Launch an NPS survey': '发起净推荐值问卷', 'Collect Net Promoter Score from your users': '收集用户净推荐值',
    'Pinned dashboards': '置顶看板', Recents: '最近访问', Analytics: '数据分析', Learn: '学习',
    'manage AI settings': '管理 AI 设置', 'Learn more': '了解更多',
    'PostHog AI uses third-party LLM providers (Alphabet, Anthropic, Microsoft, and OpenAI). Your data will not be used for training third-party models.':
      'PostHog AI 使用第三方大模型服务（Alphabet、Anthropic、Microsoft 和 OpenAI）。你的数据不会用于训练第三方模型。',
    "If you'd rather disable this feature,": '如需停用此功能，请',
    'New dashboard': '新建看板', 'Create dashboard': '创建看板', 'Create and manage your dashboards': '创建和管理数据看板',
    'All dashboards': '全部看板', 'My dashboards': '我的看板', 'Filter to:': '筛选条件', Pinned: '已置顶',
    Tags: '标签', Shared: '已共享', 'Created by': '创建人', Name: '名称', Folder: '文件夹', Created: '创建时间',
    'Last accessed at': '最近访问', 'You last viewed': '我上次查看', 'Move to folder': '移至文件夹',
    'Update tags': '更新标签', 'Delete selected': '删除所选项', 'Add to dashboard': '添加到看板',
    'No date range override': '沿用各报告的日期范围', 'grouped by': '分组间隔', "each insight's interval": '沿用各报告的间隔',
    'Subscribe': '订阅', Share: '分享', Customize: '自定义', Add: '添加', Filter: '筛选', Breakdown: '细分',
    'Explore events': '浏览事件', Events: '事件', Live: '实时', Sessions: '会话', Event: '事件',
    'Explore your events or see real-time events from your app or website.': '浏览应用或网站上报的历史事件和实时事件。',
    'Select an event': '选择事件', 'Property filters': '属性筛选', 'Filter out internal and test users': '排除内部用户和测试用户',
    'PostHog default view': 'PostHog 默认视图', 'Configure columns': '配置列', 'Open as new insight': '打开为新分析报告',
    Person: '用户', 'Url / Screen': '网址 / 屏幕', Library: '开发库', Time: '时间',
    'There are no matching events for this query': '没有符合条件的事件',
    'Try changing the date range, or pick another action, event or breakdown.': '请调整日期范围，或选择其他操作、事件或细分条件。',
    'Show last 24 hours': '查看最近 24 小时', 'Last hour': '最近 1 小时', 'Last 24 hours': '最近 24 小时',
    'Last 7 days': '最近 7 天', 'Last 30 days': '最近 30 天', 'Last 90 days': '最近 90 天',
    'Today': '今天', Yesterday: '昨天', 'This week': '本周', 'This month': '本月', 'Last month': '上月',
    'All time': '全部时间', 'Date range': '日期范围', 'Start date': '开始日期', 'End date': '结束日期',
    'Hourly': '按小时', Daily: '按天', Weekly: '按周', Monthly: '按月', 'Custom': '自定义',
    'All events': '全部事件', 'Event properties': '事件属性', 'Person properties': '用户属性',
    Funnels: '漏斗', Trends: '趋势', Retention: '留存', Paths: '路径', Stickiness: '黏性', Lifecycle: '生命周期',
    Insights: '分析报告', 'New insight': '新建分析报告', 'All insights': '全部报告', 'My insights': '我的报告',
    'Unique users': '独立用户', 'Total count': '总次数', 'Pageviews': '浏览量', Visitors: '访客',
    People: '用户', Groups: '群组', Cohorts: '用户分群', 'Persons': '用户', 'Recent activity': '最近活动',
    Properties: '属性', Description: '描述', 'Last seen': '最近出现', 'First seen': '首次出现',
    'Search': '搜索', 'Search...': '搜索…', 'Search dashboards': '搜索看板', 'Search events': '搜索事件',
    'Save': '保存', 'Save as': '另存为', Cancel: '取消', Clear: '清除', Reset: '重置', Refresh: '刷新',
    Reload: '重新加载', Export: '导出', Apply: '应用', Edit: '编辑', Delete: '删除', Pin: '置顶',
    Unpin: '取消置顶', 'Add filter': '添加筛选', 'Clear filters': '清空筛选', 'Show more': '显示更多',
    'Show less': '收起', Close: '关闭', 'Go back': '返回', Back: '返回', Next: '下一步', Previous: '上一步',
    'New': '新建', 'Create': '创建', 'Loading': '加载中', 'Loading...': '加载中…', 'Try again': '重试',
    'Log out': '退出登录', 'Sign out': '退出登录', 'Account': '账号', 'Account settings': '账号设置',
    'Project settings': '项目设置', 'Organization settings': '组织设置', 'Personal settings': '个人设置',
    'Organization': '组织', 'Project': '项目', 'Team': '团队', 'Members': '成员', 'Help': '帮助',
    'Page not found': '页面未找到', 'Not found': '未找到', 'It might be lost in space.': '找不到指定的页面。',
    'The page you were looking for is not here. Please use the navigation and try again.': '请从导航菜单重新打开页面。',
    'PostHog is taking longer than usual to load. This can happen right after a new version ships.':
      'PostHog 加载时间较长。刚发布新版本时可能出现这种情况。',
    'General': '常规', Customization: '个性化', 'Model preferences': '模型偏好', 'Agent instructions': '智能体指令',
    Products: '产品', 'AI gateway developer mode': 'AI 网关开发者模式', 'CSP reporting': '内容安全策略报告',
    'Data quality': '数据质量', 'Revenue analytics': '收入分析', 'Access control': '访问控制',
    'Activity logs': '活动日志', Approvals: '审批', Autocapture: '自动采集', Discussions: '讨论', Exports: '导出',
    Integrations: '集成', Privacy: '隐私', 'Project secret API keys': '项目私密 API 密钥',
    'Trusted workloads': '受信任的工作负载', 'Danger zone': '危险操作', Authentication: '身份认证',
    'CIMD verification tokens': 'CIMD 验证令牌', 'Managed reverse proxy': '托管反向代理',
    'OAuth applications': 'OAuth 应用', Roles: '角色', Security: '安全', 'Delete organization': '删除组织',
    User: '用户', Profile: '个人资料', 'Connected applications': '已连接的应用', 'Feature previews': '功能预览',
    Notifications: '通知', 'Personal API keys': '个人 API 密钥', 'Personal integrations': '个人集成',
    Reminders: '提醒', 'Delete account': '删除账号', 'Settings - General': '设置 · 常规',
    'Project token & ID': '项目令牌与 ID', 'Project token': '项目令牌', 'Project ID': '项目 ID',
    'Your project token and ID used to connect SDKs and APIs to this environment. Integrations often call the token your project API key.':
      '用于将 SDK 和 API 连接到此环境的项目令牌与 ID。集成工具通常将项目令牌称为项目 API 密钥。',
    'Write-only key for use in': '只写密钥，用于', 'client libraries': '客户端开发库',
    '. Safe to use in public apps.': '。可在公开应用中使用。', 'Use this ID in the': '在以下接口中使用此 ID',
    'SDK setup': 'SDK 接入', 'Choose an installation method': '选择安装方式',
    'Install PostHog in your app with Wizard, or set it up manually by following the instructions for your platform.':
      '使用向导为应用安装 PostHog，或按平台说明手动设置。',
    'You can either add the JavaScript snippet directly to your HTML or install the JavaScript SDK via your package manager.':
      '可以在 HTML 内直接添加 JavaScript 代码，也可以使用包管理器安装 JavaScript SDK。',
    'HTML snippet': 'HTML 代码', 'Add this snippet to your website within the': '将以下代码放到网站的',
    'tag. This can also be used in services like Google Tag Manager:': '标签中，也可在 Google Tag Manager 等服务中使用。',
    Feedback: '反馈', 'A catalog of all the people behind your events': '查看与事件关联的用户',
    'Save current view': '保存当前视图', 'There are no matching persons for this query': '没有符合条件的用户',
    'This page only shows': '此页面仅显示', 'identified persons': '已识别用户',
    Alerts: '提醒', History: '历史记录', 'All types': '所有类型', Favorites: '收藏',
    'Last modified': '最近修改', 'Last viewed': '最近查看', 'Last refreshed': '上次刷新',
    'Track, analyze, and experiment with user behavior.': '追踪和分析用户行为，开展产品实验。',
    'There are no matching rows for this query': '没有符合条件的记录', 'Showing one entry': '共 1 条记录',
    'Live events': '实时事件', 'Waiting for events…': '正在等待事件…', 'Pause': '暂停', 'Resume': '继续',
    'Stream live events directly in your terminal with': '在终端中接收实时事件，请使用',
    'recently active': '最近活跃的', recordings: '录制', 'Filter by event': '按事件筛选',
    'Filter by property': '按属性筛选', 'Person distinct ID': '用户唯一标识', 'URL / Screen': '网址 / 屏幕',
    'Search insights': '搜索报告', 'Search dashboards...': '搜索看板…', 'Search insights...': '搜索报告…',
    'Search events...': '搜索事件…', 'Search settings': '搜索设置', 'Search settings...': '搜索设置…',
  };
  const controls = [
    'button', 'label', 'summary', 'h1', 'h2', 'h3', 'th', 'thead', 'nav', 'header',
    '[role="tab"]', '[role="menuitem"]', '[role="tooltip"]', '[role="switch"]',
    'a.sr-only', 'a.button-primitive', 'a.Link', '.LemonBanner', '.LemonButton__content',
    '.LemonTabs__tab', '.LemonTable__header-content', '.LemonCheckbox', '.LemonSwitch',
    '.button-primitive', '.Settings', '[data-attr="welcome-dialog"]', '[data-attr="homepage-grid"]',
    '[data-attr="insight-empty-state"]', '[data-attr^="settings-menu-item"]',
  ].join(',');
  // Never localize the contents of reports, event/property values, queries,
  // account names, editable fields or recordings, even if they match a label.
  const excluded = [
    'script', 'style', 'noscript', 'template', 'pre', 'code', 'kbd', 'svg', 'canvas', 'iframe',
    'input:not([type="search"])', 'textarea', 'select', 'option', '[contenteditable]', '[role="textbox"]', '.monaco-editor',
    'tbody tr:not(.LemonTable__empty-state)', 'td:not(.LemonTable__empty-state > td)', '[role="gridcell"]', '.ph-no-capture', '.LemonTag', '.PropertyValue',
    '.replayer-wrapper', '[data-attr="dashboard-name"]',
    '[data-attr="insight-card-title"]', '[data-attr="new-account-menu-button"]',
    '[data-attr="homepage-grid-recent"]', '[data-attr="homepage-grid-dashboard"]', '[data-attr^="event-name"]:not([data-attr="event-name-box"])', '[data-attr^="property-value"]',
    '[data-attr^="dashboard-title"]', '[data-attr^="insight-name"]',
  ].join(',');
  const lookup = key => Object.hasOwn(labels, key) ? labels[key] : null;
  function text(node) {
    const element = node.parentElement;
    const value = node.data;
    if (!element || value.length > 300 || !/[A-Za-z]/.test(value)) return;
    const key = value.trim().replace(/\s+/g, ' ');
    let translated = lookup(key);
    if (!translated && /^Hello [^\n]+$/.test(key) && element.matches('h2')) {
      translated = '你好，' + key.slice(6);
    }
    if (!translated && key.startsWith('Welcome') && element.closest('[data-attr="welcome-dialog"] .LemonModal__header')) {
      if (key.startsWith('Welcome to ')) translated = '欢迎加入 ' + key.slice(11);
      if (key.startsWith('Welcome, ')) translated = '欢迎你，' + key.slice(9);
    }
    if (!translated || element.closest(excluded)) return;
    if (element.closest('.InsightViz, .InsightCard') &&
      !element.closest('[data-attr="insight-empty-state"], .LemonTable__footer')) return;
    if (!['Select an event', 'Filter by event'].includes(key) && element.closest('[data-attr="event-name-box"]')) return;
    if (!element.closest(controls) && !['Filter to:', 'Last refreshed', 'grouped by',
      'recently active', 'recordings', 'Waiting for events…'].includes(key)) return;
    node.data = value.replace(value.trim(), () => translated);
  }
  function attributes(element) {
    if (!element.matches('button,a,input[type="search"],[role="button"]') || element.closest(excluded)) return;
    for (const name of ['aria-label', 'title', 'placeholder']) {
      const label = element.getAttribute(name);
      const translated = label && lookup(label);
      if (translated) element.setAttribute(name, translated);
    }
  }
  function localize(root) {
    if (root.nodeType === Node.TEXT_NODE) return text(root);
    if (root.nodeType !== Node.ELEMENT_NODE || root.closest(excluded)) return;
    attributes(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.nodeType === Node.ELEMENT_NODE && node.matches(excluded)
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) text(node);
      else attributes(node);
    }
  }
  document.documentElement.lang = 'zh-CN';
  localize(document.body);
  // PostHog mounts dialogs outside #root. Only visit newly inserted subtrees
  // and changed labels, preserving React node identity and event handlers.
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'characterData') text(record.target);
      else if (record.type === 'attributes') attributes(record.target);
      else for (const node of record.addedNodes) if (node.isConnected) localize(node);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true,
    attributeFilter: ['aria-label', 'title', 'placeholder'] });
  function title() {
    const parts = document.title.split(' • ');
    if (parts.at(-1) !== 'PostHog') return;
    const name = lookup(parts.at(-2));
    if (name) {
      parts[parts.length - 2] = name;
      document.title = parts.join(' • ');
    }
  }
  title();
  new MutationObserver(title).observe(document.head, { childList: true, subtree: true, characterData: true });
})();
