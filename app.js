/* MobileWork 项目协同 · 高保真桌面客户端交互引擎（零外部依赖，兼容门户 iframe 与 Chrome file://） */
(function () {
  'use strict';

  var STORAGE_KEY = 'mw_phase1_proto_state_v7';
  var ENGINE_OPTIONS = ['MobileWork', 'Claude Code', 'Codex', 'OpenClaw'];
  // 每次刷新原型自动恢复最佳初始展示状态（不再从 sessionStorage 还原旧状态）
  var state = window.MW_INITIAL_DATA();
  var modalState = null; // { kind, ... }
  var memberPopoverOpen = false;
  var roleGuideOpen = false;
  var accountPopoverOpen = false;
  var projCardMenuId = null;
  var assetRowMenuId = null;
  var chatMentionOpen = false;
  var chatCompMenu = null; // null | 'expert' | 'skills' | 'tools'
  var tdMentionOpen = false;
  var expertDropdownKey = null; // null | 'engine:<id>' | 'host:<id>'
  var scanningHostId = null;
  var expertAiDiagnosis = '';
  var toastTimer = null;
  var threadCtxMenu = null; // { threadId, x, y, subOpen }
  var notifyCards = []; // 按群聚合的通知条目：[{ id, projectId, threadId, msgId, projectName, threadName, sender, type, label, summary, mergedCount, time, createdAt }]
  var notifyCollapsed = false; // false: 极简聚合微展开态 | true: 单行灵动胶囊态
  var notifyAutoCollapseTimer = null;
  var notifyAutoCollapseActive = false;
  var notifyCollapseRemainingMs = 2000;
  var notifyCollapseStartedAt = 0;
  var notifyWaveRunId = 0;
  var notifyHoverPaused = false;
  var notifyCardTimers = {};
  var chatHighlightMsgId = null;
  var chatHighlightTimer = null;
  var chatBelowNewCountByThread = {};
  var chatScrollTopByThread = {};
  var chatIsAtBottomByThread = {};
  var chatPendingScroll = null; // null | { kind: 'bottom' } | { kind: 'preserve', top: number } | { kind: 'msg', msgId: string }
  var audioCtx = null;
  var nextId = computeMaxNextId(state);

  function loadSavedState() {
    try {
      var raw = window.sessionStorage && window.sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (
        parsed &&
        Array.isArray(parsed.projects) &&
        Array.isArray(parsed.tasks) &&
        parsed.configRailByTab &&
        Array.isArray(parsed.hosts) &&
        parsed.hosts[0] &&
        Array.isArray(parsed.hosts[0].harnesses)
      ) {
        return parsed;
      }
    } catch (e) {}
    return null;
  }

  function persistState() {
    try {
      if (window.sessionStorage) {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }
    } catch (e) {}
  }

  function computeMaxNextId(st) {
    var max = 300;
    try {
      (st.tasks || []).forEach(function (t) {
        var m = String(t.id || '').match(/(\d+)$/);
        if (m) max = Math.max(max, Number(m[1]));
      });
    } catch (e) {}
    return max + 5;
  }

  var isEmbed = false;
  try {
    var qs = new URLSearchParams(window.location.search);
    isEmbed = qs.get('embed') === '1' || window.self !== window.top;
    if (isEmbed) document.body.classList.add('is-embed');
    applyRouteParams({
      view: qs.get('view'),
      project: qs.get('project'),
      tab: qs.get('tab'),
      mode: qs.get('mode'),
      expTab: qs.get('expTab'),
      annotate: qs.get('annotate'),
      user: qs.get('user'),
    }, true);
  } catch (e) {}

  function applyRouteParams(p, silent) {
    if (!p) return;
    if (p.user && state.users.some(function (u) { return u.id === p.user; })) {
      state.currentUserId = p.user;
    }
    if (p.project && isProjectVisibleToUser(getProjectById(p.project), state.currentUserId)) {
      state.activeProjectId = p.project;
    }
    if (p.view) {
      var validViews = ['projects', 'inbox', 'experts', 'project', 'personal-chat', 'personal-space', 'automation', 'knowledge'];
      if (validViews.indexOf(p.view) !== -1) state.activeView = p.view;
    }
    if (p.tab) {
      if (p.tab === 'config') {
        // 兼容历史参数：打开项目资产并展开右侧配置栏
        state.activeProjectTab = 'assets';
        state.configRailByTab.assets = true;
        if (!p.view) state.activeView = 'project';
      } else if (['chat', 'tasks', 'assets', 'activity'].indexOf(p.tab) !== -1) {
        state.activeProjectTab = p.tab;
        if (!p.view) state.activeView = 'project';
      }
    }
    if (p.mode === 'kanban' || p.mode === 'blueprint') {
      state.taskViewMode = p.mode;
    }
    if (p.expTab && ['mine', 'runtimes', 'others', 'tools'].indexOf(p.expTab) !== -1) {
      state.expertsSubTab = p.expTab;
    }
    if (p.annotate === '1' || p.annotate === true) {
      state.annotateMode = true;
    } else if (p.annotate === '0' || p.annotate === false) {
      state.annotateMode = false;
    }
    ensureActiveProjectAccess();
    syncAnnotClass();
    if (!silent) {
      closeModal();
      clearToast();
      renderAll();
    }
  }

  function syncAnnotClass() {
    document.body.classList.toggle('is-annot-on', !!state.annotateMode);
    var dot = document.getElementById('popoverAnnotDot');
    var txt = document.getElementById('popoverAnnotText');
    if (dot) dot.classList.toggle('is-on', !!state.annotateMode);
    if (txt) txt.textContent = state.annotateMode ? '关闭原稿改动标注' : '开启原稿改动标注';
  }

  function notifyHostState() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          type: 'mw-phase1-state',
          view: state.activeView,
          project: state.activeProjectId,
          tab: state.activeProjectTab,
          mode: state.taskViewMode,
          annotate: state.annotateMode,
          userId: state.currentUserId,
          userName: currentUser().name,
        }, '*');
      }
    } catch (e) {}
  }

  window.addEventListener('message', function (ev) {
    var data = ev && ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'mw-phase1-nav') {
      applyRouteParams(data, false);
    } else if (data.type === 'mw-phase1-reset') {
      resetAllData();
    } else if (data.type === 'mw-phase1-annot') {
      state.annotateMode = !!data.enabled;
      syncAnnotClass();
      if (!state.annotateMode) closeAnnotPopover();
      renderAll();
    } else if (data.type === 'mw-phase1-user' && data.userId) {
      switchCurrentUser(data.userId);
    }
  });

  function resetAllData() {
    try { if (window.sessionStorage) window.sessionStorage.removeItem(STORAGE_KEY); } catch (e) {}
    var keepEmbed = isEmbed;
    state = window.MW_INITIAL_DATA();
    nextId = computeMaxNextId(state);
    modalState = null;
    memberPopoverOpen = false;
    accountPopoverOpen = false;
    projCardMenuId = null;
    assetRowMenuId = null;
    chatMentionOpen = false;
    chatCompMenu = null;
    expertDropdownKey = null;
    scanningHostId = null;
    expertAiDiagnosis = '';
    if (keepEmbed) document.body.classList.add('is-embed');
    syncAnnotClass();
    closeModal();
    closeAnnotPopover();
    renderAll();
    showToast('已恢复初始演示数据');
  }

  /* ==========================================================================
     基础工具函数与权限边界（多账号严格隔离）
     ========================================================================== */
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getUser(id) {
    return state.users.find(function (u) { return u.id === id; }) || { id: id, name: '成员', title: '', color: 'is-slate' };
  }
  function currentUser() { return getUser(state.currentUserId); }
  function getProjectById(id) {
    return state.projects.find(function (p) { return p.id === id; }) || null;
  }
  function isProjectVisibleToUser(proj, uid) {
    var id = uid || state.currentUserId;
    return !!(proj && Array.isArray(proj.members) && proj.members.some(function (m) { return m.userId === id; }));
  }
  function visibleProjects(uid) {
    var id = uid || state.currentUserId;
    return state.projects.filter(function (p) { return isProjectVisibleToUser(p, id); });
  }
  function getProject(id) {
    var p = getProjectById(id);
    if (p && isProjectVisibleToUser(p, state.currentUserId)) return p;
    var vis = visibleProjects();
    return vis[0] || null;
  }
  function ensureActiveProjectAccess() {
    var p = getProjectById(state.activeProjectId);
    if (!p || !isProjectVisibleToUser(p, state.currentUserId)) {
      var vis = visibleProjects();
      state.activeProjectId = vis.length ? vis[0].id : null;
      if (state.activeView === 'project') {
        state.activeView = 'projects';
      }
    }
  }
  function getMemberRole(proj, userId) {
    var uid = userId || state.currentUserId;
    var m = proj && proj.members.find(function (x) { return x.userId === uid; });
    return m ? m.role : null;
  }
  function roleText(role) {
    return role === 'owner' ? '所有者' : (role === 'admin' ? '管理员' : '成员');
  }
  function isProjectOwner(proj, userId) {
    return getMemberRole(proj, userId) === 'owner';
  }
  function isProjectAdmin(proj, userId) {
    var r = getMemberRole(proj, userId);
    return r === 'owner' || r === 'admin';
  }
  function getExpert(id) {
    return state.experts.find(function (e) { return e.id === id; });
  }
  function getUserSingleExperts(uid) {
    return state.experts.filter(function (e) { return e.ownerId === uid && !e.isSquad; });
  }
  function resolveSquadRuntime(sq) {
    var ids = Array.isArray(sq && sq.memberIds) ? sq.memberIds : [];
    var seen = {};
    var members = [];
    ids.forEach(function (id) {
      if (seen[id]) return;
      var ex = getExpert(id);
      if (ex && !ex.isSquad && ex.ownerId === sq.ownerId) {
        seen[id] = true;
        members.push(ex);
      }
    });
    var leader = members.find(function (m) { return m.id === sq.leaderId; }) || members[0] || null;
    if (leader) {
      members = [leader].concat(members.filter(function (m) { return m.id !== leader.id; }));
    }
    var offlineMembers = [];
    var engines = [];
    members.forEach(function (m) {
      var h = getHost(m.hostId);
      if (h && h.status !== 'online') offlineMembers.push(m);
      if (m.engine && engines.indexOf(m.engine) === -1) engines.push(m.engine);
    });
    var status = 'online';
    if (members.length && offlineMembers.length === members.length) status = 'offline';
    else if (offlineMembers.length > 0) status = 'partial';
    return {
      leader: leader,
      members: members,
      offlineMembers: offlineMembers,
      engines: engines,
      status: status,
    };
  }
  function getExpertAvailability(ex) {
    if (!ex) return { status: 'online', label: '在线', tagClass: 'mw-tag-green', offlineMembers: [] };
    if (ex.isSquad) {
      var rt = resolveSquadRuntime(ex);
      if (rt.status === 'offline') return { status: 'offline', label: '离线', tagClass: 'mw-tag-red', offlineMembers: rt.offlineMembers };
      if (rt.status === 'partial') return { status: 'partial', label: '部分离线', tagClass: 'mw-tag-amber', offlineMembers: rt.offlineMembers };
      var unreadyMembers = rt.members.filter(function (m) { return !!getExpertEngineIssue(m); });
      if (unreadyMembers.length) return { status: 'unready', label: '引擎待就绪', tagClass: 'mw-tag-amber', offlineMembers: [] };
      return { status: 'online', label: '在线', tagClass: 'mw-tag-green', offlineMembers: [] };
    }
    var host = getHost(ex.hostId);
    var on = !host || host.status === 'online';
    if (!on) return { status: 'offline', label: '离线', tagClass: 'mw-tag-red', offlineMembers: [ex] };
    var issue = getExpertEngineIssue(ex);
    if (issue) return { status: 'unready', label: '待引擎就绪', tagClass: 'mw-tag-amber', offlineMembers: [] };
    return { status: 'online', label: '在线', tagClass: 'mw-tag-green', offlineMembers: [] };
  }
  function expertUsesHost(ex, hostId) {
    if (!ex) return false;
    if (!ex.isSquad) return ex.hostId === hostId;
    return resolveSquadRuntime(ex).members.some(function (m) { return m.hostId === hostId; });
  }
  function getHost(id) {
    return state.hosts.find(function (h) { return h.id === id; });
  }
  function getAvailableHostsForUser(uid) {
    var id = uid || state.currentUserId;
    return state.hosts.filter(function (h) { return h.kind === 'cloud' || h.ownerId === id; });
  }
  function getUserLocalHosts(uid) {
    var id = uid || state.currentUserId;
    return state.hosts.filter(function (h) { return h.kind === 'local' && h.ownerId === id; });
  }
  function getUserCurrentLocalHost(uid) {
    var locals = getUserLocalHosts(uid);
    return locals.find(function (h) { return h.isCurrentDevice; }) || locals[0] || null;
  }
  function getHostHarnesses(host) {
    return (host && Array.isArray(host.harnesses)) ? host.harnesses : [];
  }
  function getHarnessEntry(host, engineKey) {
    return getHostHarnesses(host).find(function (item) {
      return item.engineKey === engineKey || item.displayName === engineKey;
    }) || null;
  }
  function getHostReadyHarnesses(host) {
    return getHostHarnesses(host).filter(function (item) { return item.state === 'ready'; });
  }
  function getHarnessStateMeta(st, isCloud) {
    if (st === 'ready') return { label: '已就绪', shortReason: '', dotClass: 'is-online', tagClass: 'mw-tag-green' };
    if (st === 'needs_auth') return { label: '待登录鉴权', shortReason: isCloud ? '待绑定账号鉴权' : '待本机登录鉴权', dotClass: 'is-amber', tagClass: 'mw-tag-amber' };
    if (st === 'not_installed') return { label: '未安装', shortReason: '本机未安装', dotClass: 'is-muted', tagClass: '' };
    return { label: '已停用', shortReason: '已停用', dotClass: 'is-muted', tagClass: '' };
  }
  function getExpertEngineIssue(ex) {
    if (!ex || ex.isSquad) return null;
    var host = getHost(ex.hostId);
    if (!host || host.status !== 'online') return null;
    var hEntry = getHarnessEntry(host, ex.engine);
    if (hEntry && hEntry.state === 'ready') return null;
    var readyList = getHostReadyHarnesses(host);
    var reason = hEntry ? getHarnessStateMeta(hEntry.state, host.kind === 'cloud').shortReason : '目标端未纳管该引擎';
    return {
      host: host,
      harness: hEntry,
      reason: reason || '未就绪',
      fallbackEngine: readyList.length ? readyList[0].engineKey : 'MobileWork',
      fallbackName: readyList.length ? readyList[0].displayName : 'MobileWork 内置',
    };
  }
  function formatEngineDisplayName(engineKey, host) {
    var entry = host ? getHarnessEntry(host, engineKey) : null;
    if (entry && entry.displayName) return entry.displayName;
    if (engineKey === 'MobileWork') return 'MobileWork 内置';
    return engineKey || 'MobileWork 内置';
  }
  function getTool(id) {
    return state.toolsCatalog.find(function (t) { return t.id === id; });
  }
  function getSkill(id) {
    return state.skillsCatalog.find(function (s) { return s.id === id; });
  }
  function getExpertTemplate(id) {
    return state.expertTemplates.find(function (et) { return et.id === id; });
  }
  function getTask(id) {
    return state.tasks.find(function (t) { return t.id === id; });
  }
  function expertDisplayName(ex) {
    if (!ex) return '未指定专家';
    return ex.baseName + ' · ' + getUser(ex.ownerId).name;
  }
  function canOperateTaskExecution(task, uid) {
    var id = uid || state.currentUserId;
    if (!task) return false;
    if (task.executorType === 'human') return task.executorId === id;
    if (task.executorType === 'expert') {
      var ex = getExpert(task.executorId);
      return !!(ex && ex.ownerId === id);
    }
    return false;
  }
  function canReopenTask(task, proj, uid) {
    var id = uid || state.currentUserId;
    return !!(task && (task.ownerId === id || isProjectAdmin(proj, id)));
  }

  function addActivity(projectId, actor, text, opts) {
    opts = opts || {};
    var rel = Array.isArray(opts.relatedUserIds) ? opts.relatedUserIds.slice() : [state.currentUserId];
    if (opts.actorId && rel.indexOf(opts.actorId) === -1) rel.push(opts.actorId);
    state.activities.unshift({
      id: 'act-' + (++nextId),
      projectId: projectId,
      actorId: opts.actorId !== undefined ? opts.actorId : state.currentUserId,
      actor: actor,
      relatedUserIds: rel,
      time: '刚刚',
      text: text,
      chip: opts.chip || '',
      targetTaskId: opts.targetTaskId || null,
      targetAssetId: opts.targetAssetId || null,
    });
  }

  function nowTime() {
    var d = new Date();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return '今天 ' + hh + ':' + mm;
  }

  function clearToast() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    var root = document.getElementById('toastRoot');
    if (root) root.innerHTML = '';
  }

  function showToast(msg, isWarn) {
    clearToast();
    var root = document.getElementById('toastRoot');
    if (!root) return;
    root.innerHTML =
      '<div class="mw-toast-pill">' +
        '<span class="mw-toast-icon' + (isWarn ? ' is-warn' : '') + '">' + (isWarn ? '!' : '✓') + '</span>' +
        '<span>' + esc(msg) + '</span>' +
      '</div>';
    toastTimer = setTimeout(clearToast, 2600);
  }

  function switchCurrentUser(uid) {
    if (!state.users.some(function (u) { return u.id === uid; })) return;
    state.currentUserId = uid;
    accountPopoverOpen = false;
    memberPopoverOpen = false;
    projCardMenuId = null;
    assetRowMenuId = null;
    chatMentionOpen = false;
    chatCompMenu = null;
    expertDropdownKey = null;
    scanningHostId = null;
    expertAiDiagnosis = '';
    state.selectedAssetIds = [];
    closeModal();
    ensureActiveProjectAccess();
    renderAll();
    showToast('已切换账号：' + currentUser().name);
  }

  function annotPinHtml(key) {
    var info = state.annotations && state.annotations[key];
    if (!info) return '';
    var cls = info.kind === '新增' ? 'mw-annot-pin is-add' : 'mw-annot-pin';
    return '<button type="button" class="' + cls + '" data-open-annot="' + esc(key) + '" title="查看与原设计对比">' + esc(info.kind) + '</button>';
  }

  function openAnnotPopover(key) {
    var info = state.annotations && state.annotations[key];
    if (!info) return;
    var box = document.getElementById('annotPopover');
    if (!box) return;
    box.innerHTML =
      '<div class="mw-annot-banner-body">' +
        '<span class="mw-annot-banner-title">[' + esc(info.kind) + '] ' + esc(info.title) + '</span>' +
        '<span class="mw-annot-inline-item"><strong>原有设计：</strong>' + esc(info.oldWay) + '</span>' +
        '<span class="mw-annot-inline-item"><strong>本次优化：</strong>' + esc(info.newWay) + '</span>' +
      '</div>' +
      '<button type="button" class="mw-modal-close" id="closeAnnotBtn" title="收起说明">×</button>';
    box.classList.remove('hidden');
    var btn = document.getElementById('closeAnnotBtn');
    if (btn) btn.onclick = closeAnnotPopover;
  }

  function closeAnnotPopover() {
    var box = document.getElementById('annotPopover');
    if (box) box.classList.add('hidden');
  }

  function fileSvgIcon(type) {
    var map = {
      word: { bg: '#e8f4ff', color: '#1675cc', path: '<path d="M3 2.5h6.5L13 6v7.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 8.5h6M5 11h4.5M9.5 2.5V6H13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' },
      excel: { bg: '#ecfdf5', color: '#059669', path: '<rect x="2.2" y="2.5" width="11.6" height="11" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.2 6.2h11.6M6.5 6.2v7.3M10 6.2v7.3" fill="none" stroke="currentColor" stroke-width="1.2"/>' },
      pdf: { bg: '#fff1f0', color: '#cf1322', path: '<path d="M3 2.5h6.5L13 6v7.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 10.5v-3h1.5a1.1 1.1 0 0 1 0 2.2H5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' },
      md: { bg: '#f3effe', color: '#6d28d9', path: '<rect x="2" y="3" width="12" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 10V6l2 2.2L8.5 6v4M11 6v4m0 0l-1.3-1.3M11 10l1.3-1.3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>' },
    };
    var cfg = map[type] || map.word;
    return '<span class="mw-file-svg" style="background:' + cfg.bg + ';color:' + cfg.color + '"><svg viewBox="0 0 16 16">' + cfg.path + '</svg></span>';
  }

  /* ==========================================================================
     聚合「待我处理」队列（按当前登录账号可见项目与角色严格过滤）
     ========================================================================== */
  function getInboxItemsForCurrentUser() {
    var uid = state.currentUserId;
    var list = [];

    // 1. 待我验收
    state.tasks.forEach(function (t) {
      var proj = getProjectById(t.projectId);
      if (!isProjectVisibleToUser(proj, uid)) return;
      if (t.status === 'review' && t.ownerId === uid) {
        var execLabel = t.executorType === 'expert' ? expertDisplayName(getExpert(t.executorId)) : getUser(t.executorId).name;
        list.push({
          id: 'rev-' + t.id,
          type: 'review',
          typeLabel: '待验收',
          badgeCls: 'mw-tag-amber',
          projectId: t.projectId,
          projectName: proj.name,
          taskId: t.id,
          title: t.title,
          summary: '执行者：' + execLabel + ' ｜ 交付物 ' + t.artifacts.length + ' 份',
          time: t.updatedAt || '刚刚',
        });
      }
    });

    // 2. 发送前确认 & 入项申请
    state.inboxExtraItems.forEach(function (item) {
      if (item.status !== 'pending') return;
      var proj = getProjectById(item.projectId);
      if (!isProjectVisibleToUser(proj, uid)) return;
      var visible = item.assigneeId === uid || (item.type === 'join' && isProjectAdmin(proj, uid));
      if (!visible) return;
      list.push({
        id: item.id,
        type: item.type,
        typeLabel: item.type === 'outbound' ? '发送前确认' : '入项申请',
        badgeCls: item.type === 'outbound' ? 'mw-tag-red' : 'mw-tag-blue',
        projectId: item.projectId,
        projectName: proj.name,
        taskId: item.taskId || null,
        title: item.title,
        summary: item.summary,
        lockedTag: item.lockedTag || '',
        detailPreview: item.detailPreview || '',
        time: item.time,
        raw: item,
      });
    });

    // 3. 阻塞提醒（非发送前确认类阻塞，如设备离线或离组待改派）
    state.tasks.forEach(function (t) {
      if (!t.isBlocked || t.status === 'done' || t.status === 'canceled') return;
      if (t.blockReason && t.blockReason.indexOf('发送前确认') !== -1) return;
      var proj = getProjectById(t.projectId);
      if (!isProjectVisibleToUser(proj, uid)) return;
      if (t.ownerId === uid || isProjectAdmin(proj, uid)) {
        list.push({
          id: 'blk-' + t.id,
          type: 'blocked',
          typeLabel: '已阻塞',
          badgeCls: 'mw-tag-red',
          projectId: t.projectId,
          projectName: proj.name,
          taskId: t.id,
          title: t.title,
          summary: t.blockReason || '执行受阻，请查看并处理',
          time: t.updatedAt || '刚刚',
        });
      }
    });

    return list;
  }

  /* ==========================================================================
     会话未读、红点聚合、免打扰、置顶/归档、右上角通知与音频引擎
     ========================================================================== */
  function ensureChatStateMaps() {
    if (!state.threadPrefsByUser) state.threadPrefsByUser = {};
    if (!state.unreadMsgIdsByUser) state.unreadMsgIdsByUser = {};
    if (!state.pinnedCollapsedByUser) state.pinnedCollapsedByUser = {};
    if (!state.draftByThread) state.draftByThread = {};
    if (!state.scrollPosByThread) state.scrollPosByThread = {};
    if (typeof state.chatSoundEnabled !== 'boolean') state.chatSoundEnabled = true;
  }

  function getThreadPref(threadId, uid) {
    ensureChatStateMaps();
    var u = uid || state.currentUserId;
    var map = state.threadPrefsByUser[u] || {};
    var p = map[threadId] || {};
    return {
      notifyMode: p.notifyMode || 'all', // 'all' | 'mention_me' | 'mute'
      pinned: !!p.pinned,
      archived: !!p.archived,
      manualUnread: !!p.manualUnread,
    };
  }

  function setThreadPref(threadId, patch, uid) {
    ensureChatStateMaps();
    var u = uid || state.currentUserId;
    if (!state.threadPrefsByUser[u]) state.threadPrefsByUser[u] = {};
    var cur = getThreadPref(threadId, u);
    state.threadPrefsByUser[u][threadId] = Object.assign({}, cur, patch || {});
    if (patch && patch.archived) {
      state.threadPrefsByUser[u][threadId].pinned = false;
    }
  }

  function getUnreadMsgIds(threadId, uid) {
    ensureChatStateMaps();
    var u = uid || state.currentUserId;
    var byTh = state.unreadMsgIdsByUser[u];
    if (!byTh || !Array.isArray(byTh[threadId])) return [];
    return byTh[threadId];
  }

  function setUnreadMsgIds(threadId, ids, uid) {
    ensureChatStateMaps();
    var u = uid || state.currentUserId;
    if (!state.unreadMsgIdsByUser[u]) state.unreadMsgIdsByUser[u] = {};
    state.unreadMsgIdsByUser[u][threadId] = ids;
  }

  function addUnreadMsgId(threadId, msgId, uid) {
    var list = getUnreadMsgIds(threadId, uid).slice();
    if (list.indexOf(msgId) === -1) {
      list.push(msgId);
      setUnreadMsgIds(threadId, list, uid);
    }
  }

  function markSingleMessageRead(threadId, msgId, uid) {
    var list = getUnreadMsgIds(threadId, uid);
    var next = list.filter(function (id) { return id !== msgId; });
    setUnreadMsgIds(threadId, next, uid);
    if (next.length === 0) {
      setThreadPref(threadId, { manualUnread: false }, uid);
    }
  }

  function markThreadAllRead(threadId, uid) {
    var u = uid || state.currentUserId;
    setUnreadMsgIds(threadId, [], u);
    setThreadPref(threadId, { manualUnread: false }, u);
    var th = state.threads.find(function (x) { return x.id === threadId; });
    if (th && th.extraUnreadByUser && th.extraUnreadByUser[u]) {
      th.extraUnreadByUser[u] = 0;
    }
    chatBelowNewCountByThread[threadId] = 0;
  }

  function getThreadUnreadStats(th, uid) {
    var u = uid || state.currentUserId;
    var pref = getThreadPref(th.id, u);
    var unreadIds = getUnreadMsgIds(th.id, u);
    var validSet = {};
    unreadIds.forEach(function (id) { validSet[id] = true; });
    var mentionMeIds = [];
    var mentionAllIds = [];
    var validUnreadCount = 0;
    (th.messages || []).forEach(function (m) {
      if (!validSet[m.id]) return;
      validUnreadCount += 1;
      if (Array.isArray(m.mentions) && m.mentions.indexOf(u) !== -1) {
        mentionMeIds.push(m.id);
      } else if (m.mentionAll) {
        mentionAllIds.push(m.id);
      }
    });
    var extra = (th.extraUnreadByUser && th.extraUnreadByUser[u]) ? Number(th.extraUnreadByUser[u]) : 0;
    var totalUnread = validUnreadCount + extra;
    if (totalUnread === 0 && pref.manualUnread) totalUnread = 1;
    var isGroupLike = th.kind === 'group' || th.kind === 'small_group';
    var triggersRedDot = false;
    if (isGroupLike) {
      if (pref.archived) {
        triggersRedDot = pref.notifyMode !== 'mute' && mentionMeIds.length > 0;
      } else if (pref.notifyMode === 'all') {
        triggersRedDot = totalUnread > 0;
      } else if (pref.notifyMode === 'mention_me') {
        triggersRedDot = mentionMeIds.length > 0;
      } else {
        triggersRedDot = false;
      }
    }
    return {
      pref: pref,
      totalUnread: totalUnread,
      displayCount: totalUnread > 99 ? '99+' : (totalUnread > 0 ? String(totalUnread) : ''),
      mentionMeIds: mentionMeIds,
      mentionAllIds: mentionAllIds,
      triggersRedDot: triggersRedDot,
    };
  }

  function isThreadVisibleToUser(th, proj, uid) {
    var u = uid || state.currentUserId;
    if (!th || !proj || th.projectId !== proj.id) return false;
    if (th.kind === 'group') return true;
    if (th.kind === 'small_group') {
      return Array.isArray(th.members) && th.members.indexOf(u) !== -1;
    }
    if (th.kind === 'assistant') {
      return !th.ownerId || th.ownerId === u;
    }
    return false;
  }

  function projectHasChatRedDot(projId, uid) {
    return getProjectChatUnreadCount(projId, uid) > 0;
  }

  function getProjectChatUnreadCount(projId, uid) {
    var u = uid || state.currentUserId;
    var proj = getProjectById(projId);
    if (!proj) return 0;
    var sum = 0;
    state.threads.forEach(function (th) {
      if (!isThreadVisibleToUser(th, proj, u)) return;
      if (th.kind !== 'group' && th.kind !== 'small_group') return;
      var st = getThreadUnreadStats(th, u);
      if (!st.triggersRedDot) return;
      if (st.pref.archived || st.pref.notifyMode === 'mention_me') {
        sum += st.mentionMeIds.length;
      } else {
        sum += st.totalUnread;
      }
    });
    return sum;
  }

  function canDeleteThread(th, proj, uid) {
    var u = uid || state.currentUserId;
    if (!th || !proj) return false;
    if (th.kind === 'assistant') return true;
    if (th.kind === 'group') {
      return th.creatorId === u || isProjectAdmin(proj, u);
    }
    if (th.kind === 'small_group') {
      return th.creatorId === u || isProjectAdmin(proj, u);
    }
    return false;
  }

  function playNotifyChime(isMention) {
    ensureChatStateMaps();
    if (!state.chatSoundEnabled) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var now = audioCtx.currentTime;
      var notes = isMention ? [659.25, 880.0] : [587.33, 783.99];
      notes.forEach(function (freq, idx) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(isMention ? 0.12 : 0.08, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.26);
      });
    } catch (e) {}
  }

  function stopNotifyAutoCollapse() {
    if (notifyAutoCollapseTimer) {
      clearTimeout(notifyAutoCollapseTimer);
      notifyAutoCollapseTimer = null;
    }
    notifyAutoCollapseActive = false;
  }

  function scheduleNotifyAutoCollapse(delayMs) {
    if (notifyAutoCollapseTimer) {
      clearTimeout(notifyAutoCollapseTimer);
      notifyAutoCollapseTimer = null;
    }
    var ms = typeof delayMs === 'number' ? delayMs : 2000;
    notifyAutoCollapseActive = true;
    notifyCollapseRemainingMs = ms;
    notifyCollapseStartedAt = Date.now();
    notifyWaveRunId += 1;
    renderNotifyCards();
    if (notifyHoverPaused) return;
    notifyAutoCollapseTimer = setTimeout(function () {
      notifyAutoCollapseTimer = null;
      notifyAutoCollapseActive = false;
      if (notifyHoverPaused || !notifyCards.length) return;
      notifyCollapsed = true;
      renderNotifyCards();
    }, ms);
  }

  function dismissNotifyCard(cardId) {
    if (cardId === 'all') {
      notifyCards = [];
      stopNotifyAutoCollapse();
      Object.keys(notifyCardTimers).forEach(function (k) { clearTimeout(notifyCardTimers[k]); });
      notifyCardTimers = {};
      renderNotifyCards();
      return;
    }
    notifyCards = notifyCards.filter(function (c) { return c.id !== cardId; });
    if (notifyCardTimers[cardId]) {
      clearTimeout(notifyCardTimers[cardId]);
      delete notifyCardTimers[cardId];
    }
    if (!notifyCards.length) stopNotifyAutoCollapse();
    renderNotifyCards();
  }

  function isOnProjectChatPage() {
    return state.activeView === 'project' && state.activeProjectTab === 'chat';
  }

  function renderNotifyCards() {
    var root = document.getElementById('notifyCardRoot');
    if (!root) return;
    if (!notifyCards.length || isOnProjectChatPage()) {
      root.innerHTML = '';
      return;
    }
    ensureChatStateMaps();

    // 按优先级排序：直接 @我 > @所有人 > 普通消息，同优先级按最新时间排前
    var rank = { mention_me: 3, mention_all: 2, normal: 1 };
    var sorted = notifyCards.slice().sort(function (a, b) {
      var diff = (rank[b.type] || 0) - (rank[a.type] || 0);
      if (diff !== 0) return diff;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    var groupCount = sorted.length;
    var totalMsgs = 0;
    sorted.forEach(function (c) { totalMsgs += (c.mergedCount || 1); });
    var topItem = sorted[0];
    var hasMentionMe = sorted.some(function (c) { return c.type === 'mention_me'; });
    var hasMentionAll = !hasMentionMe && sorted.some(function (c) { return c.type === 'mention_all'; });
    var dotCls = hasMentionMe ? 'is-me' : (hasMentionAll ? 'is-all' : 'is-normal');

    var chevDownSvg = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="mw-nh-chev"><path d="M2.5 4.2L6 7.8l3.5-3.6"/></svg>';
    var chevUpSvg = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="mw-nh-chev"><path d="M2.5 7.8L6 4.2l3.5 3.6"/></svg>';

    if (notifyCollapsed) {
      // 单行灵动胶囊态（高度仅 36px，极低占用）
      var pillSummary = hasMentionMe
        ? ('<span class="mw-nh-lead is-me">' + esc(topItem.label) + '</span><span class="mw-nh-sub-count">· ' + groupCount + ' 个群 ' + (totalMsgs > 99 ? '99+' : totalMsgs) + ' 条未读</span>')
        : (hasMentionAll
            ? ('<span class="mw-nh-lead is-all">' + esc(topItem.label) + '</span><span class="mw-nh-sub-count">· ' + groupCount + ' 个群 ' + (totalMsgs > 99 ? '99+' : totalMsgs) + ' 条</span>')
            : ('<span class="mw-nh-lead">' + groupCount + ' 个群，' + (totalMsgs > 99 ? '99+' : totalMsgs) + ' 条新消息</span>'));

      root.innerHTML =
        '<div class="mw-notify-pill" role="status">' +
          '<button type="button" class="mw-notify-pill-main" data-toggle-notify-collapse="1" title="点击展开查看各群明细">' +
            '<span class="mw-nh-dot ' + dotCls + '"></span>' +
            pillSummary +
          '</button>' +
          '<div class="mw-nh-actions">' +
            '<button type="button" class="mw-nh-toggle-btn" data-toggle-notify-collapse="1" title="展开通知明细"><span>展开</span>' + chevDownSvg + '</button>' +
            '<button type="button" class="mw-nh-icon-btn" data-toggle-chat-sound="1" title="' + (state.chatSoundEnabled ? '提示音已开（点击静音）' : '已静音（点击开启）') + '">' + (state.chatSoundEnabled ? '🔊' : '🔇') + '</button>' +
            '<button type="button" class="mw-nh-icon-btn" data-notify-close="all" title="关闭全部提醒" aria-label="关闭通知">×</button>' +
          '</div>' +
        '</div>';
      return;
    }

    // 极简聚合微展开态（宽 304px，紧凑列表，点击任意群直达原文）
    var rowsHtml = sorted.slice(0, 4).map(function (c) {
      var tagHtml = '';
      if (c.type === 'mention_me') {
        tagHtml = '<span class="mw-nh-tag is-me">' + esc(c.label) + '</span>';
      } else if (c.type === 'mention_all') {
        tagHtml = '<span class="mw-nh-tag is-all">' + esc(c.label) + '</span>';
      }
      var cntLabel = (c.mergedCount || 1) > 99 ? '99+' : String(c.mergedCount || 1);
      return '<button type="button" class="mw-nh-row" data-notify-open="' + esc(c.id) + '">' +
        '<div class="mw-nh-row-main">' +
          '<div class="mw-nh-row-top">' +
            '<span class="mw-nh-group">' + esc(c.threadName) + '</span>' +
            tagHtml +
          '</div>' +
          '<div class="mw-nh-row-sub">' + esc(c.projectName) + ' · ' + esc(c.summary) + '</div>' +
        '</div>' +
        '<span class="mw-nh-badge' + (c.type === 'normal' ? ' is-normal' : '') + '">' + esc(cntLabel) + '</span>' +
      '</button>';
    }).join('');

    var waveBarHtml = notifyAutoCollapseActive
      ? '<div class="mw-nh-wave-track" aria-hidden="true">' +
          '<div class="mw-nh-wave-fill ' + dotCls + '" data-wave-run="' + notifyWaveRunId + '"></div>' +
        '</div>'
      : '';

    root.innerHTML =
      '<div class="mw-notify-hub" role="status">' +
        '<div class="mw-nh-head">' +
          '<button type="button" class="mw-nh-head-left" data-toggle-notify-collapse="1" title="点击收起为单行胶囊">' +
            '<span class="mw-nh-dot ' + dotCls + '"></span>' +
            '<span class="mw-nh-title">' + groupCount + ' 个群，' + (totalMsgs > 99 ? '99+' : totalMsgs) + ' 条未读</span>' +
          '</button>' +
          '<div class="mw-nh-actions">' +
            '<button type="button" class="mw-nh-toggle-btn" data-toggle-notify-collapse="1" title="收起为单行胶囊"><span>收起</span>' + chevUpSvg + '</button>' +
            '<button type="button" class="mw-nh-icon-btn" data-toggle-chat-sound="1" title="' + (state.chatSoundEnabled ? '提示音已开（点击静音）' : '已静音（点击开启）') + '">' + (state.chatSoundEnabled ? '🔊' : '🔇') + '</button>' +
            '<button type="button" class="mw-nh-icon-btn" data-notify-close="all" title="关闭" aria-label="关闭通知">×</button>' +
          '</div>' +
        '</div>' +
        '<div class="mw-nh-list">' + rowsHtml + '</div>' +
        waveBarHtml +
      '</div>';
  }

  function pushInAppNotification(opts) {
    var nowMs = Date.now();
    // 同群消息自动聚合成一行（高优先级提及覆盖低优先级标签，保留计数累加）
    var rank = { mention_me: 3, mention_all: 2, normal: 1 };
    var existing = notifyCards.find(function (c) { return c.threadId === opts.threadId; });
    if (existing) {
      existing.mergedCount = (existing.mergedCount || 1) + 1;
      existing.summary = opts.summary;
      existing.time = opts.time;
      existing.createdAt = nowMs;
      if ((rank[opts.type] || 0) >= (rank[existing.type] || 0)) {
        existing.type = opts.type;
        existing.label = opts.label;
        existing.msgId = opts.msgId;
        existing.sender = opts.sender;
      }
      notifyCollapsed = false;
      playNotifyChime(opts.type !== 'normal');
      renderNotifyCards();
      scheduleNotifyAutoCollapse(2000);
      return;
    }

    var cardId = 'nc-' + (++nextId);
    notifyCards.unshift({
      id: cardId,
      projectId: opts.projectId,
      threadId: opts.threadId,
      msgId: opts.msgId,
      projectName: opts.projectName,
      threadName: opts.threadName,
      sender: opts.sender,
      type: opts.type,
      label: opts.label,
      summary: opts.summary,
      mergedCount: 1,
      time: opts.time,
      createdAt: nowMs,
    });
    notifyCollapsed = false;
    playNotifyChime(opts.type !== 'normal');
    renderNotifyCards();
    scheduleNotifyAutoCollapse(2000);
  }

  function receiveIncomingGroupMessage(opts) {
    var th = state.threads.find(function (x) { return x.id === opts.threadId; });
    if (!th) return;
    var proj = getProjectById(th.projectId);
    if (!proj) return;
    var uid = state.currentUserId;
    var senderUser = getUser(opts.senderId || 'u-lin');
    var msgId = 'm-' + (++nextId);
    var msgObj = {
      id: msgId,
      sender: senderUser.name,
      senderId: senderUser.id,
      time: nowTime(),
      text: opts.text,
      mentions: Array.isArray(opts.mentions) ? opts.mentions.slice() : [],
      mentionAll: !!opts.mentionAll,
    };
    th.messages.push(msgObj);
    proj.updatedAt = '刚刚';

    // 为群内其他成员写入未读（同一条消息只计一次）
    var recipients = (th.members || []).filter(function (mId) { return mId !== senderUser.id; });
    recipients.forEach(function (rId) {
      addUnreadMsgId(th.id, msgId, rId);
    });

    // 判断当前登录账号的阅读位置
    var inThisThread = !document.hidden
      && state.activeView === 'project'
      && state.activeProjectId === proj.id
      && state.activeProjectTab === 'chat'
      && state.activeThreadId === th.id;

    var chatBox = inThisThread ? document.getElementById('chatMessages') : null;
    var atBottom = false;
    if (chatBox) {
      atBottom = (chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight) <= 36;
    }

    if (inThisThread && atBottom) {
      // 正在群底部阅读：直接已读，不重复弹窗
      markSingleMessageRead(th.id, msgId, uid);
      chatPendingScroll = { kind: 'bottom' };
      renderAll();
      return;
    }

    if (inThisThread && !atBottom && chatBox) {
      // 翻看历史时保持阅读位置，显示「下方有 N 条新消息」
      chatBelowNewCountByThread[th.id] = (chatBelowNewCountByThread[th.id] || 0) + 1;
      chatPendingScroll = { kind: 'preserve', top: chatBox.scrollTop };
      renderAll();
      return;
    }

    // 若当前已在「会话」页（左侧会话列表直接可见所有未读与 @），不弹出右上角站内通知窗
    if (!document.hidden && isOnProjectChatPage()) {
      var prefInChat = getThreadPref(th.id, uid);
      var isMeInChat = msgObj.mentions.indexOf(uid) !== -1;
      var shouldChimeInChat = (prefInChat.notifyMode === 'all' && (!prefInChat.archived || isMeInChat))
        || (prefInChat.notifyMode === 'mention_me' && isMeInChat);
      if (shouldChimeInChat) playNotifyChime(isMeInChat || msgObj.mentionAll);
      renderAll();
      return;
    }

    // 未在当前群底部阅读：按该群的个人通知设置决定是否弹窗
    var pref = getThreadPref(th.id, uid);
    var isMentionMe = msgObj.mentions.indexOf(uid) !== -1;
    var isMentionAll = msgObj.mentionAll;
    // 直接点名优先，同条消息最多通知一次
    var notifyType = isMentionMe ? 'mention_me' : (isMentionAll ? 'mention_all' : 'normal');
    var shouldNotify = false;
    if (pref.notifyMode === 'all') {
      shouldNotify = !pref.archived || isMentionMe;
    } else if (pref.notifyMode === 'mention_me') {
      shouldNotify = isMentionMe;
    } else {
      shouldNotify = false;
    }

    if (shouldNotify) {
      var label = notifyType === 'mention_me'
        ? (senderUser.name + ' @了你')
        : (notifyType === 'mention_all' ? (senderUser.name + ' @了所有人') : senderUser.name);
      var summary = msgObj.text.length > 56 ? (msgObj.text.slice(0, 56) + '…') : msgObj.text;

      // 浏览器后台且已授权时发系统桌面通知（与站内通知互斥，不双弹）
      if (document.hidden && 'Notification' in window && window.Notification.permission === 'granted') {
        try {
          var sysNotif = new window.Notification(proj.name + ' · ' + th.name, {
            body: label + '：' + summary,
          });
          sysNotif.onclick = function () {
            window.focus();
            jumpToThreadMessage(proj.id, th.id, msgId);
          };
          playNotifyChime(notifyType !== 'normal');
        } catch (e) {
          pushInAppNotification({
            projectId: proj.id,
            threadId: th.id,
            msgId: msgId,
            projectName: proj.name,
            threadName: th.name,
            sender: senderUser.name,
            type: notifyType,
            label: label,
            summary: summary,
            time: msgObj.time,
          });
        }
      } else {
        pushInAppNotification({
          projectId: proj.id,
          threadId: th.id,
          msgId: msgId,
          projectName: proj.name,
          threadName: th.name,
          sender: senderUser.name,
          type: notifyType,
          label: label,
          summary: summary,
          time: msgObj.time,
        });
      }
    }

    renderAll();
  }

  function saveCurrentChatDraft() {
    ensureChatStateMaps();
    if (!state.activeThreadId) return;
    var ci = document.getElementById('chatInput');
    if (ci) {
      var val = ci.value || '';
      if (val) state.draftByThread[state.activeThreadId] = val;
      else delete state.draftByThread[state.activeThreadId];
    }
    var box = document.getElementById('chatMessages');
    if (box) {
      var atBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) <= 32;
      state.scrollPosByThread[state.activeThreadId] = { top: box.scrollTop, atBottom: atBottom };
      chatScrollTopByThread[state.activeThreadId] = box.scrollTop;
      chatIsAtBottomByThread[state.activeThreadId] = atBottom;
    }
  }

  function jumpToThreadMessage(projectId, threadId, msgId) {
    saveCurrentChatDraft();
    var pref = getThreadPref(threadId);
    state.activeView = 'project';
    state.activeProjectId = projectId;
    state.activeProjectTab = 'chat';
    state.activeThreadId = threadId;
    state.archivedDrawerOpen = !!pref.archived;
    chatMentionOpen = false;
    chatCompMenu = null;
    closeThreadContextMenu();

    if (msgId) {
      // 精准标记该条目标消息已读，绝不清除中间其他未读消息
      markSingleMessageRead(threadId, msgId, state.currentUserId);
      chatHighlightMsgId = msgId;
      if (chatHighlightTimer) clearTimeout(chatHighlightTimer);
      chatHighlightTimer = setTimeout(function () {
        chatHighlightMsgId = null;
        var el = document.querySelector('[data-msg-id="' + msgId + '"]');
        if (el) el.classList.remove('is-highlight-pulse');
      }, 2600);
      chatPendingScroll = { kind: 'msg', msgId: msgId };
    } else {
      chatPendingScroll = { kind: 'bottom' };
    }
    renderAll();
  }

  function closeThreadContextMenu() {
    threadCtxMenu = null;
    var el = document.getElementById('threadContextMenu');
    if (el) {
      el.classList.add('hidden');
      el.innerHTML = '';
    }
  }

  function openThreadContextMenu(threadId, x, y) {
    threadCtxMenu = { threadId: threadId, x: x, y: y, subOpen: false };
    renderThreadContextMenu();
  }

  function renderThreadContextMenu() {
    var el = document.getElementById('threadContextMenu');
    if (!el) return;
    if (!threadCtxMenu) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    var th = state.threads.find(function (t) { return t.id === threadCtxMenu.threadId; });
    if (!th) {
      closeThreadContextMenu();
      return;
    }
    var proj = getProjectById(th.projectId);
    var uid = state.currentUserId;
    var stats = getThreadUnreadStats(th, uid);
    var pref = stats.pref;
    var isGroupLike = th.kind === 'group' || th.kind === 'small_group';
    var canDel = canDeleteThread(th, proj, uid);
    var modeLabelMap = { all: '全部消息', mention_me: '仅 @我', mute: '免打扰' };

    var notifySubHtml = isGroupLike
      ? '<div class="mw-ctx-group-label">消息通知</div>' +
        '<div class="mw-ctx-seg">' +
          ['all', 'mention_me', 'mute'].map(function (m) {
            return '<button type="button" class="mw-ctx-seg-btn' + (pref.notifyMode === m ? ' is-active' : '') + '" data-ctx-notify="' + m + '" data-ctx-thread="' + esc(th.id) + '">' +
              esc(modeLabelMap[m]) +
            '</button>';
          }).join('') +
        '</div>' +
        '<div class="mw-ctx-divider"></div>'
      : '';

    var deleteHtml = '';
    if (th.kind === 'group') {
      if (canDel) {
        deleteHtml = '<button type="button" class="mw-ctx-item is-danger" data-ctx-act="delete" data-ctx-thread="' + esc(th.id) + '"><span>删除群聊</span></button>';
      } else {
        deleteHtml = '<button type="button" class="mw-ctx-item is-disabled" disabled title="仅群创建人或项目管理员可删除公开群"><span>删除群聊（需管理员）</span></button>';
      }
    } else if (th.kind === 'small_group') {
      deleteHtml = '<button type="button" class="mw-ctx-item is-danger" data-ctx-act="' + (canDel ? 'delete' : 'leave') + '" data-ctx-thread="' + esc(th.id) + '"><span>' + (canDel ? '删除小群' : '退出小群') + '</span></button>';
    } else {
      deleteHtml = '<button type="button" class="mw-ctx-item is-danger" data-ctx-act="delete" data-ctx-thread="' + esc(th.id) + '"><span>删除对话</span></button>';
    }

    el.innerHTML =
      (!pref.archived
        ? '<button type="button" class="mw-ctx-item" data-ctx-act="toggle-pin" data-ctx-thread="' + esc(th.id) + '"><span>' + (pref.pinned ? '取消置顶' : '置顶会话') + '</span></button>'
        : '') +
      '<button type="button" class="mw-ctx-item" data-ctx-act="toggle-unread" data-ctx-thread="' + esc(th.id) + '"><span>' + (stats.totalUnread > 0 ? '标为已读' : '标为未读') + '</span></button>' +
      '<div class="mw-ctx-divider"></div>' +
      notifySubHtml +
      '<button type="button" class="mw-ctx-item" data-ctx-act="toggle-archive" data-ctx-thread="' + esc(th.id) + '"><span>' + (pref.archived ? '取消归档' : '归档会话') + '</span></button>' +
      '<div class="mw-ctx-divider"></div>' +
      deleteHtml;

    el.classList.remove('hidden');
    var menuW = 224;
    var menuH = el.offsetHeight || 260;
    var left = Math.min(Math.max(10, threadCtxMenu.x), window.innerWidth - menuW - 10);
    var top = Math.min(Math.max(10, threadCtxMenu.y), window.innerHeight - menuH - 10);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function applyChatPostRenderScroll() {
    ensureChatStateMaps();
    var box = document.getElementById('chatMessages');
    if (!box || !state.activeThreadId) return;
    if (chatPendingScroll) {
      var pending = chatPendingScroll;
      chatPendingScroll = null;
      if (pending.kind === 'msg' && pending.msgId) {
        var targetEl = box.querySelector('[data-msg-id="' + pending.msgId + '"]');
        if (targetEl) {
          targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
          targetEl.classList.add('is-highlight-pulse');
        }
      } else if (pending.kind === 'preserve') {
        box.scrollTop = pending.top;
      } else if (pending.kind === 'bottom') {
        box.scrollTop = box.scrollHeight;
      }
      var atB = (box.scrollHeight - box.scrollTop - box.clientHeight) <= 32;
      chatScrollTopByThread[state.activeThreadId] = box.scrollTop;
      chatIsAtBottomByThread[state.activeThreadId] = atB;
      state.scrollPosByThread[state.activeThreadId] = { top: box.scrollTop, atBottom: atB };
      return;
    }
    var savedPos = state.scrollPosByThread[state.activeThreadId];
    if (savedPos && typeof savedPos.top === 'number' && !savedPos.atBottom) {
      box.scrollTop = savedPos.top;
    } else if (typeof chatScrollTopByThread[state.activeThreadId] === 'number' && chatIsAtBottomByThread[state.activeThreadId] === false) {
      box.scrollTop = chatScrollTopByThread[state.activeThreadId];
    } else {
      box.scrollTop = box.scrollHeight;
    }
  }

  /* ==========================================================================
     总渲染入口
     ========================================================================== */
  function renderAll() {
    ensureActiveProjectAccess();
    renderSidebar();
    renderPaneHeader();
    renderMainWorkspace();
    renderModalIfOpen();
    renderNotifyCards();
    renderThreadContextMenu();
    applyChatPostRenderScroll();
    persistState();
    notifyHostState();
  }

  function renderSidebar() {
    var inboxCount = getInboxItemsForCurrentUser().length;
    var projectDot = document.getElementById('projectInboxDot');
    if (projectDot) {
      projectDot.classList.toggle('is-hidden', inboxCount === 0);
    }
    var projectNavBtn = document.querySelector('.mw-nav-row[data-nav-view="projects"]');
    if (projectNavBtn) {
      projectNavBtn.setAttribute('title', inboxCount > 0 ? ('项目（有 ' + inboxCount + ' 项待我处理）') : '项目');
    }

    document.querySelectorAll('.mw-nav-row[data-nav-view]').forEach(function (el) {
      var v = el.getAttribute('data-nav-view');
      var active = v === 'projects'
        ? (state.activeView === 'projects' || state.activeView === 'inbox')
        : state.activeView === v;
      el.classList.toggle('is-active', active);
    });

    // 我的项目（按当前账号成员关系严格过滤）
    var visProjs = visibleProjects();
    var pCount = document.getElementById('sidebarProjectCount');
    if (pCount) pCount.textContent = String(visProjs.length);
    var pList = document.getElementById('sidebarProjectList');
    if (pList) {
      pList.innerHTML = visProjs.length ? visProjs.map(function (p) {
        var active = state.activeView === 'project' && state.activeProjectId === p.id;
        var hasChatDot = projectHasChatRedDot(p.id, state.currentUserId);
        return '<button type="button" class="mw-tree-item' + (active ? ' is-active' : '') + '" data-open-project="' + esc(p.id) + '">' +
          '<span class="mw-tree-item-left">' +
            (active ? '<span class="mw-tree-dot"></span>' : '<img src="' + esc(p.icon) + '" class="mw-tree-thumb" alt="" />') +
            '<span class="mw-tree-name">' + esc(p.name) + '</span>' +
            (hasChatDot ? '<span class="mw-proj-unread-dot" title="有未读群聊消息"></span>' : '') +
          '</span>' +
          '<span class="mw-tree-time">' + esc(p.updatedAt) + '</span>' +
        '</button>';
      }).join('') : '<div style="padding:6px 8px;font-size:12px;color:#aaaeb2">暂无已加入项目</div>';
    }

    // 工作空间（个人默认空间 + 已加入项目的同步空间，线性图标，支持折叠展开）
    var spaces = [
      { id: 'sp-default', name: '默认工作空间', isProject: false },
      { id: 'sp-personal', name: '个人资料整理', isProject: false },
    ].concat(visProjs.map(function (p) {
      return { id: 'sp-' + p.id, projectId: p.id, name: p.name, isProject: true };
    }));
    var sCount = document.getElementById('sidebarSpaceCount');
    if (sCount) sCount.textContent = String(spaces.length);
    var chev = document.getElementById('spacesChevron');
    if (chev) chev.classList.toggle('is-collapsed', !!state.spacesCollapsed);
    var sList = document.getElementById('sidebarSpaceList');
    if (sList) {
      sList.classList.toggle('is-collapsed', !!state.spacesCollapsed);
      sList.innerHTML = spaces.map(function (sp) {
        return '<button type="button" class="mw-tree-item" ' +
          (sp.isProject ? 'data-open-project-assets="' + esc(sp.projectId) + '"' : 'data-nav-view="personal-space"') + '>' +
          '<span class="mw-tree-item-left">' +
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;color:#7c8085;flex-shrink:0"><path d="M2 4.3A1.3 1.3 0 0 1 3.3 3h2.8l1.2 1.4h5.4A1.3 1.3 0 0 1 14 5.7v6A1.3 1.3 0 0 1 12.7 13H3.3A1.3 1.3 0 0 1 2 11.7V4.3z"/></svg>' +
            '<span class="mw-tree-name">' + esc(sp.name) + '</span>' +
          '</span>' +
        '</button>';
      }).join('');
    }

    // 底部账号栏（仅显示头像 + 姓名，不写死全局角色）
    var u = currentUser();
    var av = document.getElementById('footerUserAvatar');
    var nm = document.getElementById('footerUserName');
    if (av) {
      av.textContent = u.name.slice(0, 1);
      av.className = 'mw-avatar-32 ' + (u.color || 'is-blue');
    }
    if (nm) nm.textContent = u.name;

    var swList = document.getElementById('accountSwitchList');
    if (swList) {
      swList.innerHTML = state.users.map(function (usr) {
        var cur = usr.id === state.currentUserId;
        var joinedCnt = visibleProjects(usr.id).length;
        return '<button type="button" class="mw-pop-item' + (cur ? ' is-current' : '') + '" data-switch-user="' + esc(usr.id) + '">' +
          '<span class="mw-avatar-20 ' + esc(usr.color || 'is-blue') + '">' + esc(usr.name.slice(0, 1)) + '</span>' +
          '<span>' + esc(usr.name) + '</span>' +
          '<span class="mw-pop-item-sub">' + joinedCnt + ' 个项目</span>' +
        '</button>';
      }).join('');
    }

    // 异常与离组演示触发器（统一收敛到演示菜单，不污染正式配置页）
    var demoList = document.getElementById('demoScenarioList');
    if (demoList) {
      ensureChatStateMaps();
      var suHost = getHost('h-su-mac');
      var suOnline = suHost && suHost.status === 'online';
      var launchProj = getProjectById('p-launch');
      var suInLaunch = launchProj && launchProj.members.some(function (m) { return m.userId === 'u-su'; });
      var notifPerm = ('Notification' in window) ? window.Notification.permission : 'unsupported';
      var permLabel = notifPerm === 'granted' ? '已授权后台桌面通知' : (notifPerm === 'denied' ? '桌面通知已被拦截' : '授权后台桌面通知');
      demoList.innerHTML =
        '<button type="button" class="mw-pop-item" data-demo-chat="normal"><span>模拟群聊新消息（普通/合并）</span></button>' +
        '<button type="button" class="mw-pop-item" data-demo-chat="mention-me"><span>模拟群聊 @我 + @所有人</span></button>' +
        '<button type="button" class="mw-pop-item" data-demo-chat="mention-all"><span>模拟群聊 @所有人 广播</span></button>' +
        '<button type="button" class="mw-pop-item" data-toggle-chat-sound="1"><span>通知提示音：' + (state.chatSoundEnabled ? '已开启' : '已静音') + '</span></button>' +
        '<button type="button" class="mw-pop-item" id="demoReqDesktopNotifBtn"><span>' + permLabel + '</span></button>' +
        '<div class="mw-pop-divider"></div>' +
        '<button type="button" class="mw-pop-item" data-demo-toggle-host="h-su-mac">' +
          '<span>' + (suOnline ? '模拟苏晚本机离线' : '恢复苏晚本机在线') + '</span>' +
        '</button>' +
        (suInLaunch
          ? '<button type="button" class="mw-pop-item" id="demoSimulateLeaveBtn"><span>模拟苏晚离组并移交</span></button>'
          : '<div style="padding:5px 8px;font-size:11.5px;color:#aaaeb2">苏晚已从秋季新品项目离组</div>');
    }

    var pop = document.getElementById('accountPopover');
    if (pop) pop.classList.toggle('hidden', !accountPopoverOpen);
  }

  /* ==========================================================================
     右侧主面板顶栏（100% 纯净客户端界面，不放任何演示/标注胶囊）
     ========================================================================== */
  function renderPaneHeader() {
    var hdr = document.getElementById('paneHeader');
    if (!hdr) return;

    var leftHtml = '';
    var rightHtml = '';

    if (state.activeView === 'projects' || state.activeView === 'inbox') {
      var inboxCnt = getInboxItemsForCurrentUser().length;
      leftHtml =
        '<div class="mw-pane-tabs" role="tablist" aria-label="项目模块视图">' +
          '<button type="button" class="mw-pane-tab' + (state.activeView === 'projects' ? ' is-active' : '') + '" data-nav-view="projects" role="tab" aria-selected="' + (state.activeView === 'projects' ? 'true' : 'false') + '">项目总览</button>' +
          '<button type="button" class="mw-pane-tab' + (state.activeView === 'inbox' ? ' is-active' : '') + '" data-nav-view="inbox" data-annot="inbox" role="tab" aria-selected="' + (state.activeView === 'inbox' ? 'true' : 'false') + '">' +
            '<span>待我处理</span>' +
            '<span id="inboxTabBadge" class="mw-red-badge' + (inboxCnt === 0 ? ' is-zero' : '') + '">' + inboxCnt + '</span>' +
          '</button>' +
        '</div>' +
        annotPinHtml('inbox');
    } else if (state.activeView === 'experts') {
      leftHtml = '<h1 class="mw-header-title">专家工作区 ' + annotPinHtml('experts') + '</h1>';
    } else if (state.activeView === 'project') {
      var proj = getProject(state.activeProjectId);
      if (proj) {
        var myRole = getMemberRole(proj);
        leftHtml =
          '<button type="button" class="mw-crumb-link" data-nav-view="projects">' +
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" style="width:15px;height:15px"><path d="M2.2 4.2A1.4 1.4 0 0 1 3.6 2.8h2.6l1.3 1.5h4.9a1.4 1.4 0 0 1 1.4 1.4v6.2a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V4.2z"/></svg>' +
            '<span>项目</span>' +
          '</button>' +
          '<span class="mw-crumb-sep">/</span>' +
          '<h1 class="mw-header-title">' + esc(proj.name) + '</h1>' +
          '<span class="mw-tag" style="margin-left:4px">' + esc(roleText(myRole)) + '</span>';

        var stackCircles = proj.members.slice(0, 4).map(function (m) {
          var u = getUser(m.userId);
          return '<span class="mw-avatar-20 ' + esc(u.color || 'is-blue') + '" title="' + esc(u.name + ' · ' + roleText(m.role)) + '">' + esc(u.name.slice(0, 1)) + '</span>';
        }).join('');
        rightHtml +=
          '<button type="button" class="mw-member-pill-btn' + (memberPopoverOpen ? ' is-open' : '') + '" id="memberAvatarTriggerBtn" title="查看项目成员与角色权限">' +
            '<span class="mw-member-pill-avatars">' + stackCircles + '</span>' +
            '<span>' + proj.members.length + ' 人 ▾</span>' +
          '</button>' +
          '<button type="button" class="mw-btn mw-btn-primary" id="inviteTriggerBtn">邀请</button>';
        if (memberPopoverOpen) {
          rightHtml += renderMemberPopoverHtml(proj);
        }
      }
    } else if (state.activeView === 'personal-chat') {
      leftHtml = '<h1 class="mw-header-title">新建任务</h1>';
    } else if (state.activeView === 'personal-space') {
      leftHtml = '<h1 class="mw-header-title">工作空间</h1>';
    } else if (state.activeView === 'automation') {
      leftHtml = '<h1 class="mw-header-title">定时任务</h1>';
    } else if (state.activeView === 'knowledge') {
      leftHtml = '<h1 class="mw-header-title">知识中心</h1>';
    }

    hdr.innerHTML =
      '<div class="mw-header-left">' + leftHtml + '</div>' +
      '<div class="mw-header-right">' + rightHtml + '</div>';
  }

  function renderMemberPopoverHtml(proj) {
    var canManage = isProjectAdmin(proj);
    var rows = proj.members.map(function (m) {
      var u = getUser(m.userId);
      var roleCtrl = '';
      if (m.role === 'owner') {
        roleCtrl = '<span class="mw-tag">所有者</span>';
      } else if (canManage && m.userId !== state.currentUserId) {
        roleCtrl =
          '<select class="mw-member-role-sel" data-change-member-role="' + esc(m.userId) + '">' +
            '<option value="admin"' + (m.role === 'admin' ? ' selected' : '') + '>管理员</option>' +
            '<option value="member"' + (m.role === 'member' ? ' selected' : '') + '>成员</option>' +
          '</select>' +
          '<button type="button" class="mw-icon-btn" data-remove-member="' + esc(m.userId) + '" title="移出成员">×</button>';
      } else {
        roleCtrl = '<span class="mw-tag">' + esc(roleText(m.role)) + '</span>';
      }
      return '<div class="mw-member-row">' +
        '<span class="mw-avatar-28 ' + esc(u.color || 'is-blue') + '">' + esc(u.name.slice(0, 1)) + '</span>' +
        '<span class="mw-member-name">' + esc(u.name) + (m.userId === state.currentUserId ? '（我）' : '') + '</span>' +
        roleCtrl +
      '</div>';
    }).join('');

    var roleGuideHtml = roleGuideOpen
      ? '<div class="mw-role-guide" id="roleGuidePanel">' +
          '<div class="mw-role-guide-row"><strong>所有者</strong><span>全量项目管理，唯一拥有删除项目权限。</span></div>' +
          '<div class="mw-role-guide-row"><strong>管理员</strong><span>可重命名、调成员角色、移出成员、审入项、改项目配置与管理资产。</span></div>' +
          '<div class="mw-role-guide-row"><strong>成员</strong><span>可新建执行任务、上传下载资产、参与公开群聊；项目配置仅只读。</span></div>' +
        '</div>'
      : '';

    return '<div class="mw-member-popover" id="memberPopover">' +
      '<div class="mw-member-pop-head">' +
        '<div class="mw-member-pop-title">项目成员与权限 · ' + proj.members.length + ' 人</div>' +
        '<button type="button" class="mw-role-guide-toggle" id="toggleRoleGuideBtn">' + (roleGuideOpen ? '收起权限说明 ▴' : '权限说明 ▾') + '</button>' +
      '</div>' +
      roleGuideHtml +
      '<div class="mw-member-pop-list">' + rows + '</div>' +
      '<div class="mw-member-pop-actions">' +
        '<button type="button" class="mw-btn mw-btn-dark" id="copyInviteLinkBtn" style="width:100%">复制邀请链接</button>' +
        '<button type="button" class="mw-btn" id="previewInviteH5Btn" style="width:100%">模拟受邀人打开申请页</button>' +
      '</div>' +
    '</div>';
  }

  function isConfigRailShown() {
    var tab = state.activeProjectTab;
    return !!(state.configRailByTab && state.configRailByTab[tab]);
  }

  /* ==========================================================================
     主内容路由分发
     ========================================================================== */
  function renderMainWorkspace() {
    var ws = document.getElementById('mainWorkspace');
    if (!ws) return;
    ws.classList.toggle('is-canvas-bg', state.activeView === 'projects' || state.activeView === 'inbox' || state.activeView === 'experts');

    if (state.activeView === 'projects') {
      ws.innerHTML = renderProjectsHomeHtml();
    } else if (state.activeView === 'inbox') {
      ws.innerHTML = renderInboxHtml();
    } else if (state.activeView === 'experts') {
      ws.innerHTML = renderExpertsHtml();
    } else if (state.activeView === 'project') {
      ws.innerHTML = renderProjectDetailHtml();
    } else if (state.activeView === 'personal-space') {
      ws.innerHTML = renderPersonalSpaceHtml();
    } else if (state.activeView === 'personal-chat') {
      ws.innerHTML = renderPersonalChatHtml();
    } else if (state.activeView === 'automation') {
      ws.innerHTML = renderSimplePersonalModuleHtml('定时任务', '按天或按周自动执行重复工作，结果自动沉淀到工作空间。', [
        { name: '每日竞品动态晨报', meta: '每天 09:00 · 已启用' },
        { name: '周报资料汇总', meta: '每周五 17:30 · 已启用' },
      ]);
    } else if (state.activeView === 'knowledge') {
      ws.innerHTML = renderSimplePersonalModuleHtml('知识中心', '整理个人与团队参考资料，对话与任务中随时引用。', [
        { name: '产品需求编写规范', meta: '12 篇文档 · 本地目录' },
        { name: '2026 市场调研合集', meta: '8 篇文档 · 本地目录' },
      ]);
    }
  }

  /* ==========================================================================
     视图 1：项目首页（1:1 复刻 PRD 001/002/005 + 真实 3D header.png + 角色分级菜单）
     ========================================================================== */
  function renderProjectsHomeHtml() {
    var kw = (state.projectSearch || '').trim().toLowerCase();
    var filtered = visibleProjects().filter(function (p) {
      return !kw || p.name.toLowerCase().indexOf(kw) !== -1;
    });

    var projCards = filtered.length ? filtered.map(function (p) {
      var taskCnt = state.tasks.filter(function (t) { return t.projectId === p.id && t.status !== 'canceled'; }).length;
      var role = getMemberRole(p);
      var dropHtml = '';
      if (projCardMenuId === p.id) {
        if (role === 'owner') {
          dropHtml = '<div class="mw-proj-dropdown" data-stop-prop="1">' +
            '<button type="button" class="mw-proj-drop-item" data-proj-rename="' + esc(p.id) + '">重命名</button>' +
            '<button type="button" class="mw-proj-drop-item is-danger" data-proj-delete="' + esc(p.id) + '">删除项目</button>' +
          '</div>';
        } else if (role === 'admin') {
          dropHtml = '<div class="mw-proj-dropdown" data-stop-prop="1">' +
            '<button type="button" class="mw-proj-drop-item" data-proj-rename="' + esc(p.id) + '">重命名</button>' +
            '<button type="button" class="mw-proj-drop-item is-danger" data-proj-leave="' + esc(p.id) + '">退出项目</button>' +
          '</div>';
        } else {
          dropHtml = '<div class="mw-proj-dropdown" data-stop-prop="1">' +
            '<button type="button" class="mw-proj-drop-item is-danger" data-proj-leave="' + esc(p.id) + '">退出项目</button>' +
          '</div>';
        }
      }
      return '<div class="mw-proj-card" data-open-project="' + esc(p.id) + '">' +
        '<div class="mw-proj-icon-box"><img src="' + esc(p.icon) + '" alt="" /></div>' +
        '<div class="mw-proj-info">' +
          '<div class="mw-proj-name">' + esc(p.name) + '</div>' +
          '<div class="mw-proj-meta">' + p.members.length + ' 人 · ' + taskCnt + ' 项任务 · ' + esc(roleText(role)) + '</div>' +
        '</div>' +
        '<button type="button" class="mw-card-more-btn" data-project-menu="' + esc(p.id) + '" title="更多操作" aria-label="更多操作">⋮</button>' +
        dropHtml +
      '</div>';
    }).join('') :
      '<div class="mw-empty-state" style="grid-column:1/-1">' +
        '<img src="./assets/project/noData.png" alt="" />' +
        '<span>' + (kw ? '未找到匹配的项目' : '当前账号暂未加入任何项目，可新建或通过邀请链接加入') + '</span>' +
      '</div>';

    var tplCards = state.templates.map(function (tpl) {
      return '<button type="button" class="mw-tpl-card" data-create-from-template="' + esc(tpl.id) + '">' +
        '<div class="mw-tpl-icon-box ' + esc(tpl.tone) + '"><img src="' + esc(tpl.icon) + '" alt="" /></div>' +
        '<div class="mw-proj-info">' +
          '<div class="mw-proj-name">' + esc(tpl.name) + '</div>' +
          '<div class="mw-proj-meta">' + esc(tpl.desc) + '</div>' +
        '</div>' +
      '</button>';
    }).join('');

    return '<div class="mw-home-wrap">' +
      '<section class="mw-hero-banner">' +
        '<img src="./assets/project/bg-right.png" alt="" class="mw-hero-bg-art" />' +
        '<img src="./assets/project/header.png" alt="" class="mw-hero-3d-art" />' +
        '<div class="mw-hero-content">' +
          '<h2 class="mw-hero-title">项目</h2>' +
          '<p class="mw-hero-sub">多人协同，打造超级团队</p>' +
          '<button type="button" class="mw-btn mw-btn-primary mw-hero-cta" data-open-modal="create-project">+ 新建项目</button>' +
        '</div>' +
      '</section>' +

      '<section class="mw-home-card-panel">' +
        '<div class="mw-section-bar">' +
          '<div class="mw-section-title-group"><span class="mw-section-dot"></span><h3 class="mw-section-title">我的项目</h3></div>' +
          '<div class="mw-search-box">' +
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7.2" cy="7.2" r="4.8"/><path d="M10.9 10.9L14 14" stroke-linecap="round"/></svg>' +
            '<input type="text" id="projectSearchInput" placeholder="搜索项目名称" value="' + esc(state.projectSearch) + '" />' +
          '</div>' +
        '</div>' +
        '<div class="mw-grid-3">' + projCards + '</div>' +
      '</section>' +

      '<section class="mw-home-card-panel">' +
        '<div class="mw-section-bar">' +
          '<div class="mw-section-title-group"><span class="mw-section-dot"></span><h3 class="mw-section-title">从模板创建</h3></div>' +
        '</div>' +
        '<div class="mw-grid-3">' + tplCards + '</div>' +
      '</section>' +
    '</div>';
  }

  /* ==========================================================================
     视图 2：待我处理（去重复前缀、独立正文锁定签、「导出草稿」、920px 舒适页宽）
     ========================================================================== */
  function renderInboxHtml() {
    var all = getInboxItemsForCurrentUser();
    var filtered = all.filter(function (item) {
      return state.inboxFilter === 'all' || item.type === state.inboxFilter;
    });

    var filters = [
      { id: 'all', label: '全部 (' + all.length + ')' },
      { id: 'review', label: '待验收' },
      { id: 'outbound', label: '发送前确认' },
      { id: 'join', label: '入项申请' },
      { id: 'blocked', label: '已阻塞' },
    ];

    var cards = filtered.length ? filtered.map(function (item) {
      var acts = '';
      if (item.type === 'outbound') {
        acts =
          '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-outbound-act="approve" data-item-id="' + esc(item.id) + '">确认发送</button>' +
          '<button type="button" class="mw-btn mw-btn-sm" data-outbound-act="export" data-item-id="' + esc(item.id) + '">导出草稿</button>' +
          '<button type="button" class="mw-btn mw-btn-danger-ghost mw-btn-sm" data-outbound-act="reject" data-item-id="' + esc(item.id) + '">取消发送</button>';
      } else if (item.type === 'join') {
        acts =
          '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-join-act="approve" data-item-id="' + esc(item.id) + '">同意加入</button>' +
          '<button type="button" class="mw-btn mw-btn-danger-ghost mw-btn-sm" data-join-act="reject" data-item-id="' + esc(item.id) + '">拒绝</button>';
      } else if (item.type === 'review') {
        acts = '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-open-task="' + esc(item.taskId) + '" data-task-project="' + esc(item.projectId) + '">打开验收</button>';
      } else {
        acts = '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-open-task="' + esc(item.taskId) + '" data-task-project="' + esc(item.projectId) + '">查看处理</button>';
      }

      var previewBlock = item.detailPreview
        ? '<div class="mw-inbox-preview">' +
            (item.lockedTag ? '<div class="mw-inbox-preview-head"><span>邮件正文预览</span><span class="mw-tag mw-tag-blue">' + esc(item.lockedTag) + '</span></div>' : '') +
            '<div>' + esc(item.detailPreview) + '</div>' +
          '</div>'
        : '';

      return '<div class="mw-inbox-card">' +
        '<div style="flex:1;min-width:0">' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
            '<span class="mw-tag ' + esc(item.badgeCls) + '">' + esc(item.typeLabel) + '</span>' +
            '<span class="mw-tag">' + esc(item.projectName) + '</span>' +
            '<span style="font-size:11.5px;color:#aaaeb2">' + esc(item.time) + '</span>' +
          '</div>' +
          '<div class="mw-inbox-title">' + esc(item.title) + '</div>' +
          '<div class="mw-inbox-meta">' + esc(item.summary) + '</div>' +
          previewBlock +
        '</div>' +
        '<div class="mw-inbox-acts">' + acts + '</div>' +
      '</div>';
    }).join('') :
      '<div class="mw-home-card-panel"><div class="mw-empty-state"><img src="./assets/project/noData.png" alt="" /><span>当前没有待处理事项</span></div></div>';

    return '<div class="mw-inbox-wrap">' +
      '<div class="mw-toolbar">' +
        '<div class="mw-toolbar-left">' +
          filters.map(function (f) {
            return '<button type="button" class="mw-pill-tab' + (state.inboxFilter === f.id ? ' is-active' : '') + '" data-inbox-filter="' + esc(f.id) + '">' + esc(f.label) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      cards +
    '</div>';
  }

  /* ==========================================================================
     视图 3：专家工作区（4 个子 Tab：我的专家 | 运行环境与引擎 | 项目内同事专家 | 个人技能与工具）
     「我的专家」含专职专家（选端↔选引擎强联动）、多引擎自由编组专家团与紧凑「运行环境总览条」
     「运行环境与引擎」含云端托管沙箱 + 桌面端自动识别个人设备 + 四态 Agent Harness 纳管 + 自定义 ACP 接入
     ========================================================================== */
  function renderExpertsHtml() {
    var uid = state.currentUserId;
    var mine = state.experts.filter(function (e) { return e.ownerId === uid; });
    var mineSingles = mine.filter(function (e) { return !e.isSquad; });
    var mineSquads = mine.filter(function (e) { return !!e.isSquad; });
    var visMemberIds = {};
    visibleProjects(uid).forEach(function (p) {
      p.members.forEach(function (m) { visMemberIds[m.userId] = true; });
    });
    var others = state.experts.filter(function (e) { return e.ownerId !== uid && visMemberIds[e.ownerId]; });
    var cloudHost = getHost('h-cloud');
    var myLocalHosts = getUserLocalHosts(uid);
    var myCurrentLocal = getUserCurrentLocalHost(uid);
    var myAvailHosts = getAvailableHostsForUser(uid);
    var onlineHostCount = myAvailHosts.filter(function (h) { return h.status === 'online'; }).length;

    var caretSvg = '<svg class="mw-dd-caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 4.5l3 3 3-3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    function singleCardHtml(ex, isMine) {
      var host = getHost(ex.hostId) || cloudHost;
      var avail = getExpertAvailability(ex);
      var isHostOnline = !host || host.status === 'online';
      var engineIssue = isMine ? getExpertEngineIssue(ex) : null;
      var isReady = isHostOnline && !engineIssue;
      var hostLabel = host
        ? (host.kind === 'cloud'
          ? '云端运行'
          : (isMine ? (host.status === 'online' ? host.name.replace(/^.+的\s*/, '本机 · ') : '本机离线') : getUser(ex.ownerId).name + '本机'))
        : '云端运行';
      var hostTitle = host ? (host.kind === 'cloud' ? '云端运行环境' : (isMine ? host.name : getUser(ex.ownerId).name + '本机')) : '云端运行环境';
      var engKey = 'engine:' + ex.id;
      var hostKey = 'host:' + ex.id;
      var engOpen = isMine && expertDropdownKey === engKey;
      var hostOpen = isMine && expertDropdownKey === hostKey;
      var hostHarnesses = getHostHarnesses(host);
      var readyCnt = getHostReadyHarnesses(host).length;

      var engMenuHtml = engOpen
        ? '<div class="mw-dd-menu mw-dd-menu-wide" role="menu">' +
            '<div class="mw-dd-menu-title">' + esc(host.kind === 'cloud' ? '云端已纳管引擎' : host.name + ' · 已纳管引擎') + '（' + readyCnt + '/' + hostHarnesses.length + ' 就绪）</div>' +
            hostHarnesses.map(function (hr) {
              var sel = ex.engine === hr.engineKey;
              var meta = getHarnessStateMeta(hr.state, host.kind === 'cloud');
              var canSelect = hr.state === 'ready';
              if (canSelect) {
                return '<button type="button" class="mw-dd-item' + (sel ? ' is-selected' : '') + '" data-select-engine="' + esc(ex.id) + '" data-engine-val="' + esc(hr.engineKey) + '">' +
                  '<span class="mw-dd-item-left"><span class="mw-dd-dot is-online"></span><span>' + esc(hr.displayName) + '</span>' + (hr.source === 'custom_acp' ? '<span class="mw-dd-acp-pill">ACP</span>' : '') + '</span>' +
                  '<span class="mw-dd-item-right">' + (sel ? '✓' : '已就绪') + '</span>' +
                '</button>';
              }
              return '<button type="button" class="mw-dd-item is-disabled" disabled title="该引擎在当前运行端未就绪，请前往运行环境与引擎启用">' +
                '<span class="mw-dd-item-left"><span class="mw-dd-dot ' + meta.dotClass + '"></span><span>' + esc(hr.displayName) + '</span></span>' +
                '<span class="mw-dd-reason">' + esc(meta.shortReason) + '</span>' +
              '</button>';
            }).join('') +
            '<div class="mw-dd-divider"></div>' +
            '<button type="button" class="mw-dd-footer-link" data-goto-runtimes="' + esc(host.id) + '">前往运行环境与引擎管理启用 →</button>' +
          '</div>'
        : '';

      var hostMenuHtml = hostOpen
        ? '<div class="mw-dd-menu mw-dd-menu-wide" role="menu">' +
            '<div class="mw-dd-menu-title">选择运行环境（云端 / 本人设备）</div>' +
            myAvailHosts.map(function (h) {
              var sel = ex.hostId === h.id;
              var hOn = h.status === 'online';
              var hHarnesses = getHostHarnesses(h);
              var hReady = getHostReadyHarnesses(h).length;
              var label = h.kind === 'cloud' ? '云端运行环境' : h.name;
              var disabledOffline = !hOn && !sel;
              return '<button type="button" class="mw-dd-item' + (sel ? ' is-selected' : '') + (disabledOffline ? ' is-disabled' : '') + '"' +
                (disabledOffline ? ' disabled title="设备当前离线，不可选为运行端"' : ' data-select-expert-host="' + esc(ex.id) + '" data-host-val="' + esc(h.id) + '"') + '>' +
                '<span class="mw-dd-item-left"><span class="mw-dd-dot ' + (hOn ? 'is-online' : 'is-offline') + '"></span><span>' + esc(label) + '</span></span>' +
                '<span class="' + (hOn ? 'mw-dd-item-right' : 'mw-dd-reason') + '">' + (hOn ? (hReady + '/' + hHarnesses.length + ' 就绪' + (sel ? ' ✓' : '')) : '离线不可选') + '</span>' +
              '</button>';
            }).join('') +
          '</div>'
        : '';

      var otherTagsHtml = !isMine
        ? '<div class="mw-expert-tags"><span class="mw-tag mw-tag-blue">' + esc(formatEngineDisplayName(ex.engine, host)) + '</span><span class="mw-tag">' + esc(hostLabel) + '</span></div>'
        : '';

      var issueBannerHtml = engineIssue
        ? '<div class="mw-engine-warn">' +
            '<div class="mw-engine-warn-text"><strong>' + esc(formatEngineDisplayName(ex.engine, host)) + '</strong> 在「' + esc(host.name) + '」处于 <strong>' + esc(engineIssue.reason) + '</strong> 状态，不会擅自切换引擎或云端。</div>' +
            '<div class="mw-engine-warn-acts">' +
              '<button type="button" class="mw-btn mw-btn-primary mw-btn-xs" data-goto-runtimes="' + esc(host.id) + '">一键前往启用 →</button>' +
              '<button type="button" class="mw-btn mw-btn-xs" data-quick-switch-engine="' + esc(ex.id) + '" data-engine-val="' + esc(engineIssue.fallbackEngine) + '">切换为 ' + esc(engineIssue.fallbackName) + '</button>' +
            '</div>' +
          '</div>'
        : '';

      var footNoteText = !isHostOnline
        ? '本机离线已暂停'
        : (engineIssue ? '目标端引擎待启用' : '任务与群聊可用');
      var footNoteClass = !isHostOnline ? ' is-danger' : (engineIssue ? ' is-warn' : '');

      return '<div class="mw-expert-card' + (isMine ? '' : ' is-other') + (engineIssue ? ' is-warn-card' : '') + '" data-expert-card="' + esc(ex.id) + '">' +
        '<div class="mw-expert-head">' +
          '<img src="' + esc(ex.avatar || './assets/experts/expert-1.png') + '" class="mw-expert-avatar" alt="" />' +
          '<div style="min-width:0;flex:1">' +
            '<div class="mw-expert-name">' + esc(isMine ? ex.baseName : expertDisplayName(ex)) + '</div>' +
            '<div class="mw-expert-owner">专职专家' + (isMine ? '' : ' · 由 ' + esc(getUser(ex.ownerId).name) + ' 维护') + '</div>' +
          '</div>' +
          '<span class="mw-tag ' + avail.tagClass + '">' + esc(avail.label) + '</span>' +
        '</div>' +
        '<div class="mw-expert-desc">' + esc(ex.desc) + '</div>' +
        otherTagsHtml +
        issueBannerHtml +
        '<div class="mw-expert-foot">' +
          (isMine
            ? '<span class="mw-expert-foot-note' + footNoteClass + '">' + esc(footNoteText) + '</span>' +
              '<div class="mw-expert-controls">' +
                '<div class="mw-dd-wrap">' +
                  '<button type="button" class="mw-dd-trigger is-engine' + (engOpen ? ' is-open' : '') + (engineIssue ? ' is-warn' : '') + '" data-toggle-expert-dd="' + esc(engKey) + '"><span>' + esc(formatEngineDisplayName(ex.engine, host)) + '</span>' + caretSvg + '</button>' +
                  engMenuHtml +
                '</div>' +
                '<div class="mw-dd-wrap">' +
                  '<button type="button" class="mw-dd-trigger' + (hostOpen ? ' is-open' : '') + (isHostOnline ? '' : ' is-offline') + '" data-toggle-expert-dd="' + esc(hostKey) + '" title="' + esc(hostTitle) + '"><span>' + esc(hostLabel) + '</span>' + caretSvg + '</button>' +
                  hostMenuHtml +
                '</div>' +
              '</div>'
            : '<span class="mw-expert-foot-note" style="color:#aaaeb2">归属 ' + esc(getUser(ex.ownerId).name) + ' 使用，仅展示名称与状态</span>') +
        '</div>' +
      '</div>';
    }

    function squadCardHtml(sq, isMine) {
      var rt = resolveSquadRuntime(sq);
      var avail = getExpertAvailability(sq);
      var memberRowsHtml = rt.members.map(function (m) {
        var isLeader = rt.leader && m.id === rt.leader.id;
        var mh = getHost(m.hostId);
        var mOnline = !mh || mh.status === 'online';
        var mIssue = isMine ? getExpertEngineIssue(m) : null;
        var mIsLocal = mh && mh.kind === 'local';
        var hostChip = mIsLocal
          ? '<span class="mw-tag ' + (mOnline ? '' : 'mw-tag-red') + '">' + (mOnline ? '本机' : '本机离线') + '</span>'
          : '<span class="mw-tag">云端</span>';
        return '<div class="mw-squad-member-row' + (mOnline ? (mIssue ? ' is-warn' : '') : ' is-offline') + '">' +
          '<img src="' + esc(m.avatar || './assets/experts/expert-1.png') + '" class="mw-squad-member-avatar" alt="" />' +
          '<span class="mw-squad-member-name">' + esc(m.baseName) + '</span>' +
          (isLeader ? '<span class="mw-squad-leader-badge">团长</span>' : '') +
          '<span class="mw-squad-member-meta">' +
            '<span class="mw-tag ' + (mIssue ? 'mw-tag-amber' : 'mw-tag-blue') + '">' + esc(formatEngineDisplayName(m.engine, mh)) + (mIssue ? ' · 待就绪' : '') + '</span>' +
            hostChip +
          '</span>' +
        '</div>';
      }).join('');

      var offlineWarnHtml = rt.offlineMembers.length
        ? '<div class="mw-squad-warn' + (rt.status === 'offline' ? ' is-danger' : '') + '">' +
            '成员「' + esc(rt.offlineMembers.map(function (m) { return m.baseName; }).join('、')) + '」绑定的本机已离线，不擅自切云端，请恢复连接或调整成员运行环境。' +
          '</div>'
        : '';

      return '<div class="mw-expert-card is-squad' + (isMine ? '' : ' is-other') + '" data-squad-card="' + esc(sq.id) + '">' +
        '<div class="mw-expert-head">' +
          '<img src="' + esc(sq.avatar || './assets/experts/expert-5.png') + '" class="mw-expert-avatar" alt="" />' +
          '<div style="min-width:0;flex:1">' +
            '<div class="mw-expert-name">' + esc(isMine ? sq.baseName : expertDisplayName(sq)) + '</div>' +
            '<div class="mw-expert-owner">多引擎专家团 · ' + rt.members.length + ' 位专家' + (isMine ? '' : ' · 由 ' + esc(getUser(sq.ownerId).name) + ' 维护') + '</div>' +
          '</div>' +
          '<span class="mw-tag ' + avail.tagClass + '">' + esc(avail.label) + '</span>' +
        '</div>' +
        '<div class="mw-expert-desc">' + esc(sq.desc) + '</div>' +
        (isMine ? '<div class="mw-squad-members">' + memberRowsHtml + '</div>' + offlineWarnHtml : '') +
        '<div class="mw-expert-foot">' +
          (isMine
            ? '<span class="mw-expert-foot-note">任务与群聊中可整体调用，引擎与设备随成员联动</span>' +
              '<div class="mw-expert-controls">' +
                '<button type="button" class="mw-btn mw-btn-sm" data-edit-squad="' + esc(sq.id) + '">调整成员</button>' +
              '</div>'
            : '<span class="mw-expert-foot-note" style="color:#aaaeb2">归属 ' + esc(getUser(sq.ownerId).name) + ' 使用，仅展示名称与状态</span>') +
        '</div>' +
      '</div>';
    }

    function renderRuntimeStripHtml() {
      var pillsHtml = myAvailHosts.map(function (h) {
        var on = h.status === 'online';
        var harnesses = getHostHarnesses(h);
        var readyCount = getHostReadyHarnesses(h).length;
        var titleText = h.kind === 'cloud'
          ? '云端运行环境'
          : (h.name + (h.isCurrentDevice ? '（当前本机）' : ''));
        return '<div class="mw-rt-pill' + (on ? '' : ' is-offline') + '">' +
          '<span class="mw-dd-dot ' + (on ? 'is-online' : 'is-offline') + '"></span>' +
          '<span class="mw-rt-pill-name">' + esc(titleText) + '</span>' +
          '<span class="mw-rt-pill-meta">' + (on ? ('在线 · ' + readyCount + '/' + harnesses.length + ' 引擎就绪') : '离线') + '</span>' +
        '</div>';
      }).join('');

      return '<div class="mw-home-card-panel mw-rt-overview-bar" id="runtimeOverviewStrip">' +
        '<div class="mw-rt-overview-top">' +
          '<div>' +
            '<h3 class="mw-section-title" style="display:inline-flex;align-items:center;gap:6px">运行环境总览 <span class="mw-tag mw-tag-blue">' + onlineHostCount + '/' + myAvailHosts.length + ' 端在线</span></h3>' +
            '<div class="mw-section-sub">自动识别云端托管沙箱与本人已登录桌面设备，各端引擎状态实时同步至专家下拉</div>' +
          '</div>' +
          '<div class="mw-rt-overview-actions">' +
            (myCurrentLocal
              ? '<button type="button" class="mw-btn mw-btn-sm" data-toggle-host="' + esc(myCurrentLocal.id) + '">' + (myCurrentLocal.status === 'online' ? '暂停本机连接' : '恢复本机连接') + '</button>'
              : '') +
            '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-exp-tab="runtimes" id="gotoRuntimesBtn">管理端与引擎 →</button>' +
          '</div>' +
        '</div>' +
        '<div class="mw-rt-pill-row">' + pillsHtml + '</div>' +
      '</div>';
    }

    function renderRuntimesTabHtml() {
      // 1. 上方「云端运行环境」大卡
      var cloudHarnesses = getHostHarnesses(cloudHost);
      var cloudReadyCnt = getHostReadyHarnesses(cloudHost).length;
      var cloudRowsHtml = cloudHarnesses.map(function (hr) {
        var meta = getHarnessStateMeta(hr.state, true);
        var byokControls = hr.supportsByok
          ? '<div class="mw-auth-seg" role="group" aria-label="配额来源">' +
              '<button type="button" class="mw-auth-seg-btn' + (hr.authMode !== 'byok' ? ' is-active' : '') + '" data-set-cloud-auth="' + esc(hr.engineKey) + '" data-auth-mode="platform">平台统一配额</button>' +
              '<button type="button" class="mw-auth-seg-btn' + (hr.authMode === 'byok' ? ' is-active' : '') + '" data-set-cloud-auth="' + esc(hr.engineKey) + '" data-auth-mode="byok">本人账号 / API Key</button>' +
            '</div>'
          : '<span class="mw-tag mw-tag-blue">平台配额 · 原生内置</span>';
        var toggleBtn = hr.canToggle
          ? '<button type="button" class="mw-btn mw-btn-xs' + (hr.state === 'ready' ? '' : ' mw-btn-primary') + '" data-toggle-harness="h-cloud:' + esc(hr.engineKey) + '">' + (hr.state === 'ready' ? '停用' : '一键启用') + '</button>'
          : '<span class="mw-tag mw-tag-green">默认启用</span>';
        var subHint = hr.supportsByok && hr.authMode === 'byok'
          ? '已绑定本人账号 / API Key（云端加密仅本人可用）'
          : hr.authHint;

        return '<div class="mw-harness-row' + (hr.state === 'ready' ? '' : ' is-muted') + '" data-harness-row="h-cloud:' + esc(hr.engineKey) + '">' +
          '<div class="mw-harness-info">' +
            '<div class="mw-harness-title-line">' +
              '<span class="mw-dd-dot ' + meta.dotClass + '"></span>' +
              '<strong>' + esc(hr.displayName) + '</strong>' +
              (hr.version ? '<span class="mw-harness-ver">' + esc(hr.version) + '</span>' : '') +
              '<span class="mw-tag ' + meta.tagClass + '">' + esc(meta.label) + '</span>' +
            '</div>' +
            '<div class="mw-harness-sub">' + esc(subHint) + '</div>' +
          '</div>' +
          '<div class="mw-harness-actions">' +
            byokControls +
            toggleBtn +
          '</div>' +
        '</div>';
      }).join('');

      var cloudCardHtml =
        '<div class="mw-home-card-panel mw-rt-cloud-card" style="margin-bottom:14px">' +
          '<div class="mw-section-bar" style="margin-bottom:10px">' +
            '<div>' +
              '<h3 class="mw-section-title" style="display:flex;align-items:center;gap:8px">云端运行环境 <span class="mw-tag mw-tag-green">7×24 在线</span><span class="mw-tag mw-tag-blue">' + cloudReadyCnt + '/' + cloudHarnesses.length + ' 引擎就绪</span></h3>' +
              '<div class="mw-section-sub">登录账号即自动发现平台托管安全沙箱 · ' + esc(cloudHost.quotaSummary || '运行健康') + '</div>' +
            '</div>' +
            '<span class="mw-rt-badge-soft">自动发现 · 免部署</span>' +
          '</div>' +
          '<div class="mw-harness-list">' + cloudRowsHtml + '</div>' +
        '</div>';

      // 2. 下方「我的个人设备（桌面端自动识别）」区
      var localDevicesHtml = myLocalHosts.map(function (h) {
        var on = h.status === 'online';
        var isScanning = scanningHostId === h.id;
        var harnesses = getHostHarnesses(h);
        var readyCnt = getHostReadyHarnesses(h).length;

        if (h.isCurrentDevice) {
          var matrixRows = harnesses.map(function (hr) {
            var meta = getHarnessStateMeta(hr.state, false);
            var actionHtml = '';
            if (hr.state === 'ready') {
              actionHtml = '<button type="button" class="mw-btn mw-btn-xs" data-toggle-harness="' + esc(h.id) + ':' + esc(hr.engineKey) + '">停用</button>';
            } else if (hr.state === 'disabled') {
              actionHtml = '<button type="button" class="mw-btn mw-btn-primary mw-btn-xs" data-toggle-harness="' + esc(h.id) + ':' + esc(hr.engineKey) + '">启用</button>';
            } else if (hr.state === 'needs_auth') {
              actionHtml = '<button type="button" class="mw-btn mw-btn-primary mw-btn-xs" data-auth-harness="' + esc(h.id) + ':' + esc(hr.engineKey) + '">完成本机登录 / 鉴权</button>';
            } else if (hr.state === 'not_installed') {
              actionHtml = '<button type="button" class="mw-btn mw-btn-soft mw-btn-xs" data-install-harness="' + esc(h.id) + ':' + esc(hr.engineKey) + '">一键安装引导 / 指定路径</button>';
            }

            return '<div class="mw-harness-row' + (hr.state === 'ready' ? '' : ' is-muted') + '" data-harness-row="' + esc(h.id) + ':' + esc(hr.engineKey) + '">' +
              '<div class="mw-harness-info">' +
                '<div class="mw-harness-title-line">' +
                  '<span class="mw-dd-dot ' + meta.dotClass + '"></span>' +
                  '<strong>' + esc(hr.displayName) + '</strong>' +
                  (hr.version ? '<span class="mw-harness-ver">' + esc(hr.version) + '</span>' : '') +
                  '<span class="mw-tag ' + meta.tagClass + '">' + esc(meta.label) + '</span>' +
                  (hr.source === 'custom_acp' ? '<span class="mw-tag mw-tag-blue">自定义 ACP</span>' : '') +
                '</div>' +
                '<div class="mw-harness-sub">' + esc(hr.detectPath) + ' · ' + esc(hr.authHint) + '</div>' +
              '</div>' +
              '<div class="mw-harness-actions">' + actionHtml + '</div>' +
            '</div>';
          }).join('');

          return '<div class="mw-device-card is-current" data-device-card="' + esc(h.id) + '">' +
            '<div class="mw-device-head">' +
              '<div style="min-width:0;flex:1">' +
                '<div class="mw-device-title">' +
                  '<strong>' + esc(h.name) + '</strong>' +
                  '<span class="mw-tag mw-tag-blue">当前本机</span>' +
                  '<span class="mw-tag ' + (on ? 'mw-tag-green' : 'mw-tag-red') + '">' + (on ? '在线 · OS 沙箱隔离中' : '已断开连接') + '</span>' +
                  '<span class="mw-tag">' + readyCnt + '/' + harnesses.length + ' 引擎就绪</span>' +
                '</div>' +
                '<div class="mw-device-meta">' + esc(h.osInfo) + '</div>' +
              '</div>' +
              '<div class="mw-device-head-acts">' +
                '<button type="button" class="mw-btn mw-btn-sm' + (isScanning ? ' is-scanning' : '') + '" data-rescan-host="' + esc(h.id) + '"' + (isScanning ? ' disabled' : '') + '>' + (isScanning ? '扫描探测中...' : '重新扫描本机') + '</button>' +
                '<button type="button" class="mw-btn mw-btn-sm" data-toggle-host="' + esc(h.id) + '">' + (on ? '暂停本机连接' : '恢复本机连接') + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="mw-device-dir-bar">' +
              '<div style="min-width:0;flex:1"><span style="color:#7c8085;font-size:12px">单目录授权：</span><code class="mw-dir-code">' + esc(h.mountDir) + '</code></div>' +
              '<button type="button" class="mw-btn mw-btn-xs" data-change-mount-dir="' + esc(h.id) + '">更换授权目录</button>' +
            '</div>' +
            '<div class="mw-harness-list">' + matrixRows + '</div>' +
          '</div>';
        }

        // 同账号其他个人电脑（离线示意）
        var briefHarnesses = harnesses.filter(function (hr) { return hr.state === 'ready'; }).map(function (hr) { return hr.displayName; }).join(' · ');
        return '<div class="mw-device-card is-offline-device" data-device-card="' + esc(h.id) + '">' +
          '<div class="mw-device-head">' +
            '<div style="min-width:0;flex:1">' +
              '<div class="mw-device-title">' +
                '<strong>' + esc(h.name) + '</strong>' +
                '<span class="mw-tag mw-tag-red">离线</span>' +
                '<span class="mw-tag">已登录桌面端</span>' +
              '</div>' +
              '<div class="mw-device-meta">' + esc(h.osInfo) + ' · ' + esc(h.lastHeartbeat) + '</div>' +
            '</div>' +
            '<span class="mw-tag">离线不可选</span>' +
          '</div>' +
          '<div class="mw-device-offline-note">' +
            '<span>上次同步已就绪引擎：' + esc(briefHarnesses || 'MobileWork 内置') + '</span>' +
            '<span>严格仅本人可见可用 · 不共享给同事</span>' +
          '</div>' +
        '</div>';
      }).join('');

      var localSectionHtml =
        '<div class="mw-home-card-panel">' +
          '<div class="mw-section-bar" style="margin-bottom:12px">' +
            '<div>' +
              '<h3 class="mw-section-title">我的个人设备（桌面端自动识别）</h3>' +
              '<div class="mw-section-sub">同一账号登录桌面端即自动发现并探测本地 Agent Harness，严格仅本人可见可用</div>' +
            '</div>' +
            '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-open-modal="add-custom-acp">+ 接入自定义本地引擎 (ACP)</button>' +
          '</div>' +
          '<div class="mw-device-stack">' + localDevicesHtml + '</div>' +
          '<div class="mw-rt-phase2-note">' +
            '<span>安全与演进边界：个人设备路径与本地凭据严格按账号隔离，同事不可见也不可调用；「团队共享服务器 / 公共执行节点」统一纳管留待二期演进。</span>' +
          '</div>' +
        '</div>';

      return cloudCardHtml + localSectionHtml;
    }

    var tabBar =
      '<div class="mw-toolbar">' +
        '<div class="mw-toolbar-left">' +
          '<button type="button" class="mw-pill-tab' + (state.expertsSubTab === 'mine' ? ' is-active' : '') + '" data-exp-tab="mine">我的专家 (' + mine.length + ')</button>' +
          '<button type="button" class="mw-pill-tab' + (state.expertsSubTab === 'runtimes' ? ' is-active' : '') + '" data-exp-tab="runtimes">运行环境与引擎 (' + onlineHostCount + '/' + myAvailHosts.length + ')</button>' +
          '<button type="button" class="mw-pill-tab' + (state.expertsSubTab === 'others' ? ' is-active' : '') + '" data-exp-tab="others">项目内同事专家 (' + others.length + ')</button>' +
          '<button type="button" class="mw-pill-tab' + (state.expertsSubTab === 'tools' ? ' is-active' : '') + '" data-exp-tab="tools">个人技能与工具</button>' +
        '</div>' +
      '</div>';

    var leftContent = '';
    if (state.expertsSubTab === 'mine') {
      leftContent =
        '<div class="mw-home-card-panel" style="margin-bottom:14px">' +
          '<div class="mw-section-bar" style="margin-bottom:12px">' +
            '<div><h3 class="mw-section-title">专职专家 (' + mineSingles.length + ')</h3><div class="mw-section-sub">每位专职专家「选端 ↔ 选引擎」实时联动所选运行端的真实就绪状态</div></div>' +
            '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-open-modal="create-expert">+ 新建专家</button>' +
          '</div>' +
          '<div class="mw-grid-2">' + (mineSingles.length ? mineSingles.map(function (e) { return singleCardHtml(e, true); }).join('') : '<div class="mw-empty-state" style="grid-column:1/-1"><img src="./assets/project/noData.png" alt="" /><span>暂未创建专职专家</span></div>') + '</div>' +
        '</div>' +
        '<div class="mw-home-card-panel" style="margin-bottom:14px">' +
          '<div class="mw-section-bar" style="margin-bottom:12px">' +
            '<div><h3 class="mw-section-title">专家团 (' + mineSquads.length + ')</h3><div class="mw-section-sub">由本人已有专职专家自由编组（1 位团长 + 多位成员），各自保留独立引擎与运行端</div></div>' +
            '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-open-modal="create-squad">+ 组建专家团</button>' +
          '</div>' +
          '<div class="mw-grid-2">' + (mineSquads.length ? mineSquads.map(function (s) { return squadCardHtml(s, true); }).join('') : '<div class="mw-empty-state" style="grid-column:1/-1"><img src="./assets/project/noData.png" alt="" /><span>暂未组建专家团，点击右上角即可组合本人专职专家</span></div>') + '</div>' +
        '</div>' +
        renderRuntimeStripHtml();
    } else if (state.expertsSubTab === 'runtimes') {
      leftContent = renderRuntimesTabHtml();
    } else if (state.expertsSubTab === 'others') {
      leftContent =
        '<div class="mw-home-card-panel">' +
          '<div style="font-size:12.5px;color:#7c8085;margin-bottom:12px">以下为已加入项目中同事启用的专家。每位成员的专家仅限本人调用，避免个人工具凭据与本地文件越权。</div>' +
          '<div class="mw-grid-2">' + (others.length ? others.map(function (e) { return e.isSquad ? squadCardHtml(e, false) : singleCardHtml(e, false); }).join('') : '<div class="mw-empty-state" style="grid-column:1/-1"><img src="./assets/project/noData.png" alt="" /><span>暂无同事专家</span></div>') + '</div>' +
        '</div>';
    } else {
      var myTools = state.toolsCatalog.map(function (tl) {
        var authed = !!tl.authByUser[uid];
        return '<div class="mw-cfg-row">' +
          '<div class="mw-cfg-row-left"><img src="' + esc(tl.icon) + '" class="mw-tool-logo" alt="" /><div><div style="font-weight:600;font-size:13px">' + esc(tl.name) + ' <span class="mw-tag ' + (tl.requireConfirm ? 'mw-tag-amber' : 'mw-tag-green') + '">' + esc(tl.policyLabel) + '</span></div><div style="font-size:12px;color:#7c8085">' + esc(tl.desc) + '</div></div></div>' +
          (authed
            ? '<button type="button" class="mw-btn mw-btn-sm" data-disconnect-tool="' + esc(tl.id) + '">断开授权</button>'
            : '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-open-tool-auth="' + esc(tl.id) + '">去连接</button>') +
        '</div>';
      }).join('');
      var mySkills = state.skillsCatalog.map(function (sk) {
        return '<div class="mw-cfg-row">' +
          '<div class="mw-cfg-row-left"><img src="' + esc(sk.icon) + '" class="mw-tool-logo" alt="" /><div><div style="font-weight:600;font-size:13px">' + esc(sk.name) + '</div><div style="font-size:12px;color:#7c8085">' + esc(sk.desc) + '</div></div></div>' +
          '<span class="mw-tag mw-tag-green">可用</span>' +
        '</div>';
      }).join('');
      leftContent =
        '<div class="mw-home-card-panel" style="margin-bottom:14px">' +
          '<div class="mw-section-bar" style="margin-bottom:10px"><h3 class="mw-section-title">个人工具授权（仅归本人使用）</h3></div>' +
          '<div class="mw-grid-2">' + myTools + '</div>' +
        '</div>' +
        '<div class="mw-home-card-panel">' +
          '<div class="mw-section-bar" style="margin-bottom:10px"><h3 class="mw-section-title">个人技能库</h3></div>' +
          '<div class="mw-grid-2">' + mySkills + '</div>' +
        '</div>';
    }

    return '<div class="mw-page-wrap">' +
      tabBar +
      '<div class="mw-expert-layout">' +
        '<div class="mw-expert-main">' + leftContent + '</div>' +
        '<aside class="mw-sidecar">' +
          '<div class="mw-sidecar-head">' +
            '<div class="mw-sidecar-title"><img src="./assets/brand/ai-message-avatar.png" alt="" /><span>AI 配置助手</span></div>' +
          '</div>' +
          '<div class="mw-sidecar-box">告诉我你想新建专职专家、编组多引擎专家团，或检查当前云端与本机各引擎的就绪状态，我直接帮你处理。</div>' +
          (expertAiDiagnosis ? '<div class="mw-sidecar-diag">' + expertAiDiagnosis + '</div>' : '') +
          '<button type="button" class="mw-btn mw-btn-soft" id="aiDiagnoseRuntimesBtn" style="justify-content:flex-start">诊断当前端与引擎就绪状态</button>' +
          '<button type="button" class="mw-btn mw-btn-soft" id="aiQuickBuildExpertBtn" style="justify-content:flex-start">一键配置：法务合规审稿专家</button>' +
          '<button type="button" class="mw-btn mw-btn-soft" id="aiQuickBuildSquadBtn" style="justify-content:flex-start">一键组建：发版护航专家团</button>' +
          '<div class="mw-td-ai-composer">' +
            '<textarea id="expertAiPrompt" class="mw-textarea" rows="3" placeholder="例如：帮我建一个用 Claude Code 的数据分析专家，或检查本机 Codex 状态..."></textarea>' +
            '<button type="button" class="mw-btn mw-btn-primary" id="expertAiSubmitBtn" style="width:100%">生成并保存</button>' +
          '</div>' +
        '</aside>' +
      '</div>' +
    '</div>';
  }

  /* ==========================================================================
     视图 4：项目详情（4 个清爽 Tab：会话 | 任务 | 资产 | 动态 + 原版右侧冰蓝配置栏）
     ========================================================================== */
  function renderProjectDetailHtml() {
    var proj = getProject(state.activeProjectId);
    if (!proj) return renderProjectsHomeHtml();

    var projTasks = state.tasks.filter(function (t) { return t.projectId === proj.id && t.status !== 'canceled'; });
    var projAssets = state.assets.filter(function (a) { return a.projectId === proj.id; });

    var chatUnreadCnt = getProjectChatUnreadCount(proj.id, state.currentUserId);
    var tabs = [
      { id: 'chat', label: '会话', unreadCount: chatUnreadCnt, annot: 'chat' },
      { id: 'tasks', label: '任务', count: projTasks.length, annot: 'tasks' },
      { id: 'assets', label: '资产', count: projAssets.length },
      { id: 'activity', label: '动态', annot: 'activity' },
    ];

    var tabBtns = tabs.map(function (tb) {
      var active = state.activeProjectTab === tb.id;
      var unreadBadge = tb.unreadCount > 0
        ? '<span class="mw-tab-unread-pill" title="有 ' + tb.unreadCount + ' 条未读会话消息">' + (tb.unreadCount > 99 ? '99+' : tb.unreadCount) + '</span>'
        : '';
      return '<button type="button" class="mw-tab-btn' + (active ? ' is-active' : '') + '" data-project-tab="' + esc(tb.id) + '">' +
        '<span class="mw-tab-label-wrap">' + esc(tb.label) + '</span>' +
        unreadBadge +
        (tb.count != null ? '<span class="mw-tab-count">' + tb.count + '</span>' : '') +
        (tb.annot ? annotPinHtml(tb.annot) : '') +
      '</button>';
    }).join('');

    var bodyHtml = '';
    var isFlush = state.activeProjectTab === 'chat';
    if (state.activeProjectTab === 'chat') bodyHtml = renderProjectChatHtml(proj);
    else if (state.activeProjectTab === 'tasks') bodyHtml = renderProjectTasksHtml(proj);
    else if (state.activeProjectTab === 'assets') bodyHtml = renderProjectAssetsHtml(proj);
    else if (state.activeProjectTab === 'activity') bodyHtml = renderProjectActivityHtml(proj);

    var showRail = isConfigRailShown();
    var railHtml = showRail ? renderProjectConfigRailHtml(proj) : '';

    return '<div class="mw-project-layout">' +
      '<div class="mw-project-center">' +
        '<div class="mw-project-tabbar">' +
          '<div class="mw-tab-list">' + tabBtns + '</div>' +
          '<div class="mw-tabbar-right">' +
            '<button type="button" class="mw-rail-toggle-icon' + (showRail ? ' is-open' : '') + '" id="toggleConfigRailBtn" title="' + (showRail ? '收起项目配置栏' : '展开项目配置栏') + '" aria-label="切换项目配置栏">' +
              '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.2" width="12" height="11.6" rx="2"/><path d="M10.4 2.2v11.6"/></svg>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="mw-project-tab-body' + (isFlush ? ' is-flush' : '') + '" id="projectTabBody">' +
          bodyHtml +
        '</div>' +
      '</div>' +
      railHtml +
    '</div>';
  }

  /* 右侧常驻冰蓝「项目配置」面板（1:1 复刻 PRD 021/032 + 按项目隔离 + 环境与用量小卡） */
  function renderProjectConfigRailHtml(proj) {
    var canEdit = isProjectAdmin(proj);
    var pTools = (proj.toolIds || []).map(getTool).filter(Boolean);
    var pExperts = (proj.expertTemplateIds || []).map(getExpertTemplate).filter(Boolean);
    var pSkills = (proj.skillIds || []).map(getSkill).filter(Boolean);
    var projMemberIds = proj.members.map(function (m) { return m.userId; });
    var linkedHosts = state.hosts.filter(function (h) { return h.kind === 'local' && h.projectBound !== false && projMemberIds.indexOf(h.ownerId) !== -1; });

    var toolIcons = pTools.length ? pTools.map(function (tl) {
      return '<img src="' + esc(tl.icon) + '" class="mw-rail-tool-icon" title="' + esc(tl.name) + '" alt="" />';
    }).join('') : '<span style="font-size:12px;color:#aaaeb2">未配置工具</span>';

    var expIcons = pExperts.length ? pExperts.map(function (et) {
      return '<img src="' + esc(et.avatar) + '" class="mw-rail-avatar" title="' + esc(et.name) + '" alt="" />';
    }).join('') : '<span style="font-size:12px;color:#aaaeb2">未配置专家模板</span>';

    var skillIcons = pSkills.length ? pSkills.map(function (sk) {
      return '<img src="' + esc(sk.icon) + '" class="mw-rail-tool-icon" title="' + esc(sk.name) + '" alt="" />';
    }).join('') : '<span style="font-size:12px;color:#aaaeb2">未配置技能</span>';

    return '<aside class="mw-config-rail" aria-label="项目配置">' +
      '<div class="mw-rail-title">' +
        '<span class="mw-rail-title-left"><span>✦</span><span>项目配置</span></span>' +
      '</div>' +

      '<div class="mw-rail-card" data-open-modal="cfg-instruction">' +
        '<div class="mw-rail-card-head"><span class="mw-rail-card-name">指令</span>' + (canEdit ? '<span class="mw-rail-plus">+</span>' : '<span style="font-size:11px;color:#aaaeb2">查看</span>') + '</div>' +
        '<div class="mw-rail-text">' + esc(proj.instruction || '暂未设置项目指令') + '</div>' +
      '</div>' +

      '<div class="mw-rail-card" data-open-modal="cfg-tools">' +
        '<div class="mw-rail-card-head"><span class="mw-rail-card-name">工具 <span class="mw-rail-card-num">' + pTools.length + '</span></span>' + (canEdit ? '<span class="mw-rail-plus">+</span>' : '<span style="font-size:11px;color:#aaaeb2">授权</span>') + '</div>' +
        '<div class="mw-rail-icons">' + toolIcons + '</div>' +
      '</div>' +

      '<div class="mw-rail-card" data-open-modal="cfg-experts">' +
        '<div class="mw-rail-card-head"><span class="mw-rail-card-name">项目专家模板 <span class="mw-rail-card-num">' + pExperts.length + '</span></span>' + (canEdit ? '<span class="mw-rail-plus">+</span>' : '<span style="font-size:11px;color:#aaaeb2">启用</span>') + '</div>' +
        '<div class="mw-rail-icons">' + expIcons + '</div>' +
      '</div>' +

      '<div class="mw-rail-card" data-open-modal="cfg-skills">' +
        '<div class="mw-rail-card-head"><span class="mw-rail-card-name">技能 <span class="mw-rail-card-num">' + pSkills.length + '</span></span>' + (canEdit ? '<span class="mw-rail-plus">+</span>' : '<span style="font-size:11px;color:#aaaeb2">查看</span>') + '</div>' +
        '<div class="mw-rail-icons">' + skillIcons + '</div>' +
      '</div>' +

      '<div class="mw-rail-card" data-open-modal="cfg-env">' +
        '<div class="mw-rail-card-head"><span class="mw-rail-card-name">环境与用量</span><span style="font-size:11px;color:#1890ff">详情</span></div>' +
        '<div style="font-size:12px;color:#7c8085;display:flex;justify-content:space-between"><span>本月额度 ' + proj.aiBudgetUsed + '%</span><span>本机目录 ' + linkedHosts.length + '</span></div>' +
      '</div>' +
    '</aside>';
  }

  /* ---------- 项目子视图 A：会话（公开群 + 多人小群 + 项目助手 + 置顶折叠 + 归档箱 + 右键菜单 + 未读定位） ---------- */
  function getVisibleThreads(proj, uid) {
    var all = state.threads.filter(function (th) {
      return isThreadVisibleToUser(th, proj, uid);
    });
    var archived = [];
    var pinned = [];
    var smallAndPrivate = [];
    var groups = [];
    all.forEach(function (th) {
      var pref = getThreadPref(th.id, uid);
      if (pref.archived) {
        archived.push(th);
      } else if (pref.pinned) {
        pinned.push(th);
      } else if (th.kind === 'group') {
        groups.push(th);
      } else {
        smallAndPrivate.push(th);
      }
    });
    return {
      all: all,
      archived: archived,
      pinned: pinned,
      smallAndPrivate: smallAndPrivate,
      groups: groups,
    };
  }

  function renderProjectChatHtml(proj) {
    ensureChatStateMaps();
    var uid = state.currentUserId;
    var vis = getVisibleThreads(proj, uid);
    var threads = vis.all;
    if (!threads.some(function (th) { return th.id === state.activeThreadId; })) {
      var fallback = vis.pinned[0] || vis.groups[0] || vis.smallAndPrivate[0] || vis.archived[0] || null;
      state.activeThreadId = fallback ? fallback.id : null;
    }
    var active = threads.find(function (th) { return th.id === state.activeThreadId; }) || null;
    var muteSvg = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" class="mw-mute-icon" aria-label="免打扰"><path d="M6.4 3.2A3.6 3.6 0 0 1 11.6 6.4v2.3l1.1 1.6H11"/><path d="M4.4 6.4v2.3l-1.1 1.6h5.5"/><path d="M6.5 12.2a1.7 1.7 0 0 0 3 0"/><path d="M2.4 2.4l11.2 11.2"/></svg>';

    function renderThreadBtn(th, isPinnedRow) {
      var isAct = active && th.id === active.id;
      var stats = getThreadUnreadStats(th, uid);
      var pref = stats.pref;
      var av = '';
      var avCls = 'mw-thread-avatar';
      if (th.kind === 'assistant') {
        av = '<img src="./assets/brand/ai-message-avatar.png" alt="" />';
      } else if (th.kind === 'small_group') {
        av = '小';
        avCls += ' is-small';
      } else {
        av = '群';
      }

      var lastMsg = th.messages && th.messages.length ? th.messages[th.messages.length - 1] : null;
      var lastPreview = '';
      if (lastMsg) {
        lastPreview = (lastMsg.senderKind === 'system' ? '' : (lastMsg.sender + ': ')) + lastMsg.text;
      } else {
        lastPreview = th.sub || '';
      }

      var draftTxt = (!isAct && state.draftByThread && state.draftByThread[th.id]) ? state.draftByThread[th.id] : '';
      var prefixHtml = '';
      if (stats.mentionMeIds.length > 0) {
        prefixHtml = '<span class="mw-mention-tag is-me" data-jump-mention="me" data-thread-id="' + esc(th.id) + '" title="点击定位最早 @我 原文">[有人@我]</span> ';
      } else if (stats.mentionAllIds.length > 0) {
        prefixHtml = '<span class="mw-mention-tag is-all" data-jump-mention="all" data-thread-id="' + esc(th.id) + '" title="点击定位最早 @所有人 原文">[@所有人]</span> ';
      } else if (draftTxt) {
        prefixHtml = '<span class="mw-draft-tag">[草稿]</span> ';
        lastPreview = draftTxt;
      }

      var rightBadgeHtml = '';
      if (pref.notifyMode === 'mute') {
        rightBadgeHtml = '<span class="mw-thread-right">' +
          muteSvg +
          (stats.totalUnread > 0 ? '<span class="mw-unread-pill is-muted">' + esc(stats.displayCount) + '</span>' : '') +
        '</span>';
      } else if (stats.totalUnread > 0) {
        var modeTip = pref.notifyMode === 'mention_me' ? ' title="仅 @我 提醒（保留全部未读计数）"' : '';
        rightBadgeHtml = '<span class="mw-thread-right"' + modeTip + '>' +
          (pref.notifyMode === 'mention_me' ? '<span class="mw-mode-at-dot" title="仅 @我 提醒">@</span>' : '') +
          '<span class="mw-unread-pill' + (pref.notifyMode === 'mention_me' && stats.mentionMeIds.length === 0 ? ' is-soft' : '') + '">' + esc(stats.displayCount) + '</span>' +
        '</span>';
      } else if (pref.notifyMode === 'mention_me') {
        rightBadgeHtml = '<span class="mw-thread-right"><span class="mw-mode-at-dot" title="仅 @我 提醒">@</span></span>';
      }

      return '<div class="mw-thread-item-wrap' + (isAct ? ' is-active' : '') + (isPinnedRow ? ' is-pinned' : '') + '">' +
        '<button type="button" class="mw-thread-item' + (isAct ? ' is-active' : '') + '" data-select-thread="' + esc(th.id) + '" title="右键可置顶、归档、设置免打扰或删除">' +
          '<span class="' + avCls + '">' + av + '</span>' +
          '<span class="mw-thread-meta">' +
            '<div class="mw-thread-top-row">' +
              '<span class="mw-thread-name">' + esc(th.name) + '</span>' +
              rightBadgeHtml +
            '</div>' +
            '<div class="mw-thread-sub">' + prefixHtml + '<span>' + esc(lastPreview) + '</span></div>' +
          '</span>' +
        '</button>' +
      '</div>';
    }

    var threadListHtml = '';
    if (state.archivedDrawerOpen) {
      threadListHtml =
        '<div class="mw-archive-drawer-head">' +
          '<button type="button" class="mw-archive-back-btn" id="closeArchivedDrawerBtn">← 返回</button>' +
          '<span class="mw-archive-drawer-title">归档会话 (' + vis.archived.length + ')</span>' +
        '</div>' +
        (vis.archived.length
          ? vis.archived.map(function (th) { return renderThreadBtn(th, false); }).join('')
          : '<div class="mw-thread-empty-hint">暂无已归档会话</div>');
    } else {
      var archiveEntryHtml = '';
      if (vis.archived.length > 0) {
        var archUnread = 0;
        var archHasMentionMe = false;
        vis.archived.forEach(function (th) {
          var st = getThreadUnreadStats(th, uid);
          archUnread += st.totalUnread;
          if (st.mentionMeIds.length > 0) archHasMentionMe = true;
        });
        archiveEntryHtml =
          '<button type="button" class="mw-archive-entry" id="openArchivedDrawerBtn">' +
            '<span class="mw-archive-icon">📦</span>' +
            '<span class="mw-archive-meta">' +
              '<span class="mw-archive-title">归档会话</span>' +
              '<span class="mw-archive-sub">' + vis.archived.length + ' 个已归档群聊</span>' +
            '</span>' +
            (archHasMentionMe
              ? '<span class="mw-unread-pill" style="margin-right:4px">@</span>'
              : (archUnread > 0 ? '<span class="mw-unread-pill is-muted" style="margin-right:4px">' + (archUnread > 99 ? '99+' : archUnread) + '</span>' : '')) +
            '<span class="mw-archive-arrow">›</span>' +
          '</button>';
      }

      var pinnedHtml = '';
      if (vis.pinned.length > 0) {
        var isPinnedCollapsed = !!state.pinnedCollapsedByUser[uid];
        var pinnedUnreadSum = 0;
        var pinnedHasMe = false;
        vis.pinned.forEach(function (th) {
          var st = getThreadUnreadStats(th, uid);
          if (st.pref.notifyMode !== 'mute') pinnedUnreadSum += st.totalUnread;
          if (st.mentionMeIds.length > 0) pinnedHasMe = true;
        });
        pinnedHtml =
          '<div class="mw-pinned-section">' +
            '<div class="mw-thread-sec-title is-pinned-head">' +
              '<span>📌 置顶会话 · ' + vis.pinned.length + '</span>' +
              '<button type="button" class="mw-pinned-toggle-btn" id="togglePinnedThreadsBtn">' +
                (isPinnedCollapsed ? '展开 ▾' : '收起 ▴') +
              '</button>' +
            '</div>' +
            (isPinnedCollapsed
              ? '<button type="button" class="mw-pinned-collapsed-bar" id="expandPinnedThreadsBar">' +
                  '<span>已折叠 ' + vis.pinned.length + ' 个置顶会话</span>' +
                  '<span class="mw-thread-right">' +
                    (pinnedHasMe ? '<span class="mw-mention-tag is-me" style="font-size:11px">[有人@我]</span>' : '') +
                    (pinnedUnreadSum > 0 ? '<span class="mw-unread-pill">' + (pinnedUnreadSum > 99 ? '99+' : pinnedUnreadSum) + '</span>' : '') +
                  '</span>' +
                '</button>'
              : vis.pinned.map(function (th) { return renderThreadBtn(th, true); }).join('')) +
          '</div>';
      }

      threadListHtml =
        '<button type="button" class="mw-thread-new-btn" id="newThreadBtn" data-open-modal="create-thread">+ 新建会话</button>' +
        archiveEntryHtml +
        pinnedHtml +
        '<div class="mw-thread-sec-title"><span>私聊与小群</span><span>' + vis.smallAndPrivate.length + '</span></div>' +
        (vis.smallAndPrivate.length ? vis.smallAndPrivate.map(function (th) { return renderThreadBtn(th, false); }).join('') : '<div class="mw-thread-empty-hint">暂无私聊与小群</div>') +
        '<div class="mw-thread-sec-title" style="margin-top:6px"><span>项目公开群聊</span><span>' + vis.groups.length + '</span></div>' +
        (vis.groups.length ? vis.groups.map(function (th) { return renderThreadBtn(th, false); }).join('') : '<div class="mw-thread-empty-hint">暂无项目公开群聊</div>');
    }

    if (!active) {
      return '<div class="mw-chat-layout">' +
        '<div class="mw-thread-list">' + threadListHtml + '</div>' +
        '<div class="mw-chat-main"><div class="mw-empty-state"><img src="./assets/project/noData.png" alt="" /><span>暂无会话，点击左侧「+ 新建会话」开始</span></div></div>' +
      '</div>';
    }
    var activeStats = getThreadUnreadStats(active, uid);
    var unreadSet = {};
    getUnreadMsgIds(active.id, uid).forEach(function (id) { unreadSet[id] = true; });
    var msgsHtml = active.messages.map(function (m) {
      // 系统提示改用居中轻量提醒条，不顶机器人头像
      if (m.senderKind === 'system') {
        return '<div class="mw-msg-system-bar' + (m.isDanger ? ' is-danger' : '') + '" data-msg-id="' + esc(m.id) + '">' +
          '<span>⚠</span>' +
          '<div><strong>' + esc(m.text) + '</strong>' + (m.detail ? '<div style="margin-top:2px;font-size:12px">' + esc(m.detail) + '</div>' : '') + '</div>' +
        '</div>';
      }

      var isMe = m.senderId && m.senderId === uid;
      var isAiMsg = m.senderKind === 'assistant' || m.senderKind === 'expert' || !!m.isAi;
      var isUnread = !!unreadSet[m.id];
      var isHl = chatHighlightMsgId === m.id;
      var cls = 'mw-msg-row' + (isMe ? ' is-me' : '') + (isAiMsg ? ' is-ai' : '') + (isHl ? ' is-highlight-pulse' : '');

      var avatarHtml = '';
      if (m.senderKind === 'expert' && m.expertAvatar) {
        avatarHtml = '<span class="mw-avatar-28" style="background:transparent;overflow:hidden"><img src="' + esc(m.expertAvatar) + '" style="width:28px;height:28px;border-radius:50%;object-fit:cover" alt="" /></span>';
      } else if (isAiMsg) {
        avatarHtml = '<span class="mw-avatar-28" style="background:transparent;overflow:hidden"><img src="./assets/brand/ai-message-avatar.png" style="width:28px;height:28px;border-radius:50%" alt="" /></span>';
      } else {
        var su = m.senderId ? getUser(m.senderId) : { color: 'is-slate' };
        avatarHtml = '<span class="mw-avatar-28 ' + esc(su.color || 'is-blue') + '">' + esc(m.sender.slice(0, 1)) + '</span>';
      }

      var cardHtml = '';
      if (m.card) {
        if (m.card.kind === 'create-task') {
          cardHtml = '<div class="mw-msg-card">' +
            '<div class="mw-msg-card-title">新建任务确认：' + esc(m.card.title) + '</div>' +
            '<div style="font-size:12px;color:#383c40">负责人：' + esc(getUser(m.card.ownerId).name) + ' ｜ 执行者：' + esc(m.card.execLabel) + '</div>' +
            '<div class="mw-msg-card-actions">' +
              (m.card.done
                ? '<span class="mw-tag mw-tag-green">已加入项目任务</span>' +
                  (m.card.createdTaskId ? '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-open-task="' + esc(m.card.createdTaskId) + '">打开任务 #' + esc(m.card.createdTaskId) + ' →</button>' : '')
                : '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-confirm-chat-task="' + esc(m.id) + '">确认创建</button>') +
            '</div>' +
          '</div>';
        } else if (m.card.kind === 'upgrade-group') {
          cardHtml = '<div class="mw-msg-card is-warn">' +
            '<div class="mw-msg-card-title">确认邀请「' + esc(m.card.targetName) + '」并将当前对话升级为项目群聊？</div>' +
            '<div style="font-size:12px;color:#7c5200">确认后将转为项目公开群聊，本会话历史记录将对项目全员可见。</div>' +
            '<div class="mw-msg-card-actions">' +
              (m.card.done
                ? '<span class="mw-tag mw-tag-green">已升级为项目公开群聊</span>'
                : '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-confirm-upgrade-group="' + esc(m.id) + '">确认拉群</button>') +
            '</div>' +
          '</div>';
        } else if (m.card.kind === 'expert-answer') {
          cardHtml = '<div class="mw-msg-card">' +
            '<div class="mw-msg-card-actions" style="margin-top:0;align-items:center">' +
              (m.card.converted
                ? '<span class="mw-tag mw-tag-green">已转为项目任务</span>' +
                  (m.card.createdTaskId ? '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-open-task="' + esc(m.card.createdTaskId) + '">打开任务 #' + esc(m.card.createdTaskId) + ' →</button>' : '')
                : '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-convert-msg-task="' + esc(m.id) + '">转为项目任务</button>') +
            '</div>' +
          '</div>';
        }
      }

      var inlineActs = '';
      if (active.kind === 'group' && m.canSyncTaskId) {
        var syncTask = getTask(m.canSyncTaskId);
        if (syncTask && (syncTask.ownerId === uid || isProjectAdmin(proj, uid))) {
          inlineActs = '<div class="mw-msg-inline-acts">' +
            '<button type="button" class="mw-msg-link-btn" data-sync-decision-msg="' + esc(m.id) + '" data-sync-task="' + esc(m.canSyncTaskId) + '">同步为任务定稿</button>' +
          '</div>';
        }
      }

      var unreadTagHtml = isUnread ? '<span class="mw-msg-unread-tag">未读</span>' : '';
      var hideMeSender = active.kind === 'assistant' && isMe;
      var senderRow = hideMeSender
        ? '<div class="mw-msg-sender"><span>' + esc(m.time) + '</span></div>'
        : '<div class="mw-msg-sender"><span>' + esc(m.sender) + '</span><span>' + esc(m.time) + '</span>' + unreadTagHtml + '</div>';

      return '<div class="' + cls + '" data-msg-id="' + esc(m.id) + '">' +
        avatarHtml +
        '<div class="mw-msg-body">' +
          senderRow +
          '<div class="mw-msg-bubble">' + esc(m.text) + cardHtml + '</div>' +
          inlineActs +
        '</div>' +
      '</div>';
    }).join('');

    // 动态正向快捷词（严格按当前登录账号匹配同事与本人专家，绝不放诱导报错指令）
    var otherMember = proj.members.find(function (m) { return m.userId !== uid; });
    var otherName = otherMember ? getUser(otherMember.userId).name : '同事';
    var myExperts = state.experts.filter(function (e) { return e.ownerId === uid; });
    var myFirstExpert = myExperts[0];

    var quickChips = active.kind === 'assistant'
      ? [
          { key: 'progress', label: '查看当前项目进展' },
          { key: 'split', label: '帮我新建一个发布会预演检查任务' },
          { key: 'pull', label: '@' + otherName + ' 一起核对竞品价格' },
        ]
      : (myFirstExpert
          ? [{ key: 'my-expert', label: '@' + myFirstExpert.baseName + ' 拟定 3 条发布会主标题' }]
          : [{ key: 'progress', label: '汇总当前群聊待跟进事项' }]);

    // 群聊顶栏右侧：成员叠排（保持简洁，不放多余状态标）
    var headRight = '';
    if (active.kind === 'group' || active.kind === 'small_group') {
      var memberIds = active.kind === 'group' ? proj.members.map(function (m) { return m.userId; }) : (active.members || []);
      var stacks = memberIds.map(function (mId) {
        var u = getUser(mId);
        return '<span class="mw-avatar-20 ' + esc(u.color || 'is-blue') + '" title="' + esc(u.name) + '">' + esc(u.name.slice(0, 1)) + '</span>';
      }).join('');
      var scopeTxt = active.kind === 'group'
        ? ('全员可见 · ' + memberIds.length + ' 人 · ' + active.messages.length + ' 条')
        : ('小群 · ' + memberIds.length + ' 人 · ' + active.messages.length + ' 条');
      headRight =
        '<div class="mw-chat-head-right">' +
          '<div class="mw-avatar-stack"><span class="mw-avatar-stack-circles">' + stacks + '</span><span style="font-size:12px;color:#7c8085">' + scopeTxt + '</span></div>' +
        '</div>';
    } else {
      headRight =
        '<div class="mw-chat-head-right">' +
          '<span class="mw-tag">仅本人可见</span>' +
        '</div>';
    }

    // 底部居中悬浮指引胶囊（不占顶部空间：@我 / @所有人 定位 + 下方有 N 条新消息）
    var belowCount = chatBelowNewCountByThread[active.id] || 0;
    var bottomPills = [];
    if (activeStats.mentionMeIds.length > 0) {
      bottomPills.push(
        '<button type="button" class="mw-below-new-pill is-mention-me" data-jump-next-mention="me" data-thread-id="' + esc(active.id) + '" title="点击定位最早 @我 原文，不清除中间未读">' +
          '<span>⌄ 有人@我（' + activeStats.mentionMeIds.length + ' 条）</span>' +
        '</button>'
      );
    } else if (activeStats.mentionAllIds.length > 0) {
      bottomPills.push(
        '<button type="button" class="mw-below-new-pill is-mention-all" data-jump-next-mention="all" data-thread-id="' + esc(active.id) + '" title="点击定位 @所有人 原文">' +
          '<span>⌄ @所有人（' + activeStats.mentionAllIds.length + ' 条）</span>' +
        '</button>'
      );
    }
    if (belowCount > 0) {
      bottomPills.push(
        '<button type="button" class="mw-below-new-pill" id="scrollToLatestBtn" data-thread-id="' + esc(active.id) + '">⌄ 下方有 ' + belowCount + ' 条新消息</button>'
      );
    }
    var belowPillHtml = bottomPills.length
      ? '<div class="mw-chat-bottom-pills">' + bottomPills.join('') + '</div>'
      : '';

    // @ 上浮选择浮层（群聊新增 @所有人 + 成员 / 我的专家 / 同事专家[置灰不可选] / 项目资产文件）
    var mentionPopHtml = '';
    if (chatMentionOpen) {
      var projAssets = state.assets.filter(function (a) { return a.projectId === proj.id; });
      var colExperts = state.experts.filter(function (e) {
        return e.ownerId !== uid && proj.members.some(function (m) { return m.userId === e.ownerId; });
      });
      var mentionAllRow = (active.kind === 'group' || active.kind === 'small_group')
        ? '<button type="button" class="mw-mention-item" data-insert-mention="@所有人 ">' +
            '<span class="mw-avatar-20 is-orange">全</span><span>所有人</span><span style="margin-left:auto;font-size:11px;color:#aaaeb2">全员广播</span>' +
          '</button>'
        : '';
      mentionPopHtml = '<div class="mw-mention-popover" id="chatMentionPopover">' +
        '<div class="mw-mention-group">项目成员</div>' +
        mentionAllRow +
        proj.members.filter(function (m) { return m.userId !== uid; }).map(function (m) {
          var u = getUser(m.userId);
          return '<button type="button" class="mw-mention-item" data-insert-mention="@' + esc(u.name) + ' ">' +
            '<span class="mw-avatar-20 ' + esc(u.color || 'is-blue') + '">' + esc(u.name.slice(0, 1)) + '</span><span>' + esc(u.name) + '</span>' +
          '</button>';
        }).join('') +
        '<div class="mw-mention-group">我的专家与专家团（可直接调用）</div>' +
        (myExperts.length ? myExperts.map(function (ex) {
          var metaTag = ex.isSquad ? ('专家团 · ' + resolveSquadRuntime(ex).members.length + '位') : ex.engine;
          return '<button type="button" class="mw-mention-item" data-insert-mention="@' + esc(ex.baseName) + ' ">' +
            '<img src="' + esc(ex.avatar) + '" style="width:18px;height:18px;border-radius:50%" alt="" /><span>' + esc(ex.baseName) + '</span><span style="margin-left:auto;font-size:11px;color:#aaaeb2">' + esc(metaTag) + '</span>' +
          '</button>';
        }).join('') : '<div style="padding:4px 8px;font-size:11.5px;color:#aaaeb2">暂无我的专家</div>') +
        (colExperts.length
          ? '<div class="mw-mention-group">同事的专家（仅归属人可调用）</div>' +
            colExperts.map(function (ex) {
              var oname = getUser(ex.ownerId).name;
              return '<button type="button" class="mw-mention-item is-disabled" data-disabled-expert="' + esc(expertDisplayName(ex)) + '" data-owner-name="' + esc(oname) + '">' +
                '<img src="' + esc(ex.avatar) + '" style="width:18px;height:18px;border-radius:50%;opacity:.45" alt="" /><span>' + esc(expertDisplayName(ex)) + '</span><span style="margin-left:auto;font-size:10.5px">仅本人</span>' +
              '</button>';
            }).join('')
          : '') +
        '<div class="mw-mention-group">引用项目资产</div>' +
        projAssets.slice(0, 4).map(function (a) {
          return '<button type="button" class="mw-mention-item" data-insert-mention="《' + esc(a.name) + '》 ">' +
            fileSvgIcon(a.type) + '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(a.name) + '</span>' +
          '</button>';
        }).join('') +
      '</div>';
    }

    // 输入框胶囊下拉浮层（技能/工具当前会话快速查看与切换）
    var compPopHtml = '';
    if (chatCompMenu === 'skills') {
      var pSkills = (proj.skillIds || []).map(getSkill).filter(Boolean);
      compPopHtml = '<div class="mw-comp-popover">' +
        '<div class="mw-mention-group">当前会话可用技能（' + pSkills.length + '）</div>' +
        (pSkills.length ? pSkills.map(function (sk) {
          return '<div class="mw-mention-item" style="cursor:default"><img src="' + esc(sk.icon) + '" style="width:16px;height:16px" alt="" /><span>' + esc(sk.name) + '</span><span class="mw-tag mw-tag-green" style="margin-left:auto">已挂载</span></div>';
        }).join('') : '<div style="padding:8px;font-size:12px;color:#aaaeb2">本项目暂未配置技能</div>') +
      '</div>';
    } else if (chatCompMenu === 'tools') {
      var pTools = (proj.toolIds || []).map(getTool).filter(Boolean);
      compPopHtml = '<div class="mw-comp-popover">' +
        '<div class="mw-mention-group">当前会话可用工具（使用本人授权）</div>' +
        (pTools.length ? pTools.map(function (tl) {
          var ok = !!tl.authByUser[uid];
          return '<button type="button" class="mw-mention-item" ' + (ok ? '' : 'data-open-tool-auth="' + esc(tl.id) + '"') + '>' +
            '<img src="' + esc(tl.icon) + '" style="width:16px;height:16px" alt="" /><span>' + esc(tl.name) + '</span>' +
            '<span class="mw-tag ' + (ok ? 'mw-tag-green' : '') + '" style="margin-left:auto">' + (ok ? '已连接' : '去连接') + '</span>' +
          '</button>';
        }).join('') : '<div style="padding:8px;font-size:12px;color:#aaaeb2">本项目暂未配置工具</div>') +
      '</div>';
    }

    var pSkillCnt = (proj.skillIds || []).length;
    var pToolCnt = (proj.toolIds || []).length;
    var savedDraft = (state.draftByThread && state.draftByThread[active.id]) || '';

    return '<div class="mw-chat-layout">' +
      '<div class="mw-thread-list">' + threadListHtml + '</div>' +
      '<div class="mw-chat-main">' +
        '<div class="mw-chat-head">' +
          '<span class="mw-chat-head-title">' + esc(active.name) + '</span>' +
          headRight +
        '</div>' +
        '<div class="mw-chat-messages-wrap">' +
          '<div class="mw-chat-messages" id="chatMessages">' + msgsHtml + '</div>' +
          belowPillHtml +
        '</div>' +
        '<div class="mw-composer-wrap">' +
          mentionPopHtml +
          compPopHtml +
          '<div class="mw-quick-row">' +
            quickChips.map(function (c) {
              return '<button type="button" class="mw-quick-chip" data-chat-quick="' + esc(c.key) + '">' + esc(c.label) + '</button>';
            }).join('') +
          '</div>' +
          '<div class="mw-composer-box">' +
            '<textarea id="chatInput" class="mw-composer-input" rows="2" placeholder="输入消息，键入 @ 选择同事、所有人、我的专家或引用项目文件...">' + esc(savedDraft) + '</textarea>' +
            '<div class="mw-composer-bar">' +
              '<div class="mw-composer-pills">' +
                '<button type="button" class="mw-comp-pill" id="chatMentionTriggerBtn" title="引用成员、专家或项目文件">' +
                  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" style="width:13px;height:13px"><circle cx="8" cy="8" r="2.6"/><path d="M10.6 8v.8a1.8 1.8 0 0 0 3.6 0V8a6.2 6.2 0 1 0-2.5 5"/></svg>' +
                  '<span>引用</span>' +
                '</button>' +
                '<button type="button" class="mw-comp-pill" data-comp-menu="skills">' +
                  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" style="width:13px;height:13px"><path d="M8 2l1.6 3.8L13.5 7.4l-3.9 1.6L8 13l-1.6-4L2.5 7.4l3.9-1.6z"/></svg>' +
                  '<span>技能 ' + pSkillCnt + ' ▾</span>' +
                '</button>' +
                '<button type="button" class="mw-comp-pill" data-comp-menu="tools">' +
                  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" style="width:13px;height:13px"><path d="M10.4 3.4a3 3 0 0 0-3.8 3.8L2.8 11a1.1 1.1 0 0 0 1.6 1.6l3.8-3.8a3 3 0 0 0 3.8-3.8l-1.7 1.7-1.6-1.6 1.7-1.7z"/></svg>' +
                  '<span>工具 ' + pToolCnt + ' ▾</span>' +
                '</button>' +
              '</div>' +
              '<div class="mw-composer-right">' +
                '<button type="button" class="mw-icon-btn" id="chatAttachBtn" title="引用项目资产">' +
                  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M11.6 6.8L6.8 11.6a2.3 2.3 0 0 1-3.2-3.2l5.3-5.3a1.5 1.5 0 0 1 2.1 2.1L5.8 10.4a.7.7 0 0 1-1-1l4.4-4.4"/></svg>' +
                '</button>' +
                '<button type="button" class="mw-send-btn" id="chatSendBtn" title="发送" aria-label="发送">' +
                  '<svg viewBox="0 0 16 16" fill="currentColor" style="width:14px;height:14px"><path d="M14.6 1.4a.7.7 0 0 0-.74-.16L1.7 5.8a.7.7 0 0 0-.04 1.3l4.66 2 2 4.66a.7.7 0 0 0 1.3-.04l4.56-12.16a.7.7 0 0 0-.16-.74z"/></svg>' +
                '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ---------- 项目子视图 B：统一任务（原版 4 列看板 + 自动布局任务流程） ---------- */
  function taskMatchesFilter(t, uid, kw) {
    if (kw && t.title.toLowerCase().indexOf(kw) === -1 && t.id.toLowerCase().indexOf(kw) === -1) return false;
    if (state.taskOnlyBlocked && !t.isBlocked) return false;
    if (state.taskFilter === 'owner') return t.ownerId === uid;
    if (state.taskFilter === 'executor') {
      if (t.executorType === 'human') return t.executorId === uid;
      if (t.executorType === 'expert') {
        var ex = getExpert(t.executorId);
        return !!(ex && ex.ownerId === uid);
      }
      return false;
    }
    if (state.taskFilter === 'review') return t.status === 'review' && t.ownerId === uid;
    return true;
  }

  function renderProjectTasksHtml(proj) {
    var uid = state.currentUserId;
    var kw = (state.taskSearch || '').trim().toLowerCase();
    var allProjTasks = state.tasks.filter(function (t) { return t.projectId === proj.id; });
    var blockedCount = allProjTasks.filter(function (t) { return t.isBlocked && t.status !== 'done' && t.status !== 'canceled'; }).length;
    var tasks = allProjTasks.filter(function (t) { return taskMatchesFilter(t, uid, kw); });

    var toolbar =
      '<div class="mw-toolbar">' +
        '<div class="mw-toolbar-left">' +
          '<button type="button" class="mw-btn mw-btn-primary" data-open-modal="create-task">+ 新建任务</button>' +
          '<div class="mw-seg">' +
            '<button type="button" class="mw-seg-btn' + (state.taskViewMode === 'kanban' ? ' is-active' : '') + '" data-task-mode="kanban">看板</button>' +
            '<button type="button" class="mw-seg-btn' + (state.taskViewMode === 'blueprint' ? ' is-active' : '') + '" data-task-mode="blueprint">任务流程</button>' +
          '</div>' +
        '</div>' +
        '<div class="mw-toolbar-right">' +
          '<button type="button" class="mw-filter-toggle' + (state.taskOnlyBlocked ? ' is-active' : '') + '" id="toggleOnlyBlockedBtn">' +
            '<span>仅看阻塞</span>' + (blockedCount ? '<span class="mw-tag mw-tag-red" style="height:17px;padding:0 5px">' + blockedCount + '</span>' : '') +
          '</button>' +
          '<select class="mw-select" id="taskFilterSelect" aria-label="任务归属筛选">' +
            '<option value="all"' + (state.taskFilter === 'all' ? ' selected' : '') + '>全部归属</option>' +
            '<option value="owner"' + (state.taskFilter === 'owner' ? ' selected' : '') + '>我负责的</option>' +
            '<option value="executor"' + (state.taskFilter === 'executor' ? ' selected' : '') + '>我执行的</option>' +
            '<option value="review"' + (state.taskFilter === 'review' ? ' selected' : '') + '>待我验收</option>' +
          '</select>' +
          '<div class="mw-search-box" style="width:184px">' +
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7.2" cy="7.2" r="4.8"/><path d="M10.9 10.9L14 14" stroke-linecap="round"/></svg>' +
            '<input type="text" id="taskSearchInput" placeholder="搜索任务名称" value="' + esc(state.taskSearch) + '" />' +
          '</div>' +
        '</div>' +
      '</div>';

    if (state.taskViewMode === 'blueprint') {
      return toolbar + renderBlueprintHtml(proj);
    }

    // 4 列原版语义看板（待开始 / 进行中 / 待验收 / 已完成）
    var cols = [
      { id: 'todo', label: '待开始', cls: 'col-todo', dot: 'dot-todo' },
      { id: 'doing', label: '进行中', cls: 'col-doing', dot: 'dot-doing' },
      { id: 'review', label: '待验收', cls: 'col-review', dot: 'dot-review' },
      { id: 'done', label: '已完成', cls: 'col-done', dot: 'dot-done', isCheck: true },
    ];

    var boardHtml = '<div class="mw-kanban-board">' + cols.map(function (col) {
      var list = tasks.filter(function (t) {
        if (col.id === 'done') return t.status === 'done' || t.status === 'canceled';
        return t.status === col.id;
      });
      var cards = list.length ? list.map(function (t) {
        var prioCls = t.priority === '紧急' ? 'p-urgent' : (t.priority === '高' ? 'p-high' : 'p-mid');
        var kindHtml = t.nodeKind === 'main'
          ? '<span class="mw-node-kind is-main">主</span>'
          : (t.nodeKind === 'sub' ? '<span class="mw-node-kind is-sub">子</span>' : '');
        var parentHtml = t.nodeKind === 'sub' && t.parentTitle
          ? '<div class="mw-task-parent">上级：' + esc(t.parentTitle) + '</div>'
          : '';
        var blockStrip = t.isBlocked && t.status !== 'done' && t.status !== 'canceled'
          ? '<div class="mw-task-block-strip"><span>⚠</span><span>' + esc(t.blockReason || '任务已阻塞') + '</span></div>'
          : '';

        var owner = getUser(t.ownerId);
        var execHtml = '';
        if (t.executorType === 'unassigned') {
          execHtml = '<span class="mw-tag">待认领</span><span style="color:#aaaeb2;font-size:11px">负责人：' + esc(owner.name) + '</span>';
        } else if (t.executorType === 'expert') {
          var ex = getExpert(t.executorId);
          execHtml =
            '<span class="mw-avatar-20 is-ai"><img src="' + esc(ex ? ex.avatar : './assets/experts/expert-1.png') + '" alt="" /></span>' +
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(expertDisplayName(ex)) + '</span>';
        } else {
          var hu = getUser(t.executorId);
          execHtml =
            '<span class="mw-avatar-20 ' + esc(hu.color || 'is-blue') + '">' + esc(hu.name.slice(0, 1)) + '</span>' +
            '<span>' + esc(hu.name) + (hu.id !== owner.id ? ' <span style="color:#aaaeb2">· 负责 ' + esc(owner.name) + '</span>' : '') + '</span>';
        }

        // 严格权限校验：仅执行人本人可启动/提交，仅负责人可验收
        var actBtn = '';
        var canExec = canOperateTaskExecution(t, uid);
        if (t.status === 'todo' && t.executorType === 'unassigned') {
          actBtn = '<button type="button" class="mw-card-act-btn is-primary" data-quick-claim="' + esc(t.id) + '">认领</button>';
        } else if (t.status === 'todo' && t.gateState !== 'waiting' && canExec) {
          actBtn = '<button type="button" class="mw-card-act-btn" data-quick-start="' + esc(t.id) + '">启动</button>';
        } else if (t.status === 'doing' && !t.isBlocked && canExec) {
          actBtn = '<button type="button" class="mw-card-act-btn is-primary" data-quick-submit="' + esc(t.id) + '">提交</button>';
        } else if (t.status === 'review' && t.ownerId === uid) {
          actBtn = '<button type="button" class="mw-card-act-btn is-primary" data-open-task="' + esc(t.id) + '">验收</button>';
        }

        var extraTags = '';
        if (t.gateState === 'waiting') extraTags += '<span class="mw-tag">等前置完成</span>';
        if (t.gateState === 'stale') extraTags += '<span class="mw-tag mw-tag-red">上游已更新</span>';
        if (t.status === 'canceled') extraTags += '<span class="mw-tag">已取消</span>';

        return '<div class="mw-task-card' + (t.status === 'canceled' ? ' is-canceled' : '') + (t.isBlocked && t.status !== 'done' ? ' is-blocked' : '') + '" data-open-task="' + esc(t.id) + '">' +
          '<div class="mw-task-top">' + kindHtml + '<div class="mw-task-title">' + esc(t.title) + '</div></div>' +
          parentHtml +
          blockStrip +
          '<div class="mw-task-badges">' +
            '<span class="mw-prio-pill ' + prioCls + '">' + esc(t.priority) + '</span>' +
            '<span style="font-size:11px;color:#aaaeb2">#' + esc(t.id) + '</span>' +
            extraTags +
          '</div>' +
          '<div class="mw-task-roles">' + execHtml + '</div>' +
          '<div class="mw-task-foot">' +
            '<span class="mw-task-due">' + esc(t.dueDate || t.updatedAt || '') + '</span>' +
            actBtn +
          '</div>' +
        '</div>';
      }).join('') : '<div class="mw-kb-empty">暂无任务</div>';

      var dotInner = col.isCheck
        ? '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2L5 8.7l4.5-5"/></svg>'
        : '';

      return '<div class="mw-kb-col ' + col.cls + '">' +
        '<div class="mw-kb-col-head">' +
          '<span class="mw-kb-col-title"><span class="mw-kb-dot ' + col.dot + '">' + dotInner + '</span>' + esc(col.label) + ' <span class="mw-kb-count">' + list.length + '</span></span>' +
          (col.id === 'todo' ? '<button type="button" class="mw-kb-add-btn" data-open-modal="create-task" title="新建任务">+</button>' : '') +
        '</div>' +
        cards +
      '</div>';
    }).join('') + '</div>';

    return toolbar + boardHtml;
  }

  /* ---------- 任务流程视图（按 upstreamId 自动分层布局 + 独立任务收纳 + 筛选联动 + 按项目隔离 AI 建议） ---------- */
  function getProjectAiBlueprintSuggestion(proj) {
    if (proj.id === 'p-launch') {
      return {
        newId: 'T-109',
        title: '官网与公众号发布前法务终审',
        upstreamId: 'T-103',
        executorId: 'u-lin',
        btnText: '在主文案完成后增加「法务终审」',
        desc: '在全渠道营销主文案定稿后、正式上线前复核对外卖点口径与合规声明。',
      };
    }
    return {
      newId: 'T-202',
      title: '灰度发布包冒烟签收',
      upstreamId: 'T-201',
      executorId: 'u-lin',
      btnText: '在弱网回归后增加「灰度包冒烟签收」',
      desc: '弱网回归通过后，由测试管理员完成灰度发布包最终签收放行。',
    };
  }

  function renderBlueprintHtml(proj) {
    var uid = state.currentUserId;
    var kw = (state.taskSearch || '').trim().toLowerCase();
    var hasActiveFilter = !!(kw || state.taskFilter !== 'all' || state.taskOnlyBlocked);
    var activeTasks = state.tasks.filter(function (t) { return t.projectId === proj.id && t.status !== 'canceled'; });

    // 判断哪些任务在依赖链中（自己有上游，或被其他任务依赖），其余归入下方「独立任务」区
    var hasDownstream = {};
    activeTasks.forEach(function (t) { if (t.upstreamId) hasDownstream[t.upstreamId] = true; });
    var linkedTasks = activeTasks.filter(function (t) { return t.upstreamId || hasDownstream[t.id]; });
    var standaloneTasks = activeTasks.filter(function (t) { return !t.upstreamId && !hasDownstream[t.id]; });

    // 若整个项目都无依赖关系（如 p-qa 初始只有 T-201），把第一个主任务放入主流程画布方便展示流转
    if (!linkedTasks.length && standaloneTasks.length) {
      linkedTasks = [standaloneTasks.shift()];
    }

    var sugg = getProjectAiBlueprintSuggestion(proj);
    var draftActive = !!state.blueprintDraftByProj[proj.id] && !state.blueprintPublishedByProj[proj.id];
    var published = !!state.blueprintPublishedByProj[proj.id];
    var draftNode = null;
    if (draftActive) {
      draftNode = {
        id: sugg.newId,
        title: sugg.title,
        status: 'draft',
        ownerId: state.currentUserId,
        executorLabel: getUser(sugg.executorId).name,
        upstreamId: sugg.upstreamId,
        gateType: 'done',
      };
    }

    var allCanvasNodes = linkedTasks.slice();
    if (draftNode) allCanvasNodes.push(draftNode);

    // 按拓扑层级自动计算列（depth）与行（lane），彻底消除手写坐标与新建任务消失问题
    var depthMap = {};
    function getDepth(id, guard) {
      if (depthMap[id] != null) return depthMap[id];
      if ((guard || 0) > 8) return 0;
      var node = allCanvasNodes.find(function (x) { return x.id === id; });
      if (!node || !node.upstreamId) { depthMap[id] = 0; return 0; }
      var up = allCanvasNodes.find(function (x) { return x.id === node.upstreamId; });
      if (!up) { depthMap[id] = 0; return 0; }
      depthMap[id] = getDepth(up.id, (guard || 0) + 1) + 1;
      return depthMap[id];
    }
    allCanvasNodes.forEach(function (n) { getDepth(n.id, 0); });

    var colsMap = {};
    var maxCol = 0;
    allCanvasNodes.forEach(function (n) {
      var c = depthMap[n.id] || 0;
      if (!colsMap[c]) colsMap[c] = [];
      colsMap[c].push(n);
      if (c > maxCol) maxCol = c;
    });

    var NODE_W = 160;
    var NODE_H = 112;
    var COL_GAP = 38;
    var ROW_GAP = 22;
    var maxRows = 1;
    Object.keys(colsMap).forEach(function (c) { maxRows = Math.max(maxRows, colsMap[c].length); });
    var canvasW = Math.max(720, (maxCol + 1) * NODE_W + maxCol * COL_GAP + 20);
    var canvasH = Math.max(284, maxRows * NODE_H + (maxRows - 1) * ROW_GAP + 32);

    var posMap = {};
    Object.keys(colsMap).forEach(function (cKey) {
      var c = Number(cKey);
      var colNodes = colsMap[c];
      var colTotalH = colNodes.length * NODE_H + (colNodes.length - 1) * ROW_GAP;
      var startY = Math.round((canvasH - colTotalH) / 2);
      colNodes.forEach(function (n, rIdx) {
        posMap[n.id] = {
          x: 10 + c * (NODE_W + COL_GAP),
          y: startY + rIdx * (NODE_H + ROW_GAP),
        };
      });
    });

    var edges = [];
    allCanvasNodes.forEach(function (n) {
      if (!n.upstreamId || !posMap[n.upstreamId] || !posMap[n.id]) return;
      var up = allCanvasNodes.find(function (x) { return x.id === n.upstreamId; });
      var isDraftEdge = n.status === 'draft';
      var unlocked = up && up.status === 'done';
      edges.push({
        from: posMap[n.upstreamId],
        to: posMap[n.id],
        unlocked: unlocked,
        dashed: isDraftEdge || !unlocked,
        isDraft: isDraftEdge,
        label: isDraftEdge ? '新增' : (n.gateType === 'file' ? '需交稿' : '完成后'),
      });
    });

    var svgPaths = edges.map(function (e) {
      var stroke = e.isDraft ? '#1890ff' : (e.unlocked ? '#00a870' : '#9aa5b1');
      var dash = e.dashed ? '5,4' : '';
      var x1 = e.from.x + NODE_W;
      var y1 = e.from.y + NODE_H / 2;
      var x2 = e.to.x;
      var y2 = e.to.y + NODE_H / 2;
      var cx = (x1 + x2) / 2;
      var d = 'M ' + x1 + ' ' + y1 + ' C ' + cx + ' ' + y1 + ', ' + cx + ' ' + y2 + ', ' + x2 + ' ' + y2;
      var lx = cx;
      var ly = (y1 + y2) / 2;
      var pillW = e.label.length * 11 + 14;
      var pillH = 18;
      return '<path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="2" ' +
        (dash ? 'stroke-dasharray="' + dash + '" ' : '') + 'marker-end="url(#arr-' + (e.isDraft ? 'b' : (e.unlocked ? 'g' : 'gr')) + ')" />' +
        '<rect x="' + (lx - pillW / 2) + '" y="' + (ly - pillH / 2) + '" width="' + pillW + '" height="' + pillH + '" rx="9" fill="#ffffff" stroke="' + stroke + '" stroke-opacity="0.35" stroke-width="1" />' +
        '<text x="' + lx + '" y="' + (ly + 3.5) + '" text-anchor="middle" font-size="10.5" fill="' + stroke + '" font-weight="500">' + esc(e.label) + '</text>';
    }).join('');

    var statusMap = { todo: '待开始', doing: '进行中', review: '待验收', done: '已完成' };
    var tagClsMap = { todo: '', doing: 'mw-tag-blue', review: 'mw-tag-amber', done: 'mw-tag-green' };

    function renderNodeCard(n, isAbsolute) {
      var isDraft = n.status === 'draft';
      var matched = isDraft || !hasActiveFilter || taskMatchesFilter(n, uid, kw);
      var filterCls = hasActiveFilter ? (matched ? ' is-hit' : ' is-dim') : '';
      var exec = isDraft
        ? '执行者：' + n.executorLabel
        : (n.executorType === 'unassigned' ? '待认领' : (n.executorType === 'expert' ? expertDisplayName(getExpert(n.executorId)) : getUser(n.executorId).name));
      var stLabel = isDraft ? '待生效' : (n.isBlocked && n.status !== 'done' ? '已阻塞' : (statusMap[n.status] || n.status));
      var stCls = isDraft ? 'mw-tag-blue' : (n.isBlocked && n.status !== 'done' ? 'mw-tag-red' : (tagClsMap[n.status] || ''));
      var posStyle = isAbsolute && posMap[n.id] ? ' style="left:' + posMap[n.id].x + 'px;top:' + posMap[n.id].y + 'px;width:' + NODE_W + 'px;min-height:' + NODE_H + 'px"' : '';

      return '<div class="mw-bp-node is-' + esc(n.isBlocked && n.status !== 'done' ? 'blocked' : n.status) + filterCls + '"' + posStyle + (isDraft ? '' : ' data-open-task="' + esc(n.id) + '"') + '>' +
        '<div class="mw-bp-node-head">' +
          '<span class="mw-bp-id">#' + esc(n.id) + '</span>' +
          '<span class="mw-tag ' + stCls + '" style="height:18px;font-size:10.5px">' + esc(stLabel) + '</span>' +
        '</div>' +
        '<div class="mw-bp-title">' + esc(n.title) + '</div>' +
        '<div class="mw-bp-meta">' + esc(exec) + '</div>' +
        (n.gateState === 'stale' ? '<span class="mw-bp-pill is-stale">上游已更新，请复核</span>' : '') +
      '</div>';
    }

    var nodeCards = allCanvasNodes.map(function (n) { return renderNodeCard(n, true); }).join('');
    var standaloneHtml = standaloneTasks.length
      ? '<div class="mw-bp-standalone">' +
          '<div class="mw-bp-standalone-head">独立任务（暂未设置前置依赖 · ' + standaloneTasks.length + ' 项）</div>' +
          '<div class="mw-bp-standalone-grid">' + standaloneTasks.map(function (n) { return renderNodeCard(n, false); }).join('') + '</div>' +
        '</div>'
      : '';

    var sidecarBody = '';
    if (draftActive) {
      sidecarBody =
        '<div class="mw-sidecar-box">' +
          '<div style="font-weight:600;margin-bottom:4px">调整预览</div>' +
          '<div class="mw-diff-item mw-diff-add">+ 新增：<span style="white-space:nowrap">#' + esc(sugg.newId) + '</span> ' + esc(sugg.title) + '</div>' +
          '<div class="mw-diff-item mw-diff-mod">~ 串联：<span style="white-space:nowrap">#' + esc(sugg.upstreamId) + '</span> → <span style="white-space:nowrap">#' + esc(sugg.newId) + '</span></div>' +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
          '<button type="button" class="mw-btn mw-btn-primary" id="bpPublishBtn" style="flex:1">发布生效</button>' +
          '<button type="button" class="mw-btn" id="bpUndoBtn" style="flex:1">撤销调整</button>' +
        '</div>';
    } else if (published) {
      sidecarBody = '<div class="mw-sidecar-box">已将「#' + esc(sugg.newId) + ' ' + esc(sugg.title) + '」加入本项目的任务流程并同步看板。</div>';
    } else {
      sidecarBody =
        '<div class="mw-sidecar-box">可在新建任务时设置「前置任务」，或直接让我帮你在关键节点后补充审批与复核步骤，先预览再发布。</div>' +
        '<button type="button" class="mw-btn mw-btn-soft" id="bpSuggestBtn" style="width:100%">' + esc(sugg.btnText) + '</button>';
    }

    return '<div class="mw-bp-shell">' +
      '<div class="mw-bp-stage">' +
        '<div class="mw-bp-legend">' +
          '<div class="mw-bp-legend-items">' +
            '<span><i class="mw-leg-dot" style="background:#00a870"></i>已放行</span>' +
            '<span><i class="mw-leg-dot" style="border-top:2px dashed #9aa5b1"></i>待前置完成</span>' +
            '<span><i class="mw-leg-dot" style="border-top:2px dashed #1890ff"></i>调整预览</span>' +
          '</div>' +
          '<span>点击任意节点查看详情或修改前置依赖</span>' +
        '</div>' +
        '<div class="mw-bp-canvas" style="width:' + canvasW + 'px;height:' + canvasH + 'px">' +
          '<svg class="mw-bp-svg" viewBox="0 0 ' + canvasW + ' ' + canvasH + '" style="width:' + canvasW + 'px;height:' + canvasH + 'px">' +
            '<defs>' +
              '<marker id="arr-g" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><polygon points="0 0, 7 3.5, 0 7" fill="#00a870"/></marker>' +
              '<marker id="arr-gr" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><polygon points="0 0, 7 3.5, 0 7" fill="#9aa5b1"/></marker>' +
              '<marker id="arr-b" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><polygon points="0 0, 7 3.5, 0 7" fill="#1890ff"/></marker>' +
            '</defs>' +
            svgPaths +
          '</svg>' +
          nodeCards +
        '</div>' +
        standaloneHtml +
      '</div>' +
      '<aside class="mw-sidecar">' +
        '<div class="mw-sidecar-head">' +
          '<div class="mw-sidecar-title"><img src="./assets/brand/ai-message-avatar.png" alt="" /><span>流程助手</span></div>' +
        '</div>' +
        sidecarBody +
        '<div class="mw-sidecar-input-row">' +
          '<input type="text" class="mw-input" id="bpAiInput" style="flex:1;height:30px;font-size:12px" placeholder="输入想补充的审批或复核环节..." />' +
          '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" id="bpAiSendBtn" style="height:30px">预览</button>' +
        '</div>' +
      '</aside>' +
    '</div>';
  }

  /* ---------- 项目子视图 C：资产（复选框 + SVG 图标 + 真实新建文件夹 + 隐私路径隔离） ---------- */
  function renderProjectAssetsHtml(proj) {
    var uid = state.currentUserId;
    var kw = (state.assetSearch || '').trim().toLowerCase();
    var folders = ['all', '任务交付', '共享资料'].concat((state.customFolders && state.customFolders[proj.id]) || []);
    var list = state.assets.filter(function (a) {
      if (a.projectId !== proj.id) return false;
      if (state.activeAssetFolder !== 'all' && a.folder !== state.activeAssetFolder) return false;
      if (state.assetTypeFilter !== 'all' && a.type !== state.assetTypeFilter) return false;
      if (kw && a.name.toLowerCase().indexOf(kw) === -1) return false;
      return true;
    });

    var pct = Math.min(100, Math.round((proj.cloudQuotaUsedGb / proj.cloudQuotaTotalGb) * 100));
    var typeLabelMap = { word: 'Word', excel: 'Excel', pdf: 'PDF', md: 'Markdown' };
    var canDelete = isProjectAdmin(proj);

    var selectedInView = (state.selectedAssetIds || []).filter(function (id) {
      return list.some(function (a) { return a.id === id; });
    });
    var allChecked = list.length > 0 && selectedInView.length === list.length;

    var batchBar = selectedInView.length
      ? '<div class="mw-batch-bar">' +
          '<span>已选择 ' + selectedInView.length + ' 份文件</span>' +
          '<div style="display:flex;gap:8px">' +
            '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" id="batchQuoteChatBtn">引用到项目会话</button>' +
            '<button type="button" class="mw-btn mw-btn-sm" id="batchDownloadBtn">批量下载</button>' +
            '<button type="button" class="mw-btn mw-btn-sm" id="batchClearBtn">取消选择</button>' +
          '</div>' +
        '</div>'
      : '';

    var rows = list.length ? list.map(function (a) {
      var checked = (state.selectedAssetIds || []).indexOf(a.id) !== -1;
      return '<tr>' +
        '<td style="width:34px"><input type="checkbox" data-select-asset="' + esc(a.id) + '"' + (checked ? ' checked' : '') + ' aria-label="选择文件" /></td>' +
        '<td>' +
          '<div class="mw-file-cell" data-preview-asset="' + esc(a.id) + '">' +
            fileSvgIcon(a.type) +
            '<span class="mw-file-name">' + esc(a.name) + '</span>' +
            (a.sourceTaskId ? '<button type="button" class="mw-tag mw-tag-blue" style="border:none" data-open-task="' + esc(a.sourceTaskId) + '">来自 #' + esc(a.sourceTaskId) + '</button>' : '') +
          '</div>' +
        '</td>' +
        '<td class="is-nowrap">' + esc(typeLabelMap[a.type] || '文件') + '</td>' +
        '<td class="is-nowrap">' + esc(a.folder) + '</td>' +
        '<td class="is-nowrap">' + esc(a.updater) + '</td>' +
        '<td class="is-nowrap">' + esc(a.updatedAt) + '</td>' +
        '<td class="is-nowrap">' + esc(a.size) + '</td>' +
        '<td class="is-nowrap">' +
          '<div style="display:flex;align-items:center;gap:6px">' +
            '<button type="button" class="mw-btn mw-btn-sm" data-preview-asset="' + esc(a.id) + '">预览</button>' +
            '<button type="button" class="mw-btn mw-btn-sm" data-download-asset="' + esc(a.id) + '">下载</button>' +
            (canDelete ? '<button type="button" class="mw-icon-btn" data-delete-asset="' + esc(a.id) + '" title="删除文件">×</button>' : '') +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('') : '<tr><td colspan="8"><div class="mw-empty-state"><img src="./assets/project/noData.png" alt="" /><span>当前目录下暂无文件</span></div></td></tr>';

    // 仅展示当前项目成员的授权本机目录，且非本人隐藏绝对路径前缀
    var memberIds = proj.members.map(function (m) { return m.userId; });
    var localHosts = state.hosts.filter(function (h) {
      return h.kind === 'local' && h.projectBound !== false && memberIds.indexOf(h.ownerId) !== -1;
    });
    var sandboxHtml = localHosts.length ? localHosts.map(function (h) {
      var on = h.status === 'online';
      var isMine = h.ownerId === uid;
      var ownerName = getUser(h.ownerId).name;
      var pathLabel = isMine ? h.mountDir : (h.folderName + '（' + ownerName + '本机授权目录）');
      return '<div class="mw-sandbox-strip">' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<span class="mw-tag ' + (on ? 'mw-tag-green' : 'mw-tag-red') + '">' + (on ? '本机已连' : '已离线') + '</span>' +
          '<strong>' + esc(h.name) + '</strong>' +
          '<span class="mw-sandbox-path">' + esc(pathLabel) + '</span>' +
        '</div>' +
        '<span style="font-size:12px;color:#7c8085">' + (isMine ? '仅限本人专家读写此目录' : '仅该成员本人专家可访问，他人不可浏览原路径') + '</span>' +
      '</div>';
    }).join('') : '';

    return '<div class="mw-toolbar">' +
      '<div class="mw-toolbar-left">' +
        '<button type="button" class="mw-btn" id="newFolderBtn">新建文件夹</button>' +
        '<button type="button" class="mw-btn mw-btn-primary" id="uploadAssetBtn">上传文件</button>' +
        '<span class="mw-storage-info" title="每个项目默认提供 20 GB 共享云空间，任务交付文件自动归档">' +
          '<span>存储空间已用 ' + proj.cloudQuotaUsedGb + ' GB / ' + proj.cloudQuotaTotalGb + ' GB ⓘ</span>' +
          '<span class="mw-storage-track"><span class="mw-storage-fill" style="width:' + pct + '%"></span></span>' +
        '</span>' +
      '</div>' +
      '<div class="mw-toolbar-right">' +
        '<select class="mw-select" id="assetTypeSelect">' +
          '<option value="all"' + (state.assetTypeFilter === 'all' ? ' selected' : '') + '>全部类型</option>' +
          '<option value="word"' + (state.assetTypeFilter === 'word' ? ' selected' : '') + '>Word 文档</option>' +
          '<option value="excel"' + (state.assetTypeFilter === 'excel' ? ' selected' : '') + '>Excel 表格</option>' +
          '<option value="pdf"' + (state.assetTypeFilter === 'pdf' ? ' selected' : '') + '>PDF</option>' +
          '<option value="md"' + (state.assetTypeFilter === 'md' ? ' selected' : '') + '>Markdown</option>' +
        '</select>' +
        '<div class="mw-search-box" style="width:176px">' +
          '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7.2" cy="7.2" r="4.8"/><path d="M10.9 10.9L14 14" stroke-linecap="round"/></svg>' +
          '<input type="text" id="assetSearchInput" placeholder="搜索文件名" value="' + esc(state.assetSearch) + '" />' +
        '</div>' +
      '</div>' +
    '</div>' +

    '<div class="mw-folder-tabs">' +
      folders.map(function (f) {
        var lbl = f === 'all' ? '全部文件' : f;
        return '<button type="button" class="mw-pill-tab' + (state.activeAssetFolder === f ? ' is-active' : '') + '" data-asset-folder="' + esc(f) + '">' + esc(lbl) + '</button>';
      }).join('') +
    '</div>' +

    batchBar +
    '<table class="mw-table">' +
      '<thead><tr><th style="width:34px"><input type="checkbox" id="selectAllAssetsCb"' + (allChecked ? ' checked' : '') + ' aria-label="全选" /></th><th>名称</th><th>类型</th><th>目录</th><th>更新人</th><th>更新时间</th><th>大小</th><th>操作</th></tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
    '</table>' +
    sandboxHtml;
  }

  /* ---------- 项目子视图 D：动态（动态计算「与我相关」+ 可点击直达 + 统一头像色） ---------- */
  function renderProjectActivityHtml(proj) {
    var uid = state.currentUserId;
    var meName = currentUser().name;
    var list = state.activities.filter(function (a) {
      if (a.projectId !== proj.id) return false;
      if (state.activitySubTab === 'mine') {
        var rel = a.relatedUserIds || [];
        return rel.indexOf(uid) !== -1 || a.actorId === uid || a.actor === meName;
      }
      return true;
    });

    return '<div class="mw-folder-tabs">' +
      '<button type="button" class="mw-pill-tab' + (state.activitySubTab === 'mine' ? ' is-active' : '') + '" data-act-tab="mine">与我相关</button>' +
      '<button type="button" class="mw-pill-tab' + (state.activitySubTab === 'member' ? ' is-active' : '') + '" data-act-tab="member">成员动态</button>' +
    '</div>' +
    '<div class="mw-feed-list">' +
      (list.length ? list.map(function (a) {
        var actorUser = a.actorId ? getUser(a.actorId) : null;
        var avCls = actorUser ? (actorUser.color || 'is-blue') : 'is-slate';
        var chipHtml = '';
        if (a.chip) {
          if (a.targetTaskId) {
            chipHtml = '<button type="button" class="mw-feed-chip" data-open-task="' + esc(a.targetTaskId) + '">' + esc(a.chip) + '</button>';
          } else if (a.targetAssetId) {
            chipHtml = '<button type="button" class="mw-feed-chip" data-preview-asset="' + esc(a.targetAssetId) + '">' + esc(a.chip) + '</button>';
          } else {
            chipHtml = '<span class="mw-feed-chip is-static">' + esc(a.chip) + '</span>';
          }
        }
        return '<div class="mw-feed-row">' +
          '<div class="mw-feed-left">' +
            '<span class="mw-avatar-20 ' + esc(avCls) + '">' + esc(a.actor.slice(0, 1)) + '</span>' +
            '<div class="mw-feed-text"><strong>' + esc(a.actor) + '</strong> ' + esc(a.text) + chipHtml + '</div>' +
          '</div>' +
          '<span class="mw-feed-time">' + esc(a.time) + '</span>' +
        '</div>';
      }).join('') : '<div class="mw-empty-state"><img src="./assets/project/noData.png" alt="" /><span>暂无相关操作记录</span></div>') +
    '</div>';
  }

  /* ==========================================================================
     外围个人办公页面
     ========================================================================== */
  function renderPersonalChatHtml() {
    return '<div class="mw-personal-welcome">' +
      '<img src="./assets/brand/welcome-brand-mark.svg" alt="MobileWork" class="mw-personal-mark" />' +
      '<h2 class="mw-personal-h1">Mobile熠动，Work智简</h2>' +
      '<div class="mw-composer-box" style="text-align:left">' +
        '<textarea class="mw-composer-input" rows="3" placeholder="输入你想处理的个人任务，或前往左侧「项目」开展团队协作..."></textarea>' +
        '<div class="mw-composer-bar">' +
          '<div class="mw-composer-pills">' +
            '<span class="mw-comp-pill">日常办公</span>' +
            '<button type="button" class="mw-comp-pill" data-nav-view="projects">前往项目协作</button>' +
          '</div>' +
          '<button type="button" class="mw-send-btn" data-nav-view="projects" title="前往项目">→</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function renderPersonalSpaceHtml() {
    var visProjs = visibleProjects();
    var rows = visProjs.length ? visProjs.map(function (p) {
      return '<div class="mw-cfg-row">' +
        '<div class="mw-cfg-row-left">' +
          '<img src="' + esc(p.icon) + '" class="mw-tool-logo" alt="" />' +
          '<div><div style="font-weight:600">' + esc(p.name) + '</div><div style="font-size:12px;color:#7c8085">与项目资产实时同步 · 已用 ' + p.cloudQuotaUsedGb + ' GB</div></div>' +
        '</div>' +
        '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-open-project-assets="' + esc(p.id) + '">打开项目资产</button>' +
      '</div>';
    }).join('') : '<div class="mw-empty-state"><img src="./assets/project/noData.png" alt="" /><span>暂无已同步的项目空间</span></div>';

    return '<div class="mw-page-wrap">' +
      '<div class="mw-home-card-panel" style="margin-bottom:14px">' +
        '<div class="mw-section-bar"><h3 class="mw-section-title">个人工作空间</h3></div>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
          '<div class="mw-cfg-row"><div><strong>默认工作空间</strong><div style="font-size:12px;color:#7c8085">~/Documents/MobileWork</div></div><span class="mw-tag mw-tag-green">本地</span></div>' +
          '<div class="mw-cfg-row"><div><strong>个人资料整理</strong><div style="font-size:12px;color:#7c8085">~/Documents/WorkNotes</div></div><span class="mw-tag">本地</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="mw-home-card-panel">' +
        '<div class="mw-section-bar"><h3 class="mw-section-title">同步的项目空间</h3></div>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' + rows + '</div>' +
      '</div>' +
    '</div>';
  }

  function renderSimplePersonalModuleHtml(title, desc, items) {
    return '<div class="mw-page-wrap">' +
      '<div class="mw-home-card-panel">' +
        '<div class="mw-section-bar"><h3 class="mw-section-title">' + esc(title) + '</h3><span style="font-size:12.5px;color:#7c8085">' + esc(desc) + '</span></div>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
          items.map(function (it) {
            return '<div class="mw-cfg-row"><strong>' + esc(it.name) + '</strong><span class="mw-tag">' + esc(it.meta) + '</span></div>';
          }).join('') +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ==========================================================================
     高保真居中模态弹窗体系
     ========================================================================== */
  function openModal(spec) {
    modalState = spec;
    memberPopoverOpen = false;
    accountPopoverOpen = false;
    projCardMenuId = null;
    chatMentionOpen = false;
    chatCompMenu = null;
    clearToast();
    renderPaneHeader();
    renderModalIfOpen();
  }

  function closeModal() {
    modalState = null;
    tdMentionOpen = false;
    var bd = document.getElementById('modalBackdrop');
    if (bd) { bd.classList.add('hidden'); bd.innerHTML = ''; }
  }

  function renderModalIfOpen() {
    var bd = document.getElementById('modalBackdrop');
    if (!bd) return;
    if (!modalState) {
      bd.classList.add('hidden');
      bd.innerHTML = '';
      return;
    }

    var html = '';
    if (modalState.kind === 'create-project') html = buildCreateProjectModal();
    else if (modalState.kind === 'rename-project') html = buildRenameProjectModal(modalState.projectId);
    else if (modalState.kind === 'confirm-project-act') html = buildConfirmProjectActModal(modalState.projectId, modalState.act);
    else if (modalState.kind === 'create-task') html = buildCreateTaskModal();
    else if (modalState.kind === 'task-detail') html = buildTaskDetailModal(modalState.taskId);
    else if (modalState.kind === 'preview-asset') html = buildAssetPreviewModal(modalState.assetId, modalState.outlineIdx || 0, modalState.sheetIdx || 0, !!modalState.outlineCollapsed);
    else if (modalState.kind === 'new-folder') html = buildNewFolderModal();
    else if (modalState.kind === 'invite-h5') html = buildInviteH5Modal(modalState.projectId, modalState.h5State || 'apply', modalState.reqRole || 'member');
    else if (modalState.kind === 'tool-auth') html = buildToolAuthModal(modalState.toolId);
    else if (modalState.kind === 'cfg-instruction') html = buildCfgInstructionModal();
    else if (modalState.kind === 'cfg-tools') html = buildCfgToolsModal();
    else if (modalState.kind === 'cfg-experts') html = buildCfgExpertsModal();
    else if (modalState.kind === 'cfg-skills') html = buildCfgSkillsModal();
    else if (modalState.kind === 'cfg-env') html = buildCfgEnvModal();
    else if (modalState.kind === 'create-expert') html = buildCreateExpertModal();
    else if (modalState.kind === 'add-custom-acp') html = buildAddCustomAcpModal();
    else if (modalState.kind === 'create-squad' || modalState.kind === 'edit-squad') html = buildSquadModal();
    else if (modalState.kind === 'create-thread') html = buildCreateThreadModal();
    else if (modalState.kind === 'confirm-delete-thread') html = buildConfirmDeleteThreadModal(modalState.threadId, modalState.act);

    bd.innerHTML = html;
    bd.classList.remove('hidden');
  }

  /* 弹窗 1：新建项目（完整复刻 PRD 008/019：工具 + 专家 + 技能 + 增删按钮） */
  function initCreateProjectDraft(templateId) {
    var tpl = templateId ? state.templates.find(function (t) { return t.id === templateId; }) : null;
    return {
      kind: 'create-project',
      templateId: tpl ? tpl.id : '',
      name: tpl ? tpl.name + '项目' : '',
      instruction: tpl ? tpl.instruction : '',
      toolIds: tpl ? tpl.defaultTools.slice() : [],
      expertTemplateIds: tpl ? tpl.defaultExperts.slice() : [],
      skillIds: tpl ? tpl.defaultSkills.slice() : [],
    };
  }

  function buildCreateProjectModal() {
    var d = modalState;
    var tplOptions = '<option value="">空白自定义</option>' + state.templates.map(function (t) {
      return '<option value="' + esc(t.id) + '"' + (d.templateId === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>';
    }).join('');

    var availTools = state.toolsCatalog.filter(function (x) { return d.toolIds.indexOf(x.id) === -1; });
    var availExperts = state.expertTemplates.filter(function (x) { return d.expertTemplateIds.indexOf(x.id) === -1; });
    var availSkills = state.skillsCatalog.filter(function (x) { return d.skillIds.indexOf(x.id) === -1; });

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title">' + (d.templateId ? '从模板创建项目' : '新建项目') + '</h3>' +
        '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
      '</div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>项目名称</span><div style="display:flex;align-items:center;gap:8px"><span style="font-size:11.5px;color:#aaaeb2">切换模板将替换下方预设</span><select class="mw-select mw-select-sm" id="npTemplateSelect">' + tplOptions + '</select></div></div>' +
          '<input type="text" class="mw-input" id="npNameInput" style="width:100%" placeholder="请输入项目名称" value="' + esc(d.name) + '" />' +
        '</div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>项目指令</span><span style="font-size:11.5px;color:#aaaeb2">' + (d.instruction || '').length + ' / 10000</span></div>' +
          '<textarea class="mw-textarea" id="npInstrInput" rows="3" placeholder="描述项目背景、协作规范和交付标准...">' + esc(d.instruction) + '</textarea>' +
        '</div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>工具（可选）</span>' +
            (availTools.length ? '<select class="mw-select mw-select-sm" id="npAddToolSel"><option value="">+ 添加工具</option>' + availTools.map(function (t) { return '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>'; }).join('') + '</select>' : '') +
          '</div>' +
          '<div class="mw-chip-list">' +
            (d.toolIds.length ? d.toolIds.map(function (id) {
              var tl = getTool(id);
              return tl ? '<span class="mw-chip-item"><img src="' + esc(tl.icon) + '" alt="" />' + esc(tl.name) + '<button type="button" class="mw-chip-remove" data-np-rm-tool="' + esc(id) + '">×</button></span>' : '';
            }).join('') : '<span style="font-size:12px;color:#aaaeb2">暂未选择工具，可随时在右上角添加</span>') +
          '</div>' +
        '</div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>项目专家模板（可选）</span>' +
            (availExperts.length ? '<select class="mw-select mw-select-sm" id="npAddExpertSel"><option value="">+ 添加专家模板</option>' + availExperts.map(function (et) { return '<option value="' + esc(et.id) + '">' + esc(et.name) + '</option>'; }).join('') + '</select>' : '') +
          '</div>' +
          '<div class="mw-chip-list">' +
            (d.expertTemplateIds.length ? d.expertTemplateIds.map(function (id) {
              var et = getExpertTemplate(id);
              return et ? '<span class="mw-chip-item"><img src="' + esc(et.avatar) + '" alt="" />' + esc(et.name) + '<button type="button" class="mw-chip-remove" data-np-rm-expert="' + esc(id) + '">×</button></span>' : '';
            }).join('') : '<span style="font-size:12px;color:#aaaeb2">暂未选择专家模板，成员入项后可一键启用</span>') +
          '</div>' +
        '</div>' +
        '<div class="mw-form-row" style="margin-bottom:0">' +
          '<div class="mw-form-label"><span>技能（可选）</span>' +
            (availSkills.length ? '<select class="mw-select mw-select-sm" id="npAddSkillSel"><option value="">+ 添加技能</option>' + availSkills.map(function (sk) { return '<option value="' + esc(sk.id) + '">' + esc(sk.name) + '</option>'; }).join('') + '</select>' : '') +
          '</div>' +
          '<div class="mw-chip-list">' +
            (d.skillIds.length ? d.skillIds.map(function (id) {
              var sk = getSkill(id);
              return sk ? '<span class="mw-chip-item"><img src="' + esc(sk.icon) + '" alt="" />' + esc(sk.name) + '<button type="button" class="mw-chip-remove" data-np-rm-skill="' + esc(id) + '">×</button></span>' : '';
            }).join('') : '<span style="font-size:12px;color:#aaaeb2">暂未选择技能</span>') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-foot is-center">' +
        '<button type="button" class="mw-btn" data-close-modal style="min-width:100px">取消</button>' +
        '<button type="button" class="mw-btn mw-btn-primary" id="submitNewProjectBtn" style="min-width:100px">创建</button>' +
      '</div>' +
    '</div>';
  }

  function buildRenameProjectModal(projectId) {
    var p = getProjectById(projectId);
    if (!p) return '';
    return '<div class="mw-modal">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">重命名项目</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row" style="margin-bottom:0"><div class="mw-form-label"><span>新项目名称</span></div><input type="text" class="mw-input" id="renameProjInput" style="width:100%" value="' + esc(p.name) + '" /></div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>取消</button><button type="button" class="mw-btn mw-btn-primary" id="confirmRenameProjBtn" data-project-id="' + esc(p.id) + '">保存</button></div>' +
    '</div>';
  }

  function buildConfirmProjectActModal(projectId, act) {
    var p = getProjectById(projectId);
    if (!p) return '';
    var isDel = act === 'delete';
    return '<div class="mw-modal">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">' + (isDel ? '删除项目' : '退出项目') + '</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<p style="margin:0;font-size:13.5px;color:#383c40;line-height:1.6">' +
          (isDel
            ? '确认删除项目「<strong>' + esc(p.name) + '</strong>」？删除后项目任务与共享资产将不可恢复，所有成员的同步工作空间将自动移除。'
            : '确认退出项目「<strong>' + esc(p.name) + '</strong>」？退出后该项目及同步工作空间将立即从你的左侧栏隐藏，你的本机授权目录将自动解绑，名下未完结任务将移交项目所有者处理。') +
        '</p>' +
      '</div>' +
      '<div class="mw-modal-foot">' +
        '<button type="button" class="mw-btn" data-close-modal>取消</button>' +
        '<button type="button" class="mw-btn mw-btn-danger-ghost" id="confirmProjActBtn" data-project-id="' + esc(p.id) + '" data-proj-act="' + esc(act) + '">' + (isDel ? '确认删除' : '确认退出') + '</button>' +
      '</div>' +
    '</div>';
  }

  /* 弹窗 2：新建任务（含「提交后需负责人验收」复选框 + 前置任务 + 启动条件） */
  function buildCreateTaskModal() {
    var proj = getProject(state.activeProjectId);
    var uid = state.currentUserId;
    var myExperts = state.experts.filter(function (e) { return e.ownerId === uid; });
    var projTasks = state.tasks.filter(function (t) { return t.projectId === proj.id && t.status !== 'canceled'; });

    var ownerOpts = proj.members.map(function (m) {
      var u = getUser(m.userId);
      return '<option value="' + esc(u.id) + '"' + (u.id === uid ? ' selected' : '') + '>' + esc(u.name) + '</option>';
    }).join('');

    var execOpts = '<option value="unassigned:">暂不指派（成员可认领）</option>' +
      '<optgroup label="项目成员">' +
      proj.members.map(function (m) {
        var u = getUser(m.userId);
        return '<option value="human:' + esc(u.id) + '">' + esc(u.name) + '</option>';
      }).join('') +
      '</optgroup>' +
      '<optgroup label="我的专家与专家团（仅限本人调用）">' +
      myExperts.map(function (ex) {
        var tag = ex.isSquad ? ('专家团 · ' + resolveSquadRuntime(ex).members.length + '位') : ex.engine;
        return '<option value="expert:' + esc(ex.id) + '">' + esc(expertDisplayName(ex)) + '（' + esc(tag) + '）</option>';
      }).join('') +
      '</optgroup>';

    var upOpts = '<option value="">无（独立任务）</option>' + projTasks.map(function (t) {
      return '<option value="' + esc(t.id) + '">#' + esc(t.id) + ' ' + esc(t.title) + '</option>';
    }).join('');

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title">新建任务</h3>' +
        '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
      '</div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>任务标题</span></div>' +
          '<input type="text" class="mw-input" id="ntTitleInput" style="width:100%" placeholder="请输入任务标题" />' +
        '</div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>任务说明</span></div>' +
          '<textarea class="mw-textarea" id="ntDescInput" rows="2" placeholder="补充任务目标、背景资料或验收标准..."></textarea>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div class="mw-form-row"><div class="mw-form-label"><span>负责人</span></div><select class="mw-select" id="ntOwnerSelect" style="width:100%">' + ownerOpts + '</select></div>' +
          '<div class="mw-form-row"><div class="mw-form-label"><span>执行者</span></div><select class="mw-select" id="ntExecSelect" style="width:100%">' + execOpts + '</select></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div class="mw-form-row"><div class="mw-form-label"><span>前置任务（可选）</span></div><select class="mw-select" id="ntUpstreamSelect" style="width:100%">' + upOpts + '</select></div>' +
          '<div class="mw-form-row"><div class="mw-form-label"><span>启动条件</span></div><select class="mw-select" id="ntGateTypeSelect" style="width:100%"><option value="done">前置完成后自动开启</option><option value="file">前置提交交付稿后开启</option></select></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div class="mw-form-row"><div class="mw-form-label"><span>优先级</span></div><select class="mw-select" id="ntPrioSelect" style="width:100%"><option>紧急</option><option selected>高</option><option>中</option><option>低</option></select></div>' +
          '<div class="mw-form-row"><div class="mw-form-label"><span>截止日期</span></div><input type="text" class="mw-input" id="ntDueInput" style="width:100%" value="12-21" /></div>' +
        '</div>' +
        '<div class="mw-form-row" style="margin-bottom:0;padding:8px 10px;border-radius:6px;background:#f8faff;border:1px solid #e6eefc">' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;cursor:pointer">' +
            '<input type="checkbox" id="ntNeedReviewCb" />' +
            '<span><strong>提交后需负责人验收</strong> <span id="ntNeedReviewHint" style="color:#7c8085">（真人任务默认提交即完成，按需勾选；专家交付固定需验收）</span></span>' +
          '</label>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-foot is-center">' +
        '<button type="button" class="mw-btn" data-close-modal style="min-width:100px">取消</button>' +
        '<button type="button" class="mw-btn mw-btn-primary" id="submitNewTaskBtn" style="min-width:100px">创建</button>' +
      '</div>' +
    '</div>';
  }

  /* 弹窗 3：任务详情（顶部常驻属性条 + 选人改派 + 解除复核 + 右侧多轮私密 AI 工作间） */
  function buildTaskDetailModal(taskId) {
    var t = getTask(taskId);
    if (!t) return '';
    var proj = getProjectById(t.projectId);
    var uid = state.currentUserId;
    var isOwner = t.ownerId === uid;
    var isAdmin = isProjectAdmin(proj, uid);
    var canExec = canOperateTaskExecution(t, uid);
    var statusMap = { todo: '待开始', doing: '进行中', review: '待验收', done: '已完成', canceled: '已取消' };
    var myExperts = state.experts.filter(function (e) { return e.ownerId === uid; });

    var actBtns = '';
    if (t.status === 'todo' && t.executorType === 'unassigned') {
      actBtns += '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-detail-act="claim" data-task-id="' + esc(t.id) + '">认领任务</button>';
    } else if (t.status === 'todo' && t.gateState !== 'waiting' && canExec) {
      actBtns += '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-detail-act="start" data-task-id="' + esc(t.id) + '">开始执行</button>';
    } else if (t.status === 'doing' && !t.isBlocked && canExec) {
      actBtns += '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-detail-act="submit" data-task-id="' + esc(t.id) + '">提交结果</button>';
    } else if (t.status === 'review' && isOwner) {
      actBtns += '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-detail-act="approve" data-task-id="' + esc(t.id) + '">验收通过</button>';
      actBtns += '<button type="button" class="mw-btn mw-btn-danger-ghost mw-btn-sm" data-detail-act="reject" data-task-id="' + esc(t.id) + '">退回修改</button>';
    } else if (t.status === 'done' && canReopenTask(t, proj, uid)) {
      actBtns += '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-detail-act="reopen" data-task-id="' + esc(t.id) + '">重新打开</button>';
    }
    if (t.status !== 'done' && t.status !== 'canceled' && isAdmin) {
      actBtns += '<button type="button" class="mw-btn mw-btn-sm" data-detail-act="cancel" data-task-id="' + esc(t.id) + '">取消任务</button>';
    }

    // 顶部常驻属性条（负责人与执行者支持下拉选人改派，离组/离线阻塞可一键解救）
    var ownerSelectHtml = (isAdmin || isOwner) && t.status !== 'canceled'
      ? '<select class="mw-select mw-select-sm" data-reassign-owner="' + esc(t.id) + '" style="height:24px;line-height:22px">' +
          proj.members.map(function (m) {
            var u = getUser(m.userId);
            return '<option value="' + esc(u.id) + '"' + (t.ownerId === u.id ? ' selected' : '') + '>' + esc(u.name) + '</option>';
          }).join('') +
        '</select>'
      : '<strong>' + esc(getUser(t.ownerId).name) + '</strong>';

    var curExecVal = t.executorType === 'unassigned' ? 'unassigned:' : (t.executorType + ':' + (t.executorId || ''));
    var curExecLabel = t.executorType === 'unassigned' ? '待认领' : (t.executorType === 'expert' ? expertDisplayName(getExpert(t.executorId)) : getUser(t.executorId).name);
    var execSelectHtml = '';
    if ((isAdmin || isOwner) && t.status !== 'done' && t.status !== 'canceled') {
      var hasCurInList = t.executorType === 'unassigned'
        || (t.executorType === 'human' && proj.members.some(function (m) { return m.userId === t.executorId; }))
        || (t.executorType === 'expert' && myExperts.some(function (e) { return e.id === t.executorId; }));
      execSelectHtml = '<select class="mw-select mw-select-sm" data-reassign-executor="' + esc(t.id) + '" style="height:24px;line-height:22px;min-width:190px;max-width:260px">' +
        (!hasCurInList ? '<option value="' + esc(curExecVal) + '" selected>' + esc(curExecLabel) + '（当前）</option>' : '') +
        '<option value="unassigned:"' + (t.executorType === 'unassigned' ? ' selected' : '') + '>待认领</option>' +
        '<optgroup label="项目成员">' +
        proj.members.map(function (m) {
          var u = getUser(m.userId);
          return '<option value="human:' + esc(u.id) + '"' + (curExecVal === 'human:' + u.id ? ' selected' : '') + '>' + esc(u.name) + '</option>';
        }).join('') +
        '</optgroup>' +
        '<optgroup label="我的专家">' +
        myExperts.map(function (ex) {
          return '<option value="expert:' + esc(ex.id) + '"' + (curExecVal === 'expert:' + ex.id ? ' selected' : '') + '>' + esc(expertDisplayName(ex)) + '</option>';
        }).join('') +
        '</optgroup>' +
      '</select>';
    } else {
      execSelectHtml = '<span>' + esc(curExecLabel) + '</span>';
    }

    var metaStrip =
      '<div class="mw-td-meta-strip">' +
        '<span class="mw-td-meta-item"><span class="mw-td-meta-label">状态</span><span class="mw-tag ' + (t.isBlocked && t.status !== 'done' ? 'mw-tag-red' : 'mw-tag-blue') + '">' + esc(t.isBlocked && t.status !== 'done' ? '已阻塞' : (statusMap[t.status] || t.status)) + '</span></span>' +
        '<span class="mw-td-meta-item"><span class="mw-td-meta-label">负责人</span>' + ownerSelectHtml + '</span>' +
        '<span class="mw-td-meta-item"><span class="mw-td-meta-label">执行者</span>' + execSelectHtml + '</span>' +
        '<span class="mw-td-meta-item"><span class="mw-td-meta-label">优先级</span><span class="mw-tag">' + esc(t.priority) + '</span></span>' +
        '<span class="mw-td-meta-item"><span class="mw-td-meta-label">截止</span><span>' + esc(t.dueDate || '未设置') + '</span></span>' +
        (t.upstreamId ? '<span class="mw-td-meta-item"><span class="mw-td-meta-label">前置</span><span class="mw-tag">#' + esc(t.upstreamId) + '</span></span>' : '') +
        (t.executorType === 'human' && (isOwner || isAdmin)
          ? '<label class="mw-td-meta-item" style="cursor:pointer"><input type="checkbox" data-toggle-need-review="' + esc(t.id) + '"' + (t.humanNeedsReview ? ' checked' : '') + ' /><span>需验收</span></label>'
          : '') +
      '</div>';

    var staleBar = t.gateState === 'stale'
      ? '<div class="mw-td-stale-bar">' +
          '<span>前置任务 <strong>#' + esc(t.upstreamId || '') + '</strong> 已重新修改，请复核当前任务是否受影响。</span>' +
          '<button type="button" class="mw-btn mw-btn-sm" data-dismiss-stale="' + esc(t.id) + '">确认已复核</button>' +
        '</div>'
      : '';

    var blockBanner = t.isBlocked && t.status !== 'done' && t.status !== 'canceled'
      ? '<div class="mw-td-stale-bar">' +
          '<span>⚠ 阻塞原因：<strong>' + esc(t.blockReason) + '</strong></span>' +
          (t.blockReason && t.blockReason.indexOf('发送前确认') !== -1
            ? '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-nav-view="inbox" data-close-modal="1">去待我处理确认</button>'
            : '<span style="font-size:12px">可在上方「执行者」下拉框改派其他成员或我的专家接力</span>') +
        '</div>'
      : '';

    var pinnedHtml = t.pinnedDecisions.length ? t.pinnedDecisions.map(function (d) {
      return '<div class="mw-pin-box">📌 ' + esc(d) + '</div>';
    }).join('') : '';

    var artHtml = t.artifacts.length ? t.artifacts.map(function (a) {
      var assetMatch = state.assets.find(function (x) { return x.name === a.name && x.projectId === t.projectId; });
      return '<div class="mw-cfg-row">' +
        '<div style="display:flex;align-items:center;gap:8px;min-width:0">' +
          fileSvgIcon(a.type) +
          '<div style="min-width:0"><strong style="font-size:13px">' + esc(a.name) + '</strong> <span class="mw-tag">' + esc(a.version) + '</span> <span style="font-size:11.5px;color:#7c8085">' + esc(a.updatedAt) + '</span></div>' +
        '</div>' +
        (assetMatch ? '<button type="button" class="mw-btn mw-btn-sm" data-preview-asset="' + esc(assetMatch.id) + '">预览</button>' : '') +
      '</div>';
    }).join('') : '<div style="font-size:12.5px;color:#aaaeb2">暂无交付文件</div>';

    var commentsHtml = t.comments.map(function (c) {
      var cls = 'mw-comment-item' + (c.isSystem ? ' is-sys' : (c.isAi ? ' is-ai' : ''));
      var pinBtn = (!c.isSystem && isOwner)
        ? '<button type="button" class="mw-msg-link-btn mw-pin-hover" data-pin-comment="' + esc(c.id) + '" data-task-id="' + esc(t.id) + '">置顶定稿</button>'
        : '';
      var avHtml = c.isSystem
        ? '<span class="mw-avatar-20 is-slate">系</span>'
        : (c.isAi
            ? '<span class="mw-avatar-20 is-ai"><img src="' + esc(c.expertAvatar || './assets/brand/ai-message-avatar.png') + '" alt="" /></span>'
            : '<span class="mw-avatar-20 ' + esc((c.authorId ? getUser(c.authorId).color : 'is-blue') || 'is-blue') + '">' + esc(c.author.slice(0, 1)) + '</span>');
      var badgeHtml = c.badge ? '<span class="mw-tag mw-tag-blue" style="margin-left:2px">' + esc(c.badge) + '</span>' : '';
      var stepsHtml = (c.steps && c.steps.length)
        ? '<div class="mw-comment-steps">' + c.steps.map(function (st) { return '<div>• ' + esc(st) + '</div>'; }).join('') + '</div>'
        : '';
      var artCardHtml = c.artifactProposal
        ? '<div class="mw-comment-art-card">' +
            '<div class="mw-comment-art-info">' +
              fileSvgIcon(c.artifactProposal.type) +
              '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c.artifactProposal.name) + '</span>' +
              '<span class="mw-tag">' + esc(c.artifactProposal.version) + '</span>' +
            '</div>' +
            (c.artifactProposal.adopted
              ? '<span class="mw-tag mw-tag-green">已采纳并归档</span>'
              : '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-adopt-comment-art="' + esc(c.id) + '" data-task-id="' + esc(t.id) + '">采纳为本任务交付物</button>') +
          '</div>'
        : '';
      return '<div class="' + cls + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;font-size:11.5px;color:#7c8085">' +
          '<span style="display:inline-flex;align-items:center;gap:6px">' + avHtml + '<strong>' + esc(c.author) + '</strong>' + badgeHtml + ' · ' + esc(c.time) + '</span>' + pinBtn +
        '</div>' +
        '<div style="padding-left:26px;line-height:1.55">' + esc(c.text) + stepsHtml + artCardHtml + '</div>' +
      '</div>';
    }).join('');

    // 任务评论区 @ 浮层（项目成员 / 我的专家与专家团 / 同事专家[置灰] / 项目资产）
    var tdMentionHtml = '';
    if (tdMentionOpen && proj) {
      var tdMyExperts = state.experts.filter(function (e) { return e.ownerId === state.currentUserId; });
      var tdColExperts = state.experts.filter(function (e) {
        return e.ownerId !== state.currentUserId && proj.members.some(function (m) { return m.userId === e.ownerId; });
      });
      var tdAssets = state.assets.filter(function (a) { return a.projectId === proj.id; });
      tdMentionHtml = '<div class="mw-td-mention-popover" id="tdMentionPopover">' +
        '<div class="mw-mention-group">项目成员（提醒协作）</div>' +
        proj.members.filter(function (m) { return m.userId !== state.currentUserId; }).map(function (m) {
          var u = getUser(m.userId);
          return '<button type="button" class="mw-mention-item" data-insert-td-mention="@' + esc(u.name) + ' ">' +
            '<span class="mw-avatar-20 ' + esc(u.color || 'is-blue') + '">' + esc(u.name.slice(0, 1)) + '</span><span>' + esc(u.name) + '</span>' +
          '</button>';
        }).join('') +
        '<div class="mw-mention-group">我的专家与专家团（公开盖楼执行）</div>' +
        (tdMyExperts.length ? tdMyExperts.map(function (ex) {
          var av = getExpertAvailability(ex);
          var metaTxt = ex.isSquad ? ('专家团 · ' + resolveSquadRuntime(ex).members.length + '位') : ex.engine;
          return '<button type="button" class="mw-mention-item" data-insert-td-mention="@' + esc(ex.baseName) + ' ">' +
            '<img src="' + esc(ex.avatar) + '" style="width:18px;height:18px;border-radius:50%" alt="" /><span>' + esc(ex.baseName) + '</span>' +
            '<span style="margin-left:auto;font-size:11px;color:' + (av.status === 'online' ? '#7c8085' : '#d93025') + '">' + esc(av.status === 'online' ? metaTxt : av.label) + '</span>' +
          '</button>';
        }).join('') : '<div style="padding:4px 8px;font-size:11.5px;color:#aaaeb2">暂无我的专家</div>') +
        (tdColExperts.length
          ? '<div class="mw-mention-group">同事的专家（仅归属人可调用）</div>' +
            tdColExperts.map(function (ex) {
              var onm = getUser(ex.ownerId).name;
              return '<button type="button" class="mw-mention-item is-disabled" data-disabled-expert="' + esc(expertDisplayName(ex)) + '" data-owner-name="' + esc(onm) + '">' +
                '<img src="' + esc(ex.avatar) + '" style="width:18px;height:18px;border-radius:50%;opacity:.45" alt="" /><span>' + esc(expertDisplayName(ex)) + '</span><span style="margin-left:auto;font-size:10.5px">仅本人</span>' +
              '</button>';
            }).join('')
          : '') +
        '<div class="mw-mention-group">引用项目资产</div>' +
        tdAssets.slice(0, 3).map(function (a) {
          return '<button type="button" class="mw-mention-item" data-insert-td-mention="《' + esc(a.name) + '》 ">' +
            fileSvgIcon(a.type) + '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(a.name) + '</span>' +
          '</button>';
        }).join('') +
      '</div>';
    }

    // 右侧完整私密 AI 工作间（支持多轮对话 + 负责人拟审稿意见 + 执行人起草并一键作为交付物提交）
    var aiMsgs = (state.taskAiChats && state.taskAiChats[t.id]) || [];
    var aiStreamHtml =
      '<div class="mw-td-ai-bubble">仅你本人可见的个人工作间。你可以在这里直接跟 AI 梳理审稿意见，或起草本任务的方案草稿再一键提交。</div>' +
      aiMsgs.map(function (m) {
        return '<div class="mw-td-ai-bubble' + (m.fromUser ? ' is-user' : '') + '">' + esc(m.text) +
          (m.canSubmitDeliverable && canExec && t.status === 'doing'
            ? '<div style="margin-top:8px"><button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-ai-submit-deliverable="' + esc(t.id) + '">一键作为交付物提交</button></div>'
            : '') +
        '</div>';
      }).join('');

    var quickAiBtns = '';
    if (t.status === 'review' && isOwner) {
      quickAiBtns =
        '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" id="tdAiDraftBtn" data-task-id="' + esc(t.id) + '" style="justify-content:flex-start">拟定退回意见并填入左侧</button>' +
        '<button type="button" class="mw-btn mw-btn-sm" id="tdAiSummaryBtn" data-task-id="' + esc(t.id) + '" style="justify-content:flex-start">总结当前讨论要点</button>';
    } else if (canExec && t.status === 'doing') {
      quickAiBtns =
        '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" id="tdAiWriteDraftBtn" data-task-id="' + esc(t.id) + '" style="justify-content:flex-start">结合项目资料起草交付初稿</button>' +
        '<button type="button" class="mw-btn mw-btn-sm" id="tdAiSummaryBtn" data-task-id="' + esc(t.id) + '" style="justify-content:flex-start">提炼本任务关键要求</button>';
    } else {
      quickAiBtns =
        '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" id="tdAiSummaryBtn" data-task-id="' + esc(t.id) + '" style="justify-content:flex-start">总结当前任务进展与要点</button>';
    }

    return '<div class="mw-modal w-lg">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title"><span class="mw-tag">#' + esc(t.id) + '</span> ' + esc(t.title) + '</h3>' +
        '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
      '</div>' +
      '<div class="mw-modal-body is-flush">' +
        '<div class="mw-td-layout">' +
          '<div class="mw-td-left">' +
            metaStrip +
            (actBtns ? '<div class="mw-td-actionbar">' + actBtns + '</div>' : '') +
            '<div class="mw-td-scroll">' +
              staleBar +
              blockBanner +
              '<div style="font-size:13px;color:#383c40;line-height:1.6">' + esc(t.desc) + '</div>' +
              pinnedHtml +
              '<div><div style="font-size:13px;font-weight:600;margin-bottom:8px">交付产物</div><div style="display:flex;flex-direction:column;gap:6px">' + artHtml + '</div></div>' +
              '<div><div style="font-size:13px;font-weight:600;margin-bottom:8px">动态与评论</div><div style="display:flex;flex-direction:column;gap:8px">' + commentsHtml + '</div></div>' +
            '</div>' +
            '<div class="mw-td-composer" id="tdComposerWrap">' +
              tdMentionHtml +
              '<textarea class="mw-textarea" id="tdCommentInput" rows="2" style="width:100%" placeholder="发表评论，键入 @ 提及同事、调用我的专家或引用资产..."></textarea>' +
              '<div class="mw-td-composer-bar">' +
                '<div class="mw-td-composer-left">' +
                  '<button type="button" class="mw-comp-pill" id="tdMentionTriggerBtn">@ 提及</button>' +
                  '<span class="mw-td-composer-hint">公开盖楼协作，@我的专家/专家团可直接执行并生成待采纳交付物</span>' +
                '</div>' +
                '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" id="tdCommentSendBtn" data-task-id="' + esc(t.id) + '">发送</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="mw-td-right">' +
            '<div class="mw-td-right-tabs" style="height:42px;align-items:center;justify-content:space-between">' +
              '<span style="font-size:13px;font-weight:600;color:#121314;display:inline-flex;align-items:center;gap:6px"><img src="./assets/brand/ai-message-avatar.png" style="width:18px;height:18px;border-radius:50%" alt="" />AI 个人工作间</span>' +
              '<span style="font-size:11px;color:#7c8085">仅本人可见</span>' +
            '</div>' +
            '<div class="mw-td-right-body">' +
              '<div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0">' + quickAiBtns + '</div>' +
              '<div class="mw-td-ai-stream" id="tdAiStream">' + aiStreamHtml + '</div>' +
              '<div class="mw-td-ai-composer">' +
                '<div style="display:flex;gap:6px">' +
                  '<input type="text" class="mw-input" id="tdAiInput" style="flex:1;height:30px;font-size:12px" placeholder="继续向 AI 追问或起草内容..." />' +
                  '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" id="tdAiSendBtn" data-task-id="' + esc(t.id) + '" style="height:30px">发送</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* 弹窗 4：Word / Excel / PDF / Markdown 四种差异化在线预览 */
  function buildAssetPreviewModal(assetId, outlineIdx, sheetIdx, outlineCollapsed) {
    var a = state.assets.find(function (x) { return x.id === assetId; });
    if (!a) return '';
    var body = '';

    if (a.type === 'excel' && a.previewData && a.previewData.sheets) {
      var sheets = a.previewData.sheets;
      var sh = sheets[sheetIdx] || sheets[0];
      var colLetters = ['A', 'B', 'C', 'D', 'E', 'F'];
      var thead = '<tr><th style="width:40px"></th>' + sh.columns.map(function (c, i) {
        return '<th>' + (colLetters[i] || '') + ' · ' + esc(c) + '</th>';
      }).join('') + '</tr>';
      var tbody = sh.rows.map(function (row, rIdx) {
        return '<tr><td class="is-row-num">' + (rIdx + 1) + '</td>' + row.map(function (cell, cIdx) {
          return '<td' + (rIdx === 0 && cIdx === 0 ? ' class="is-selected"' : '') + '>' + esc(cell) + '</td>';
        }).join('') + '</tr>';
      }).join('');
      var sheetTabs = sheets.map(function (s, idx) {
        return '<button type="button" class="mw-sheet-tab' + (idx === sheetIdx ? ' is-active' : '') + '" data-switch-sheet="' + idx + '" data-asset-id="' + esc(a.id) + '">' + esc(s.name) + '</button>';
      }).join('');

      body = '<div class="mw-preview-excel">' +
        '<div class="mw-excel-grid-wrap"><table class="mw-excel-table"><thead>' + thead + '</thead><tbody>' + tbody + '</tbody></table></div>' +
        '<div class="mw-excel-sheetbar">' + sheetTabs + '</div>' +
      '</div>';
    } else if (a.type === 'pdf') {
      var pdPdf = a.previewData || {};
      var highlights = (pdPdf.highlights || []).map(function (h) {
        return '<div style="display:flex;gap:12px;padding:12px 14px;border-radius:8px;background:#f8faff;border:1px solid #e4edfc">' +
          '<span style="font-size:18px;font-weight:700;color:#1890ff">' + esc(h.num) + '</span>' +
          '<div><div style="font-weight:600;font-size:14px;margin-bottom:3px">' + esc(h.title) + '</div><div style="font-size:12.5px;color:#555a60;line-height:1.55">' + esc(h.desc) + '</div></div>' +
        '</div>';
      }).join('');
      var metrics = (pdPdf.metrics || []).map(function (m) {
        return '<div class="mw-pdf-metric"><div style="font-size:18px;font-weight:700;color:#1675cc">' + esc(m.val) + '</div><div style="font-size:12px;color:#555a60;margin-top:2px">' + esc(m.lbl) + '</div></div>';
      }).join('');

      body = '<div class="mw-preview-pdf">' +
        '<div class="mw-pdf-bar"><span>第 1 / ' + (pdPdf.pages || 1) + ' 页</span><span>缩放 100%</span><span>只读预览</span></div>' +
        '<div class="mw-pdf-stage">' +
          '<div class="mw-pdf-sheet">' +
            '<div class="mw-pdf-hero">' +
              '<div style="font-size:12px;opacity:.85;margin-bottom:6px">' + esc(pdPdf.date || '2026 年 12 月') + '</div>' +
              '<h2 style="margin:0 0 6px;font-size:22px">' + esc(a.name.replace(/\.pdf$/i, '')) + '</h2>' +
              '<div style="font-size:13px;opacity:.92">' + esc(pdPdf.subtitle || '新品核心价值一页纸') + '</div>' +
            '</div>' +
            '<div class="mw-pdf-body">' +
              '<div class="mw-pdf-metrics">' + metrics + '</div>' +
              highlights +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    } else if (a.type === 'md') {
      var pdMd = a.previewData || {};
      var statsRows = (pdMd.stats || []).map(function (st) {
        return '<tr><td>' + esc(st.scene) + '</td><td>' + esc(st.cases) + '</td><td>' + esc(st.latency) + '</td><td><span class="mw-tag mw-tag-green">' + esc(st.status) + '</span></td></tr>';
      }).join('');
      body = '<div class="mw-preview-md">' +
        '<div style="max-width:760px;margin:0 auto">' +
          '<h2 style="margin:0 0 8px;font-size:20px">' + esc(pdMd.heading || a.name) + '</h2>' +
          '<div style="font-size:12.5px;color:#7c8085;margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid #eff1f5">' + esc(pdMd.meta || a.updatedAt) + '</div>' +
          '<p style="font-size:13.5px;line-height:1.7;color:#383c40;margin:0 0 16px">' + esc(pdMd.summary || '文档已加载。') + '</p>' +
          (statsRows ? '<table class="mw-doc-table"><thead><tr><th>测试场景</th><th>通过用例</th><th>平均耗时</th><th>结论</th></tr></thead><tbody>' + statsRows + '</tbody></table>' : '') +
          (pdMd.codeBlock ? '<div style="font-size:12.5px;font-weight:600;margin:16px 0 8px">执行日志摘录</div><pre class="mw-md-code">' + esc(pdMd.codeBlock) + '</pre>' : '') +
        '</div>' +
      '</div>';
    } else {
      var pd = a.previewData || { outline: ['正文'], sections: [{ title: a.name, body: '文件已加载。' }] };
      var outlineHtml = pd.outline.map(function (o, idx) {
        return '<button type="button" class="mw-outline-item' + (idx === outlineIdx ? ' is-active' : '') + '" data-switch-outline="' + idx + '" data-asset-id="' + esc(a.id) + '">' + esc(o) + '</button>';
      }).join('');
      var secHtml = pd.sections.map(function (s, idx) {
        var tblHtml = '';
        if (s.table) {
          tblHtml = '<table class="mw-doc-table"><thead><tr>' +
            s.table.headers.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
            '</tr></thead><tbody>' +
            s.table.rows.map(function (r) {
              return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>';
            }).join('') +
            '</tbody></table>';
        }
        return '<div style="' + (idx === outlineIdx ? 'border-left:3px solid #1890ff;padding-left:12px' : '') + '">' +
          '<h4>' + esc(s.title) + '</h4><p>' + esc(s.body) + '</p>' + tblHtml +
        '</div>';
      }).join('');

      body = '<div class="mw-preview-word">' +
        (!outlineCollapsed ? '<div class="mw-word-outline"><div class="mw-outline-title" style="display:flex;justify-content:space-between;align-items:center"><span>大纲</span><button type="button" class="mw-icon-btn" id="toggleWordOutlineBtn" title="收起大纲">‹</button></div>' + outlineHtml + '</div>' : '') +
        '<div class="mw-word-canvas">' +
          (outlineCollapsed ? '<div style="margin-bottom:10px"><button type="button" class="mw-btn mw-btn-sm" id="toggleWordOutlineBtn">展开大纲</button></div>' : '') +
          '<div class="mw-a4-page"><h3>' + esc(a.name.replace(/\.docx$/i, '')) + '</h3>' + secHtml + '</div>' +
        '</div>' +
      '</div>';
    }

    return '<div class="mw-modal w-xl">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title">' + fileSvgIcon(a.type) + '<span>' + esc(a.name) + '</span> <span style="font-size:12px;color:#7c8085;font-weight:400">' + esc(a.updatedAt) + ' · ' + esc(a.size) + '</span></h3>' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          '<button type="button" class="mw-btn mw-btn-sm" data-download-asset="' + esc(a.id) + '">下载</button>' +
          '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-body is-flush">' + body + '</div>' +
    '</div>';
  }

  function buildNewFolderModal() {
    return '<div class="mw-modal">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">新建文件夹</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row" style="margin-bottom:0"><div class="mw-form-label"><span>文件夹名称</span></div><input type="text" class="mw-input" id="newFolderNameInput" style="width:100%" placeholder="例如：发布会现场素材" value="发布会现场素材" /></div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>取消</button><button type="button" class="mw-btn mw-btn-primary" id="confirmNewFolderBtn">创建</button></div>' +
    '</div>';
  }

  /* 弹窗 5：仿真外部受邀人浏览器视角（1:1 复刻 PRD 038：权限单选卡 + 重叠管理员头像） */
  function buildInviteH5Modal(projectId, h5State, reqRole) {
    var proj = getProjectById(projectId) || getProject(state.activeProjectId);
    var admins = proj.members.filter(function (m) { return m.role === 'owner' || m.role === 'admin'; });
    var adminAvatars = admins.map(function (m) {
      var u = getUser(m.userId);
      return '<span class="mw-avatar-20 ' + esc(u.color || 'is-blue') + '" title="' + esc(u.name) + '">' + esc(u.name.slice(0, 1)) + '</span>';
    }).join('');
    var statusText = h5State === 'pending' ? '你的入项申请已提交，审批通过后将收到提醒' : getUser(admins[0] ? admins[0].userId : 'u-chen').name + ' 邀请你加入协作项目';

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title">受邀人打开链接预览</h3>' +
        '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
      '</div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-ext-browser">' +
          '<div class="mw-ext-browser-bar">' +
            '<span class="mw-tag mw-tag-blue">外部受邀视角 · 访问人：周衡</span>' +
            '<span class="mw-ext-url">https://mobilework.app/invite/' + esc(proj.id) + '?token=mw8a92</span>' +
          '</div>' +
          '<div style="padding:20px 24px 24px;background:#fff">' +
            '<div class="mw-h5-card" style="max-width:460px;margin:0 auto">' +
              '<div class="mw-h5-icon"><img src="' + esc(proj.icon) + '" alt="" /></div>' +
              '<h3 style="margin:0 0 4px;font-size:18px">' + esc(proj.name) + '</h3>' +
              '<div style="font-size:13px;color:#7c8085">' + esc(statusText) + '</div>' +
              '<div class="mw-role-radio-grid">' +
                '<div class="mw-role-radio-card' + (reqRole === 'member' ? ' is-selected' : '') + '" data-h5-role="member">' +
                  '<div style="font-weight:600;font-size:13px;margin-bottom:3px">● 成员权限</div>' +
                  '<div style="font-size:11.5px;color:#7c8085">参与会话讨论、认领执行任务、查看与上传项目资产</div>' +
                '</div>' +
                '<div class="mw-role-radio-card' + (reqRole === 'admin' ? ' is-selected' : '') + '" data-h5-role="admin">' +
                  '<div style="font-weight:600;font-size:13px;margin-bottom:3px">' + (reqRole === 'admin' ? '● ' : '○ ') + '管理员权限</div>' +
                  '<div style="font-size:11.5px;color:#7c8085">可维护项目指令、工具与技能配置、审批新成员</div>' +
                '</div>' +
              '</div>' +
              '<div class="mw-h5-box" style="display:flex;align-items:center;justify-content:space-between">' +
                '<span style="color:#7c8085">审批管理员</span>' +
                '<div class="mw-avatar-stack"><span class="mw-avatar-stack-circles">' + adminAvatars + '</span><span style="font-size:12px;color:#383c40">任一管理员通过即加入</span></div>' +
              '</div>' +
              '<div style="margin-top:16px">' +
                (h5State === 'pending'
                  ? '<span class="mw-tag mw-tag-blue" style="height:30px;padding:0 16px;font-size:12.5px">申请审核中</span>'
                  : '<button type="button" class="mw-btn mw-btn-dark" id="h5SubmitJoinBtn" style="width:100%;height:38px">申请' + (reqRole === 'admin' ? '管理员' : '成员') + '权限</button>') +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* 弹窗 6：个人工具连接授权 */
  function buildToolAuthModal(toolId) {
    var tl = getTool(toolId);
    if (!tl) return '';
    return '<div class="mw-modal">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title"><img src="' + esc(tl.icon) + '" style="width:20px;height:20px" alt="" />连接 ' + esc(tl.name) + '</h3>' +
        '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
      '</div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>个人访问令牌（仅归 ' + esc(currentUser().name) + ' 本人）</span></div>' +
          '<input type="password" class="mw-input" id="toolTokenInput" style="width:100%" value="mw_personal_token_2026" />' +
        '</div>' +
        '<div style="font-size:12.5px;color:#7c8085">授权凭证仅归当前登录账号本人使用，其他项目成员不会共享你的个人权限。</div>' +
      '</div>' +
      '<div class="mw-modal-foot">' +
        '<button type="button" class="mw-btn" data-close-modal>取消</button>' +
        '<button type="button" class="mw-btn mw-btn-dark" id="confirmToolAuthBtn" data-tool-id="' + esc(tl.id) + '">确认连接</button>' +
      '</div>' +
    '</div>';
  }

  /* 弹窗 7~11：右侧冰蓝「项目配置」弹窗（严格按项目隔离 & 按角色控制读写） */
  function buildCfgInstructionModal() {
    var proj = getProject(state.activeProjectId);
    var canEdit = isProjectAdmin(proj);
    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">项目指令</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        (!canEdit ? '<div style="margin-bottom:10px;font-size:12px;color:#7c8085">仅项目所有者与管理员可修改项目指令，当前为只读查看。</div>' : '') +
        '<textarea id="modalInstrTextarea" class="mw-textarea" rows="7" maxlength="10000"' + (canEdit ? '' : ' readonly') + '>' + esc(proj.instruction || '') + '</textarea>' +
        '<div style="text-align:right;font-size:12px;color:#aaaeb2;margin-top:6px" id="modalInstrCount">' + (proj.instruction || '').length + ' / 10000</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>' + (canEdit ? '取消' : '关闭') + '</button>' + (canEdit ? '<button type="button" class="mw-btn mw-btn-dark" id="saveModalInstrBtn">保存</button>' : '') + '</div>' +
    '</div>';
  }

  function buildCfgToolsModal() {
    var proj = getProject(state.activeProjectId);
    var uid = state.currentUserId;
    var canEdit = isProjectAdmin(proj);
    var enabledIds = proj.toolIds || [];
    var avail = state.toolsCatalog.filter(function (tl) { return enabledIds.indexOf(tl.id) === -1; });

    var cards = enabledIds.length ? enabledIds.map(function (id) {
      var tl = getTool(id);
      if (!tl) return '';
      var authed = !!tl.authByUser[uid];
      return '<div class="mw-cfg-row">' +
        '<div class="mw-cfg-row-left"><img src="' + esc(tl.icon) + '" class="mw-tool-logo" alt="" /><div><div style="font-weight:600">' + esc(tl.name) + '</div><div style="font-size:11.5px;color:#7c8085">' + esc(tl.policyLabel) + '</div></div></div>' +
        '<div style="display:flex;align-items:center;gap:6px">' +
          (authed ? '<button type="button" class="mw-btn mw-btn-sm" data-disconnect-tool="' + esc(tl.id) + '">断开</button>' : '<button type="button" class="mw-btn mw-btn-primary mw-btn-sm" data-open-tool-auth="' + esc(tl.id) + '">去连接</button>') +
          (canEdit ? '<button type="button" class="mw-icon-btn" data-proj-rm-tool="' + esc(tl.id) + '" title="从项目移除">×</button>' : '') +
        '</div>' +
      '</div>';
    }).join('') : '<div style="grid-column:1/-1;text-align:center;padding:24px;color:#aaaeb2">暂未添加项目工具</div>';

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title">项目工具（' + enabledIds.length + '）</h3>' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          (canEdit && avail.length ? '<select class="mw-select mw-select-sm" id="cfgAddToolSel"><option value="">+ 添加工具</option>' + avail.map(function (t) { return '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>'; }).join('') + '</select>' : '') +
          '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-body">' +
        '<div style="font-size:12px;color:#7c8085;margin-bottom:12px">工具连接均归当前账号本人所有，不与同事共享账号凭据。</div>' +
        '<div class="mw-grid-2">' + cards + '</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn mw-btn-dark" data-close-modal>完成</button></div>' +
    '</div>';
  }

  function buildCfgExpertsModal() {
    var proj = getProject(state.activeProjectId);
    var uid = state.currentUserId;
    var canEdit = isProjectAdmin(proj);
    var enabledIds = proj.expertTemplateIds || [];
    var avail = state.expertTemplates.filter(function (et) { return enabledIds.indexOf(et.id) === -1; });

    var cards = enabledIds.length ? enabledIds.map(function (id) {
      var et = getExpertTemplate(id);
      if (!et) return '';
      var hasMine = state.experts.some(function (ex) { return ex.ownerId === uid && ex.baseName === et.name; });
      return '<div class="mw-cfg-row">' +
        '<div class="mw-cfg-row-left"><img src="' + esc(et.avatar) + '" class="mw-tool-logo" alt="" /><div><div style="font-weight:600">' + esc(et.name) + '</div><div style="font-size:11.5px;color:#7c8085">' + esc(et.defaultEngine) + '</div></div></div>' +
        '<div style="display:flex;align-items:center;gap:6px">' +
          (hasMine ? '<span class="mw-tag mw-tag-green">已启用</span>' : '<button type="button" class="mw-btn mw-btn-soft mw-btn-sm" data-instantiate-tpl="' + esc(et.id) + '">启用到我</button>') +
          (canEdit ? '<button type="button" class="mw-icon-btn" data-proj-rm-expert="' + esc(et.id) + '" title="从项目移除">×</button>' : '') +
        '</div>' +
      '</div>';
    }).join('') : '<div style="grid-column:1/-1;text-align:center;padding:24px;color:#aaaeb2">暂未添加项目专家模板</div>';

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head">' +
        '<h3 class="mw-modal-title">项目专家模板（' + enabledIds.length + '）</h3>' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          (canEdit && avail.length ? '<select class="mw-select mw-select-sm" id="cfgAddExpertSel"><option value="">+ 添加专家模板</option>' + avail.map(function (et) { return '<option value="' + esc(et.id) + '">' + esc(et.name) + '</option>'; }).join('') + '</select>' : '') +
          '<button type="button" class="mw-modal-close" data-close-modal>×</button>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-body">' +
        '<div style="font-size:12px;color:#7c8085;margin-bottom:12px">管理员维护项目统一模板，成员一键启用到自己账号后使用各自工具授权与设备运行。</div>' +
        '<div class="mw-grid-2">' + cards + '</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn mw-btn-dark" data-close-modal>完成</button></div>' +
    '</div>';
  }

  function buildCfgSkillsModal() {
    var proj = getProject(state.activeProjectId);
    var canEdit = isProjectAdmin(proj);
    var enabledIds = proj.skillIds || [];
    var cards = state.skillsCatalog.map(function (sk) {
      var added = enabledIds.indexOf(sk.id) !== -1;
      return '<div class="mw-cfg-row">' +
        '<div class="mw-cfg-row-left"><img src="' + esc(sk.icon) + '" class="mw-tool-logo" alt="" /><div><div style="font-weight:600">' + esc(sk.name) + '</div><div style="font-size:11.5px;color:#7c8085">' + esc(sk.desc) + '</div></div></div>' +
        (canEdit
          ? '<button type="button" class="mw-btn mw-btn-sm' + (added ? ' mw-btn-soft' : '') + '" data-toggle-skill="' + esc(sk.id) + '">' + (added ? '已添加 ×' : '+ 添加') + '</button>'
          : '<span class="mw-tag ' + (added ? 'mw-tag-green' : '') + '">' + (added ? '已启用' : '未启用') + '</span>') +
      '</div>';
    }).join('');
    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">项目技能（' + enabledIds.length + '）</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body"><div class="mw-grid-2">' + cards + '</div></div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn mw-btn-dark" data-close-modal>确定</button></div>' +
    '</div>';
  }

  function buildCfgEnvModal() {
    var proj = getProject(state.activeProjectId);
    var uid = state.currentUserId;
    var mIds = proj.members.map(function (m) { return m.userId; });
    var hosts = state.hosts.filter(function (h) { return h.kind === 'local' && h.projectBound !== false && mIds.indexOf(h.ownerId) !== -1; });
    var hostRows = hosts.length ? hosts.map(function (h) {
      var isMine = h.ownerId === uid;
      var on = h.status === 'online';
      return '<div class="mw-cfg-row">' +
        '<div class="mw-cfg-row-left"><span class="mw-tag ' + (on ? 'mw-tag-green' : 'mw-tag-red') + '">' + (on ? '在线' : '离线') + '</span><div><div style="font-weight:600;font-size:13px">' + esc(h.name) + '</div><div style="font-size:12px;color:#7c8085">' + esc(isMine ? h.mountDir : h.folderName + '（仅本人可访问）') + '</div></div></div>' +
        (isMine ? '<button type="button" class="mw-btn mw-btn-sm" data-toggle-host="' + esc(h.id) + '">' + (on ? '断开本机' : '重新连接') + '</button>' : '<span class="mw-tag">成员本机</span>') +
      '</div>';
    }).join('') : '<div style="font-size:12.5px;color:#aaaeb2">暂无关联的成员本机目录</div>';

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">项目环境与额度</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>本月项目 AI 额度</span><strong>' + proj.aiBudgetUsed + '% / ' + proj.aiBudgetTotal + '%</strong></div>' +
          '<div class="mw-storage-track" style="width:100%;height:8px"><div class="mw-storage-fill" style="width:' + proj.aiBudgetUsed + '%"></div></div>' +
        '</div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>共享资产存储空间</span><strong>' + proj.cloudQuotaUsedGb + ' GB / ' + proj.cloudQuotaTotalGb + ' GB</strong></div>' +
          '<div class="mw-storage-track" style="width:100%;height:8px"><div class="mw-storage-fill" style="width:' + Math.min(100, Math.round(proj.cloudQuotaUsedGb / proj.cloudQuotaTotalGb * 100)) + '%"></div></div>' +
        '</div>' +
        '<div class="mw-form-row" style="margin-bottom:0">' +
          '<div class="mw-form-label"><span>成员关联本机目录</span></div>' +
          '<div style="display:flex;flex-direction:column;gap:8px">' + hostRows + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn mw-btn-dark" data-close-modal>关闭</button></div>' +
    '</div>';
  }

  /* 弹窗 12：新建我的专家（选端 ↔ 选 Agent Harness 强联动，仅可选该端已就绪引擎） */
  function buildCreateExpertModal() {
    var availHosts = getAvailableHostsForUser(state.currentUserId);
    var selectedHostId = modalState.hostId || 'h-cloud';
    var selHost = getHost(selectedHostId) || availHosts[0];
    if (!selHost || selHost.status !== 'online') {
      selHost = availHosts.find(function (h) { return h.status === 'online'; }) || availHosts[0];
      selectedHostId = selHost ? selHost.id : 'h-cloud';
    }
    modalState.hostId = selectedHostId;
    var hostHarnesses = getHostHarnesses(selHost);
    var readyHarnesses = getHostReadyHarnesses(selHost);
    var selectedEngine = modalState.engine;
    if (!selectedEngine || !readyHarnesses.some(function (hr) { return hr.engineKey === selectedEngine; })) {
      selectedEngine = readyHarnesses.length ? readyHarnesses[0].engineKey : 'MobileWork';
      modalState.engine = selectedEngine;
    }

    var hostOpts = availHosts.map(function (h) {
      var on = h.status === 'online';
      var rCnt = getHostReadyHarnesses(h).length;
      var tCnt = getHostHarnesses(h).length;
      var label = h.name + (on ? '（在线 · ' + rCnt + '/' + tCnt + ' 引擎就绪）' : '（离线不可选）');
      return '<option value="' + esc(h.id) + '"' + (h.id === selectedHostId ? ' selected' : '') + (on ? '' : ' disabled') + '>' + esc(label) + '</option>';
    }).join('');

    var engineOpts = hostHarnesses.map(function (hr) {
      var meta = getHarnessStateMeta(hr.state, selHost && selHost.kind === 'cloud');
      var isReady = hr.state === 'ready';
      var label = isReady
        ? ('🟢 ' + hr.displayName + (hr.source === 'custom_acp' ? ' [ACP]' : '') + ' · 已就绪')
        : ('⚪ ' + hr.displayName + '（' + meta.shortReason + '）');
      return '<option value="' + esc(hr.engineKey) + '"' + (hr.engineKey === selectedEngine ? ' selected' : '') + (isReady ? '' : ' disabled') + '>' + esc(label) + '</option>';
    }).join('');

    return '<div class="mw-modal">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">新建我的专家</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row"><div class="mw-form-label"><span>专家名称</span></div><input type="text" class="mw-input" id="neNameInput" style="width:100%" value="' + esc(modalState.name || '') + '" placeholder="例如：法务合规审稿专家" /></div>' +
        '<div class="mw-form-row"><div class="mw-form-label"><span>运行环境（云端或本人在线设备）</span></div><select class="mw-select" id="neHostSelect" style="width:100%">' + hostOpts + '</select></div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>底层引擎（随所选运行端实时联动）</span><button type="button" class="mw-link-btn" data-goto-runtimes="' + esc(selectedHostId) + '" style="font-size:12px">前往启用更多引擎 →</button></div>' +
          '<select class="mw-select" id="neEngineSelect" style="width:100%">' + engineOpts + '</select>' +
        '</div>' +
        '<div class="mw-form-row" style="margin-bottom:0"><div class="mw-form-label"><span>职责说明</span></div><textarea class="mw-textarea" id="neDescInput" rows="3" placeholder="说明这位专家擅长处理的任务...">' + esc(modalState.desc || '') + '</textarea></div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>取消</button><button type="button" class="mw-btn mw-btn-primary" id="submitNewExpertBtn">创建</button></div>' +
    '</div>';
  }

  /* 弹窗 12B：接入自定义本地引擎 (ACP) */
  function buildAddCustomAcpModal() {
    var curLocal = getUserCurrentLocalHost(state.currentUserId);
    return '<div class="mw-modal">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">接入自定义本地引擎 (ACP)</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-sidecar-box" style="margin-bottom:12px">将接入至当前本机 <strong>' + esc(curLocal ? curLocal.name : '当前本机') + '</strong>，接入后立即进入已就绪清单并可被本机专职专家选用。</div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>常用本地引擎快速填充</span></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" class="mw-btn mw-btn-soft mw-btn-xs" data-fill-acp-preset="OpenCode|/usr/local/bin/opencode|ACP 标准协议">填入 OpenCode</button>' +
            '<button type="button" class="mw-btn mw-btn-soft mw-btn-xs" data-fill-acp-preset="Gemini CLI|/opt/homebrew/bin/gemini|ACP 标准协议">填入 Gemini CLI</button>' +
          '</div>' +
        '</div>' +
        '<div class="mw-form-row"><div class="mw-form-label"><span>引擎名称</span></div><input type="text" class="mw-input" id="acpNameInput" style="width:100%" value="' + esc(modalState.acpName || '') + '" placeholder="例如：OpenCode 或 Gemini CLI" /></div>' +
        '<div class="mw-form-row"><div class="mw-form-label"><span>本地命令路径</span></div><input type="text" class="mw-input" id="acpPathInput" style="width:100%" value="' + esc(modalState.acpPath || '') + '" placeholder="例如：/usr/local/bin/opencode" /></div>' +
        '<div class="mw-form-row" style="margin-bottom:0"><div class="mw-form-label"><span>接入协议类型</span></div>' +
          '<select class="mw-select" id="acpProtoSelect" style="width:100%">' +
            '<option value="ACP 标准协议"' + (modalState.acpProto !== '本地 CLI 桥接' ? ' selected' : '') + '>ACP 标准协议（Agent Client Protocol）</option>' +
            '<option value="本地 CLI 桥接"' + (modalState.acpProto === '本地 CLI 桥接' ? ' selected' : '') + '>本地 CLI 桥接（Stdio）</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>取消</button><button type="button" class="mw-btn mw-btn-primary" id="submitCustomAcpBtn">验证并接入本机</button></div>' +
    '</div>';
  }

  /* 弹窗 13：组建 / 调整专家团（严格从本人已有专职专家自由编组，指定 1 位团长 + 多位成员） */
  function initSquadDraft(squadId) {
    var singles = getUserSingleExperts(state.currentUserId);
    if (squadId) {
      var sq = getExpert(squadId);
      if (sq && sq.isSquad && sq.ownerId === state.currentUserId) {
        var rt = resolveSquadRuntime(sq);
        return {
          kind: 'edit-squad',
          squadId: sq.id,
          name: sq.baseName,
          desc: sq.desc || '',
          memberIds: rt.members.map(function (m) { return m.id; }),
          leaderId: rt.leader ? rt.leader.id : '',
        };
      }
    }
    var defaultIds = singles.slice(0, Math.min(2, singles.length)).map(function (m) { return m.id; });
    return {
      kind: 'create-squad',
      squadId: null,
      name: '',
      desc: '',
      memberIds: defaultIds,
      leaderId: defaultIds[0] || '',
    };
  }

  function buildSquadModal() {
    var singles = getUserSingleExperts(state.currentUserId);
    var isEdit = modalState.kind === 'edit-squad';
    var pickedIds = (modalState.memberIds || []).filter(function (id) {
      return singles.some(function (s) { return s.id === id; });
    });
    var leaderId = pickedIds.indexOf(modalState.leaderId) !== -1 ? modalState.leaderId : (pickedIds[0] || '');
    modalState.memberIds = pickedIds;
    modalState.leaderId = leaderId;

    var pickRowsHtml = singles.length
      ? singles.map(function (s) {
          var checked = pickedIds.indexOf(s.id) !== -1;
          var h = getHost(s.hostId);
          var hOnline = !h || h.status === 'online';
          var hLabel = h ? (h.kind === 'cloud' ? '云端' : (hOnline ? '本机' : '本机离线')) : '云端';
          return '<label class="mw-squad-pick-row' + (checked ? ' is-checked' : '') + '">' +
            '<input type="checkbox" data-squad-pick-member="' + esc(s.id) + '"' + (checked ? ' checked' : '') + ' />' +
            '<img src="' + esc(s.avatar || './assets/experts/expert-1.png') + '" class="mw-squad-member-avatar" alt="" />' +
            '<span style="font-weight:600;font-size:13px;color:#27292c">' + esc(s.baseName) + '</span>' +
            '<span class="mw-squad-member-meta">' +
              '<span class="mw-tag mw-tag-blue">' + esc(s.engine) + '</span>' +
              '<span class="mw-tag ' + (hOnline ? '' : 'mw-tag-red') + '">' + esc(hLabel) + '</span>' +
            '</span>' +
          '</label>';
        }).join('')
      : '<div style="font-size:12.5px;color:#7c8085;padding:12px;background:#f8faff;border-radius:8px">当前账号下还没有专职专家，请先新建至少 2 位专职专家后再组建专家团。</div>';

    var leaderOptsHtml = pickedIds.length
      ? pickedIds.map(function (id) {
          var m = getExpert(id);
          return m ? '<option value="' + esc(m.id) + '"' + (m.id === leaderId ? ' selected' : '') + '>' + esc(m.baseName) + '（' + esc(m.engine) + '）</option>' : '';
        }).join('')
      : '<option value="">请先勾选参与成员</option>';

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">' + (isEdit ? '调整专家团成员' : '组建专家团') + '</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row"><div class="mw-form-label"><span>专家团名称</span></div><input type="text" class="mw-input" id="sqNameInput" style="width:100%" value="' + esc(modalState.name || '') + '" placeholder="例如：发版护航专家团" /></div>' +
        '<div class="mw-form-row"><div class="mw-form-label"><span>协作分工说明</span></div><textarea class="mw-textarea" id="sqDescInput" rows="2" placeholder="说明团长如何拆解任务、成员如何协作交付...">' + esc(modalState.desc || '') + '</textarea></div>' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>选择本人专职专家（至少选 2 位，各自保留独立引擎与运行端）</span><span style="font-size:12px;color:#1890ff">已选 ' + pickedIds.length + ' 位</span></div>' +
          '<div class="mw-squad-pick-list">' + pickRowsHtml + '</div>' +
        '</div>' +
        '<div class="mw-form-row" style="margin-bottom:0">' +
          '<div class="mw-form-label"><span>指定团长（负责任务拆解、派发与汇总交付）</span></div>' +
          '<select class="mw-select" id="sqLeaderSelect" style="width:100%"' + (pickedIds.length ? '' : ' disabled') + '>' + leaderOptsHtml + '</select>' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>取消</button><button type="button" class="mw-btn mw-btn-primary" id="submitSquadBtn">' + (isEdit ? '保存编组' : '创建专家团') + '</button></div>' +
    '</div>';
  }

  /* 弹窗 14：新建项目会话（项目公开群聊 / 多人小群 / 项目助手） */
  function buildCreateThreadModal() {
    var mode = modalState.threadKind || 'group';
    var nameVal = modalState.threadName || '';
    var proj = getProject(state.activeProjectId);
    var memCount = proj ? proj.members.length : 0;
    var pickedIds = Array.isArray(modalState.smallMemberIds) ? modalState.smallMemberIds : (proj ? proj.members.filter(function (m) { return m.userId !== state.currentUserId; }).slice(0, 2).map(function (m) { return m.userId; }) : []);
    var smallPickHtml = mode === 'small_group' && proj
      ? '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>选择小群成员（仅选定成员可见）</span></div>' +
          '<div class="mw-small-member-grid">' +
            proj.members.filter(function (m) { return m.userId !== state.currentUserId; }).map(function (m) {
              var u = getUser(m.userId);
              var checked = pickedIds.indexOf(u.id) !== -1;
              return '<label class="mw-small-member-chip' + (checked ? ' is-checked' : '') + '">' +
                '<input type="checkbox" data-small-pick-member="' + esc(u.id) + '"' + (checked ? ' checked' : '') + ' />' +
                '<span class="mw-avatar-20 ' + esc(u.color || 'is-blue') + '">' + esc(u.name.slice(0, 1)) + '</span>' +
                '<span>' + esc(u.name) + '</span>' +
              '</label>';
            }).join('') +
          '</div>' +
        '</div>'
      : '';

    return '<div class="mw-modal w-md">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">新建项目会话</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<div class="mw-form-row">' +
          '<div class="mw-form-label"><span>选择会话类型</span></div>' +
          '<div class="mw-thread-mode-grid is-three">' +
            '<button type="button" class="mw-thread-mode-card' + (mode === 'group' ? ' is-selected' : '') + '" data-pick-thread-kind="group">' +
              '<strong>项目公开群聊</strong>' +
              '<span>全部 ' + memCount + ' 名成员可见并参与</span>' +
            '</button>' +
            '<button type="button" class="mw-thread-mode-card' + (mode === 'small_group' ? ' is-selected' : '') + '" data-pick-thread-kind="small_group">' +
              '<strong>多人小群</strong>' +
              '<span>仅邀请的同事可见，轻快小范围对齐</span>' +
            '</button>' +
            '<button type="button" class="mw-thread-mode-card' + (mode === 'assistant' ? ' is-selected' : '') + '" data-pick-thread-kind="assistant">' +
              '<strong>项目助手</strong>' +
              '<span>仅本人可见，查进度拆任务随时拉群</span>' +
            '</button>' +
          '</div>' +
        '</div>' +
        smallPickHtml +
        '<div class="mw-form-row" style="margin-bottom:0">' +
          '<div class="mw-form-label"><span>' + (mode === 'group' ? '群聊主题名称' : (mode === 'small_group' ? '小群名称（可选，默认按成员自动命名）' : '对话标题（可选）')) + '</span></div>' +
          '<input type="text" class="mw-input" id="ntThreadNameInput" style="width:100%" value="' + esc(nameVal) + '" placeholder="' + (mode === 'group' ? '例如：上线前联调与风险对齐群' : (mode === 'small_group' ? '例如：主视觉细节核对小群' : '例如：项目助手（风险排查）')) + '" />' +
        '</div>' +
      '</div>' +
      '<div class="mw-modal-foot"><button type="button" class="mw-btn" data-close-modal>取消</button><button type="button" class="mw-btn mw-btn-primary" id="submitNewThreadBtn">创建会话</button></div>' +
    '</div>';
  }

  /* 弹窗 15：删除群聊 / 退出小群二次确认（#T-166） */
  function buildConfirmDeleteThreadModal(threadId, act) {
    var th = state.threads.find(function (t) { return t.id === threadId; });
    if (!th) return '';
    var isLeave = act === 'leave';
    var title = isLeave ? '退出小群' : (th.kind === 'assistant' ? '删除项目助手对话' : '删除群聊');
    var desc = isLeave
      ? '退出「' + th.name + '」后，你将不再接收该小群消息且无法查看后续记录。'
      : (th.kind === 'group'
          ? '删除公开群「' + th.name + '」后，群内历史消息将对全部成员移除，并同步清理未读与通知；已转出的项目任务与已同步到任务的定稿不受影响。'
          : '删除「' + th.name + '」后，当前会话记录将被移除且无法恢复。');
    return '<div class="mw-modal w-sm">' +
      '<div class="mw-modal-head"><h3 class="mw-modal-title">' + esc(title) + '</h3><button type="button" class="mw-modal-close" data-close-modal>×</button></div>' +
      '<div class="mw-modal-body">' +
        '<p style="margin:0;font-size:13px;line-height:1.6;color:#383c40">' + esc(desc) + '</p>' +
      '</div>' +
      '<div class="mw-modal-foot">' +
        '<button type="button" class="mw-btn" data-close-modal>取消</button>' +
        '<button type="button" class="mw-btn mw-btn-danger" id="confirmDeleteThreadBtn" data-thread-id="' + esc(th.id) + '" data-del-act="' + esc(act || 'delete') + '">' + (isLeave ? '确认退出' : '确认删除') + '</button>' +
      '</div>' +
    '</div>';
  }

  /* ==========================================================================
     核心业务动作（提交、动态版本返工、自动放行、统一离组移交、会话交互）
     ========================================================================== */
  function buildNextArtifactName(t) {
    var baseTitle = (t.title || '任务交付稿').replace(/[\\/:*?"<>|]/g, '').slice(0, 14);
    var existing = t.artifacts && t.artifacts[0];
    var verNum = 1;
    var ext = '.docx';
    var type = 'word';
    if (existing) {
      var vm = String(existing.version || 'v1').match(/v(\d+)/i);
      verNum = vm ? Number(vm[1]) + 1 : t.artifacts.length + 1;
      var em = existing.name.match(/(\.[a-z0-9]+)$/i);
      if (em) ext = em[1];
      type = existing.type || 'word';
      var stripped = existing.name.replace(/_v\d+(\.[a-z0-9]+)$/i, '').replace(/(\.[a-z0-9]+)$/i, '');
      if (stripped) baseTitle = stripped;
    }
    return {
      name: baseTitle + '_v' + verNum + ext,
      version: 'v' + verNum,
      type: type,
    };
  }

  function submitTaskResult(t, customSummary) {
    var proj = getProjectById(t.projectId);
    var needReview = t.executorType === 'expert' || !!t.humanNeedsReview;
    var gen = buildNextArtifactName(t);

    if (needReview) {
      t.status = 'review';
      t.isBlocked = false;
      t.blockReason = '';
      t.updatedAt = '刚刚';
      var artId = 'a-' + (++nextId);
      var asId = 'as-' + (++nextId);
      t.artifacts.unshift({ id: artId, name: gen.name, version: gen.version, type: gen.type, size: '1.3 MB', updatedAt: nowTime() });
      state.assets.unshift({
        id: asId,
        projectId: t.projectId,
        folder: '任务交付',
        name: gen.name,
        type: gen.type,
        size: '1.3 MB',
        updater: t.executorType === 'expert' ? expertDisplayName(getExpert(t.executorId)) : currentUser().name,
        updatedAt: nowTime(),
        sourceTaskId: t.id,
        previewData: {
          outline: ['交付摘要', '核心结论'],
          sections: [
            { title: t.title + '（' + gen.version + '）', body: customSummary || '已完成本阶段交付内容并自动归档至项目资产库，请负责人验收确认。' },
            { title: '后续衔接', body: '验收通过后将自动通知并启动后续关联任务。' },
          ],
        },
      });
      t.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: '已提交《' + gen.name + '》并自动归档至项目资产，进入「待验收」。' });
      addActivity(proj.id, currentUser().name, '提交了任务 #' + t.id + ' 交付稿，进入待验收', { chip: '#' + t.id, targetTaskId: t.id, relatedUserIds: [state.currentUserId, t.ownerId] });
      showToast('已提交并自动归档至项目资产，等待负责人验收');
    } else {
      t.status = 'done';
      t.isBlocked = false;
      t.blockReason = '';
      t.updatedAt = '刚刚';
      t.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 已提交完成。' });
      addActivity(proj.id, currentUser().name, '完成了任务 #' + t.id, { chip: '#' + t.id, targetTaskId: t.id, relatedUserIds: [state.currentUserId, t.ownerId] });
      unlockDownstream(t);
      showToast('任务已完成');
    }
  }

  function unlockDownstream(upTask) {
    state.tasks.forEach(function (dt) {
      if (dt.upstreamId === upTask.id && dt.status === 'todo' && dt.gateState === 'waiting') {
        dt.gateState = 'unlocked';
        dt.status = 'doing';
        dt.updatedAt = '刚刚';
        dt.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: '前置任务 #' + upTask.id + ' 已验收通过，本任务已自动启动。' });
        addActivity(dt.projectId, '系统', '前置 #' + upTask.id + ' 已通过，自动启动 #' + dt.id, { actorId: null, chip: '#' + dt.id, targetTaskId: dt.id, relatedUserIds: [dt.ownerId] });
      }
    });
  }

  function toggleHostStatus(hostId) {
    var h = getHost(hostId);
    if (!h) return;
    h.status = h.status === 'online' ? 'offline' : 'online';
    state.tasks.forEach(function (t) {
      if (t.executorType !== 'expert' || t.status === 'done' || t.status === 'canceled') return;
      var ex = getExpert(t.executorId);
      if (!expertUsesHost(ex, hostId)) return;
      if (h.status === 'offline' && t.status === 'doing') {
        t.isBlocked = true;
        t.blockReason = h.name + ' 已离线，任务暂停等待恢复或改派';
        t.updatedAt = '刚刚';
        t.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: h.name + ' 已离线，任务已暂停并标记阻塞，不会擅自切换至云端。' });
        addActivity(t.projectId, '系统', h.name + ' 离线，任务 #' + t.id + ' 已暂停', { actorId: null, chip: '#' + t.id, targetTaskId: t.id, relatedUserIds: [t.ownerId, h.ownerId] });
      } else if (h.status === 'online' && t.isBlocked && t.blockReason && t.blockReason.indexOf('离线') !== -1) {
        t.isBlocked = false;
        t.blockReason = '';
        t.updatedAt = '刚刚';
        t.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: h.name + ' 已恢复在线，任务恢复执行。' });
      }
    });
    showToast(h.name + (h.status === 'offline' ? ' 已离线，关联任务已标阻塞' : ' 已恢复在线'), h.status === 'offline');
    renderAll();
  }

  /* 统一离组 / 移除成员 / 退出项目处理（彻底消除阻塞死锁与设备残留） */
  function removeMemberFromProject(proj, ruid, operatorName) {
    if (!proj) return;
    var leftUser = getUser(ruid);
    var ownerMem = proj.members.find(function (m) { return m.role === 'owner'; });
    var fallbackOwnerId = ownerMem ? ownerMem.userId : 'u-chen';
    var fallbackOwnerName = getUser(fallbackOwnerId).name;

    proj.members = proj.members.filter(function (m) { return m.userId !== ruid; });

    // 解绑该成员在此项目中的未完结任务（覆盖负责人与执行者/其私有专家）
    var affectedIds = [];
    state.tasks.forEach(function (t) {
      if (t.projectId !== proj.id || t.status === 'done' || t.status === 'canceled') return;
      var ex = t.executorType === 'expert' ? getExpert(t.executorId) : null;
      var isOwnerLeft = t.ownerId === ruid;
      var isExecLeft = (t.executorType === 'human' && t.executorId === ruid) || (ex && ex.ownerId === ruid);
      if (isOwnerLeft || isExecLeft) {
        if (isOwnerLeft) t.ownerId = fallbackOwnerId;
        t.isBlocked = true;
        t.blockReason = leftUser.name + ' 已离开项目，本机目录已解绑，请改派执行者';
        t.updatedAt = '刚刚';
        t.comments.push({
          id: 'c-' + (++nextId),
          author: '系统',
          isSystem: true,
          time: nowTime(),
          text: leftUser.name + ' 已离开项目，本机目录自动解绑，未完结任务已移交 ' + fallbackOwnerName + '，请在顶部「执行者」处改派接力。',
        });
        affectedIds.push('#' + t.id);
      }
    });

    addActivity(
      proj.id,
      operatorName || '系统',
      leftUser.name + ' 已离开项目，本机已解绑' + (affectedIds.length ? '，未完结任务 ' + affectedIds.join('、') + ' 已移交 ' + fallbackOwnerName : ''),
      { actorId: null, chip: affectedIds[0] || '', targetTaskId: affectedIds[0] ? affectedIds[0].slice(1) : null, relatedUserIds: [fallbackOwnerId, ruid] }
    );
    ensureActiveProjectAccess();
  }

  function handleChatSend(customKey) {
    var proj = getProject(state.activeProjectId);
    var active = state.threads.find(function (th) { return th.id === state.activeThreadId; });
    if (!active || !proj) return;
    var input = document.getElementById('chatInput');
    var me = currentUser();
    var myExperts = state.experts.filter(function (e) { return e.ownerId === me.id; });
    var otherMember = proj.members.find(function (m) { return m.userId !== me.id; });
    var otherUser = otherMember ? getUser(otherMember.userId) : getUser('u-lin');

    var text = '';
    if (customKey === 'progress') text = '查看当前项目进展';
    else if (customKey === 'split') text = '帮我新建一个发布会预演检查任务';
    else if (customKey === 'pull') text = '@' + otherUser.name + ' 一起核对竞品价格';
    else if (customKey === 'my-expert' && myExperts[0]) text = '@' + myExperts[0].baseName + ' 拟定 3 条发布会主标题';
    else text = (input ? input.value : '').trim();

    if (!text) return;
    if (input) input.value = '';
    ensureChatStateMaps();
    delete state.draftByThread[active.id];
    chatMentionOpen = false;
    chatCompMenu = null;

    var sentMentionAll = text.indexOf('@所有人') !== -1;
    var sentMentions = [];
    proj.members.forEach(function (m) {
      if (m.userId === me.id) return;
      var u = getUser(m.userId);
      if (u && text.indexOf('@' + u.name) !== -1) sentMentions.push(u.id);
    });
    var sentMsgId = 'm-' + (++nextId);
    active.messages.push({
      id: sentMsgId,
      sender: me.name,
      senderId: me.id,
      time: nowTime(),
      text: text,
      mentions: sentMentions,
      mentionAll: sentMentionAll,
    });
    if (active.kind === 'group' || active.kind === 'small_group') {
      (active.members || []).forEach(function (rId) {
        if (rId !== me.id) addUnreadMsgId(active.id, sentMsgId, rId);
      });
    }
    chatPendingScroll = { kind: 'bottom' };

    if (active.kind === 'assistant') {
      if (text.indexOf('进展') !== -1 || text.indexOf('进度') !== -1) {
        var list = state.tasks.filter(function (t) { return t.projectId === proj.id && t.status !== 'canceled'; });
        var doneCnt = list.filter(function (t) { return t.status === 'done'; }).length;
        var revCnt = list.filter(function (t) { return t.status === 'review'; }).length;
        var blkCnt = list.filter(function (t) { return t.isBlocked && t.status !== 'done'; }).length;
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: '项目助手',
          senderKind: 'assistant',
          time: nowTime(),
          text: '「' + proj.name + '」当前共 ' + list.length + ' 项任务：已完成 ' + doneCnt + ' 项，待验收 ' + revCnt + ' 项，阻塞 ' + blkCnt + ' 项。\n建议优先处理待验收与已阻塞任务，确保下游按期放行。',
        });
      } else if (text.indexOf('移出') !== -1 || text.indexOf('根目录') !== -1) {
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: '系统提示',
          senderKind: 'system',
          isDanger: true,
          time: nowTime(),
          text: '成员权限变更与本机根目录访问不能通过对话直接执行',
          detail: '请前往顶栏「邀请」管理成员，并在设备设置中手动选择单个授权目录。',
        });
      } else if (text.indexOf('@' + otherUser.name) !== -1) {
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: '项目助手',
          senderKind: 'assistant',
          time: nowTime(),
          text: '已识别到你想邀请 ' + otherUser.name + ' 参与讨论，请先确认是否将当前对话升级为项目群聊：',
          card: { kind: 'upgrade-group', targetId: otherUser.id, targetName: otherUser.name, done: false },
        });
      } else if (text.indexOf('新建') !== -1 || text.indexOf('预演') !== -1 || text.indexOf('任务') !== -1) {
        var defaultExecType = myExperts[0] ? 'expert' : 'human';
        var defaultExecId = myExperts[0] ? myExperts[0].id : me.id;
        var defaultExecLabel = myExperts[0] ? expertDisplayName(myExperts[0]) : me.name;
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: '项目助手',
          senderKind: 'assistant',
          time: nowTime(),
          text: '已为你整理好新任务信息，确认后自动写入项目看板：',
          card: { kind: 'create-task', title: '发布会现场流程与设备预演', ownerId: me.id, execType: defaultExecType, execId: defaultExecId, execLabel: defaultExecLabel, done: false },
        });
      } else {
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: '项目助手',
          senderKind: 'assistant',
          time: nowTime(),
          text: '已记录你的想法。需要我帮你拆分成具体任务，或者输入 @ 拉同事一起讨论吗？',
        });
      }
    } else {
      // 项目群聊：严格校验 @ 专家归属权（仅本人可调用自己的专家）
      var matchedOtherEx = state.experts.find(function (ex) {
        return ex.ownerId !== me.id && (text.indexOf(expertDisplayName(ex)) !== -1 || (text.indexOf('@' + ex.baseName) !== -1 && !myExperts.some(function (m) { return m.baseName === ex.baseName; })));
      });
      var matchedMyEx = myExperts.find(function (ex) {
        return text.indexOf('@' + ex.baseName) !== -1 || text.indexOf(expertDisplayName(ex)) !== -1;
      });

      if (matchedOtherEx) {
        var ownerNm = getUser(matchedOtherEx.ownerId).name;
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: '系统提示',
          senderKind: 'system',
          isDanger: true,
          time: nowTime(),
          text: '无法调用「' + expertDisplayName(matchedOtherEx) + '」',
          detail: '该专家归属 ' + ownerNm + ' 本人使用。请 @' + ownerNm + ' 由本人调用，或在「专家工作区」启用你自己的专家。',
        });
      } else if (matchedMyEx) {
        active.messages.push({
          id: 'm-' + (++nextId),
          sender: expertDisplayName(matchedMyEx),
          senderKind: 'expert',
          expertAvatar: matchedMyEx.avatar,
          time: nowTime(),
          text: '已按项目卖点基线拟定 3 组发布会主标题备选：\n1. 不改日常习惯，团队协同一步到位\n2. 你的专属专家，现在和团队并肩作战\n3. 从一句话出发，到每一份结果自动沉淀',
          card: { kind: 'expert-answer', taskTitle: '发布会首屏主标题最终定稿', execId: matchedMyEx.id, converted: false },
        });
      }
    }

    renderAll();
    var box = document.getElementById('chatMessages');
    if (box) box.scrollTop = box.scrollHeight;
  }

  /* ==========================================================================
     全局事件委托
     ========================================================================== */
  document.addEventListener('click', function (ev) {
    var target = ev.target;

    // 空白点击关闭浮层
    if (accountPopoverOpen && !target.closest('.mw-account-footer')) {
      accountPopoverOpen = false;
      var pop = document.getElementById('accountPopover');
      if (pop) pop.classList.add('hidden');
    }
    if (memberPopoverOpen && !target.closest('#memberPopover') && !target.closest('#inviteTriggerBtn') && !target.closest('#memberAvatarTriggerBtn')) {
      memberPopoverOpen = false;
      renderPaneHeader();
    }
    if (tdMentionOpen && !target.closest('#tdComposerWrap')) {
      tdMentionOpen = false;
      renderModalIfOpen();
    }
    if (projCardMenuId && !target.closest('.mw-proj-dropdown') && !target.closest('[data-project-menu]')) {
      projCardMenuId = null;
      renderMainWorkspace();
    }
    if ((chatMentionOpen || chatCompMenu) && !target.closest('.mw-composer-wrap')) {
      chatMentionOpen = false;
      chatCompMenu = null;
      renderMainWorkspace();
    }
    if (expertDropdownKey && !target.closest('.mw-dd-wrap')) {
      expertDropdownKey = null;
      renderMainWorkspace();
    }
    if (threadCtxMenu && !target.closest('#threadContextMenu') && !target.closest('[data-open-thread-ctx]')) {
      closeThreadContextMenu();
    }

    // 右上角通知卡片交互（关闭 / 收起展开 / 切换声音 / 点击查看原文）
    if (target.closest('[data-toggle-notify-collapse]')) {
      ev.stopPropagation();
      stopNotifyAutoCollapse();
      notifyCollapsed = !notifyCollapsed;
      renderNotifyCards();
      return;
    }
    var closeNc = target.closest('[data-notify-close]');
    if (closeNc) {
      ev.stopPropagation();
      dismissNotifyCard(closeNc.getAttribute('data-notify-close'));
      return;
    }
    if (target.closest('[data-toggle-chat-sound]')) {
      ev.stopPropagation();
      ensureChatStateMaps();
      state.chatSoundEnabled = !state.chatSoundEnabled;
      if (state.chatSoundEnabled) playNotifyChime(false);
      renderNotifyCards();
      renderSidebar();
      showToast(state.chatSoundEnabled ? '已开启新消息提示音' : '已静音新消息提示音');
      return;
    }
    var openNc = target.closest('[data-notify-open]');
    if (openNc) {
      var cardObj = notifyCards.find(function (c) { return c.id === openNc.getAttribute('data-notify-open'); });
      if (cardObj) {
        dismissNotifyCard(cardObj.id);
        jumpToThreadMessage(cardObj.projectId, cardObj.threadId, cardObj.msgId);
      }
      return;
    }

    // 演示菜单：模拟群聊新消息 / @我+@所有人 / @所有人 / 申请后台桌面通知授权
    var demoChatBtn = target.closest('[data-demo-chat]');
    if (demoChatBtn) {
      var dType = demoChatBtn.getAttribute('data-demo-chat');
      accountPopoverOpen = false;
      renderSidebar();
      var uidNow = state.currentUserId;
      var curUserName = currentUser().name;
      var senderId = uidNow === 'u-lin' ? 'u-chen' : 'u-lin';
      // 优先选择非当前打开且非静音的群聊，确保随时能直观看到右上角站内通知卡片
      var candidate = state.threads.find(function (t) {
        return (t.kind === 'group' || t.kind === 'small_group')
          && t.id !== state.activeThreadId
          && t.members && t.members.indexOf(uidNow) !== -1
          && getThreadPref(t.id, uidNow).notifyMode === 'all'
          && !getThreadPref(t.id, uidNow).archived;
      }) || state.threads.find(function (t) {
        return (t.kind === 'group' || t.kind === 'small_group') && t.members && t.members.indexOf(uidNow) !== -1;
      });
      if (!candidate) return;
      if (dType === 'normal') {
        var samples = [
          '我把发布会暖场视频的字幕校对完了，稍后传到共享资料。',
          '官网首屏按钮的蓝白对比度又微调了一档，投屏更清晰。',
          '媒体签到表已经同步给会务组了，目前确认出席 24 家。',
        ];
        receiveIncomingGroupMessage({
          threadId: candidate.id,
          senderId: senderId,
          text: samples[nextId % samples.length],
        });
      } else if (dType === 'mention-me') {
        receiveIncomingGroupMessage({
          threadId: candidate.id,
          senderId: senderId,
          mentions: [uidNow],
          mentionAll: true,
          text: '@' + curUserName + ' @所有人 刚补充了竞品 B 最新阶梯报价，请确认是否直接写入最终发布会稿？',
        });
      } else if (dType === 'mention-all') {
        receiveIncomingGroupMessage({
          threadId: candidate.id,
          senderId: senderId,
          mentionAll: true,
          text: '@所有人 今晚 19:00 进行发布会全链路彩排，请提前 10 分钟进会议室。',
        });
      }
      return;
    }
    if (target.closest('#demoReqDesktopNotifBtn')) {
      accountPopoverOpen = false;
      renderSidebar();
      if (!('Notification' in window)) {
        showToast('当前浏览器不支持桌面系统通知，站内通知与未读标记仍正常可用', true);
      } else if (window.Notification.permission === 'granted') {
        showToast('已获得后台桌面通知授权：切到后台标签页时将发系统通知（与站内通知互斥不双弹）');
      } else {
        window.Notification.requestPermission().then(function (perm) {
          renderSidebar();
          showToast(perm === 'granted' ? '已授权后台桌面通知' : '未授予系统通知权限，将继续使用站内通知与未读标记', perm !== 'granted');
        });
      }
      return;
    }

    // 会话右键菜单 / 群聊更多(···) 菜单触发与动作
    var openCtxBtn = target.closest('[data-open-thread-ctx]');
    if (openCtxBtn) {
      ev.stopPropagation();
      var rect = openCtxBtn.getBoundingClientRect();
      openThreadContextMenu(openCtxBtn.getAttribute('data-open-thread-ctx'), rect.left - 160, rect.bottom + 4);
      return;
    }
    var ctxNotifyBtn = target.closest('[data-ctx-notify]');
    if (ctxNotifyBtn) {
      ev.stopPropagation();
      var nMode = ctxNotifyBtn.getAttribute('data-ctx-notify');
      var nThId = ctxNotifyBtn.getAttribute('data-ctx-thread');
      setThreadPref(nThId, { notifyMode: nMode });
      closeThreadContextMenu();
      renderAll();
      var modeTxt = nMode === 'all' ? '全部消息' : (nMode === 'mention_me' ? '仅 @我' : '免打扰');
      showToast('已将该群通知设为「' + modeTxt + '」（仅对当前账号生效）');
      return;
    }
    var ctxActBtn = target.closest('[data-ctx-act]');
    if (ctxActBtn) {
      ev.stopPropagation();
      var actName = ctxActBtn.getAttribute('data-ctx-act');
      var cThId = ctxActBtn.getAttribute('data-ctx-thread');
      var cTh = state.threads.find(function (t) { return t.id === cThId; });
      closeThreadContextMenu();
      if (!cTh) return;
      if (actName === 'toggle-pin') {
        var curPin = getThreadPref(cThId).pinned;
        setThreadPref(cThId, { pinned: !curPin });
        renderAll();
        showToast(!curPin ? '已置顶会话：' + cTh.name : '已取消置顶');
      } else if (actName === 'toggle-unread') {
        var stNow = getThreadUnreadStats(cTh);
        if (stNow.totalUnread > 0) {
          markThreadAllRead(cThId);
          showToast('已标为已读');
        } else {
          setThreadPref(cThId, { manualUnread: true });
          showToast('已标为未读');
        }
        renderAll();
      } else if (actName === 'toggle-archive') {
        var curArch = getThreadPref(cThId).archived;
        setThreadPref(cThId, { archived: !curArch });
        if (curArch && getVisibleThreads(getProject(state.activeProjectId), state.currentUserId).archived.length === 0) {
          state.archivedDrawerOpen = false;
        }
        renderAll();
        showToast(!curArch ? '已归档至顶部「归档会话」' : '已取消归档，移回主会话列表');
      } else if (actName === 'delete' || actName === 'leave') {
        openModal({ kind: 'confirm-delete-thread', threadId: cThId, act: actName });
      }
      return;
    }
    if (target.closest('#confirmDeleteThreadBtn')) {
      var delBtn = target.closest('#confirmDeleteThreadBtn');
      var delThId = delBtn.getAttribute('data-thread-id');
      var delAct = delBtn.getAttribute('data-del-act');
      var delTh = state.threads.find(function (t) { return t.id === delThId; });
      if (delTh) {
        if (delAct === 'leave' && delTh.kind === 'small_group') {
          delTh.members = (delTh.members || []).filter(function (mId) { return mId !== state.currentUserId; });
          delTh.sub = '小群 · ' + delTh.members.length + ' 人';
          markThreadAllRead(delThId, state.currentUserId);
          if (state.activeThreadId === delThId) state.activeThreadId = null;
          showToast('已退出小群「' + delTh.name + '」');
        } else {
          state.threads = state.threads.filter(function (t) { return t.id !== delThId; });
          Object.keys(state.unreadMsgIdsByUser || {}).forEach(function (uId) {
            if (state.unreadMsgIdsByUser[uId]) delete state.unreadMsgIdsByUser[uId][delThId];
          });
          notifyCards = notifyCards.filter(function (c) { return c.threadId !== delThId; });
          delete state.draftByThread[delThId];
          if (state.activeThreadId === delThId) state.activeThreadId = null;
          addActivity(delTh.projectId, currentUser().name, '删除了会话「' + delTh.name + '」');
          showToast('已删除会话「' + delTh.name + '」');
        }
      }
      closeModal();
      renderAll();
      return;
    }

    // 归档抽屉与置顶折叠开关
    if (target.closest('#openArchivedDrawerBtn')) {
      saveCurrentChatDraft();
      state.archivedDrawerOpen = true;
      renderAll();
      return;
    }
    if (target.closest('#closeArchivedDrawerBtn')) {
      saveCurrentChatDraft();
      state.archivedDrawerOpen = false;
      renderAll();
      return;
    }
    if (target.closest('#togglePinnedThreadsBtn') || target.closest('#expandPinnedThreadsBar')) {
      ensureChatStateMaps();
      state.pinnedCollapsedByUser[state.currentUserId] = !state.pinnedCollapsedByUser[state.currentUserId];
      renderAll();
      return;
    }

    // 点击列表中的 [有人@我] / [@所有人] 或群顶浮条「定位下一条 ↓」
    var jmpMen = target.closest('[data-jump-mention]') || target.closest('[data-jump-next-mention]');
    if (jmpMen) {
      ev.stopPropagation();
      var jKind = jmpMen.getAttribute('data-jump-mention') || jmpMen.getAttribute('data-jump-next-mention');
      var jThId = jmpMen.getAttribute('data-thread-id');
      var jTh = state.threads.find(function (t) { return t.id === jThId; });
      if (jTh) {
        var jStats = getThreadUnreadStats(jTh);
        var targetMsgId = jKind === 'me'
          ? (jStats.mentionMeIds[0] || jStats.mentionAllIds[0])
          : (jStats.mentionAllIds[0] || jStats.mentionMeIds[0]);
        jumpToThreadMessage(jTh.projectId, jTh.id, targetMsgId);
      }
      return;
    }
    var markReadBtn = target.closest('[data-mark-thread-read]');
    if (markReadBtn) {
      markThreadAllRead(markReadBtn.getAttribute('data-mark-thread-read'));
      renderAll();
      showToast('已标记当前群聊全部消息为已读');
      return;
    }
    if (target.closest('#scrollToLatestBtn')) {
      var ltThId = target.closest('#scrollToLatestBtn').getAttribute('data-thread-id');
      markThreadAllRead(ltThId);
      chatPendingScroll = { kind: 'bottom' };
      renderAll();
      return;
    }

    // 改动标注角标
    var annotPin = target.closest('[data-open-annot]');
    if (annotPin) {
      ev.stopPropagation();
      openAnnotPopover(annotPin.getAttribute('data-open-annot'));
      return;
    }

    // 账户菜单：标注开关 / 重置 / 演示触发
    if (target.closest('#popoverAnnotBtn')) {
      state.annotateMode = !state.annotateMode;
      accountPopoverOpen = false;
      syncAnnotClass();
      if (!state.annotateMode) closeAnnotPopover();
      renderAll();
      showToast(state.annotateMode ? '已开启原稿改动标注，点击角标查看对比' : '已切换为纯净客户端界面');
      return;
    }
    if (target.closest('#popoverResetBtn')) {
      resetAllData();
      return;
    }
    var demoHost = target.closest('[data-demo-toggle-host]');
    if (demoHost) {
      accountPopoverOpen = false;
      toggleHostStatus(demoHost.getAttribute('data-demo-toggle-host'));
      return;
    }
    if (target.closest('#demoSimulateLeaveBtn')) {
      accountPopoverOpen = false;
      var lp = getProjectById('p-launch');
      if (lp) {
        removeMemberFromProject(lp, 'u-su', '系统');
        renderAll();
        showToast('已模拟苏晚离组：本机已解绑，未完结任务移交陈浩');
      }
      return;
    }

    // 折叠/展开侧栏与工作空间
    if (target.closest('#toggleSidebarBtn')) {
      var collapsed = document.body.classList.toggle('sidebar-collapsed');
      var tb = document.getElementById('toggleSidebarBtn');
      if (tb) tb.title = collapsed ? '展开侧栏' : '收起侧栏';
      return;
    }
    if (target.closest('#toggleSpacesBtn')) {
      state.spacesCollapsed = !state.spacesCollapsed;
      renderSidebar();
      return;
    }
    if (target.closest('#sidebarSearchBtn')) {
      state.activeView = 'projects';
      renderAll();
      var sIn = document.getElementById('projectSearchInput');
      if (sIn) sIn.focus();
      return;
    }
    if (target.closest('#sidebarQuickCreateProjectBtn')) {
      openModal(initCreateProjectDraft(''));
      return;
    }

    // 底部账号菜单
    if (target.closest('#accountMenuTrigger')) {
      accountPopoverOpen = !accountPopoverOpen;
      renderSidebar();
      return;
    }
    var swUser = target.closest('[data-switch-user]');
    if (swUser) {
      switchCurrentUser(swUser.getAttribute('data-switch-user'));
      return;
    }

    // 一级导航
    var navBtn = target.closest('[data-nav-view]');
    if (navBtn) {
      if (navBtn.getAttribute('data-close-modal')) closeModal();
      state.activeView = navBtn.getAttribute('data-nav-view');
      memberPopoverOpen = false;
      clearToast();
      renderAll();
      return;
    }

    // 打开项目资产 / 项目卡更多菜单 / 重命名 / 删除 / 退出
    var openPA = target.closest('[data-open-project-assets]');
    if (openPA) {
      state.activeProjectId = openPA.getAttribute('data-open-project-assets');
      state.activeView = 'project';
      state.activeProjectTab = 'assets';
      clearToast();
      renderAll();
      return;
    }
    var projMenu = target.closest('[data-project-menu]');
    if (projMenu) {
      ev.stopPropagation();
      var pid = projMenu.getAttribute('data-project-menu');
      projCardMenuId = projCardMenuId === pid ? null : pid;
      renderMainWorkspace();
      return;
    }
    var projRen = target.closest('[data-proj-rename]');
    if (projRen) {
      ev.stopPropagation();
      openModal({ kind: 'rename-project', projectId: projRen.getAttribute('data-proj-rename') });
      return;
    }
    var projDel = target.closest('[data-proj-delete]');
    if (projDel) {
      ev.stopPropagation();
      openModal({ kind: 'confirm-project-act', projectId: projDel.getAttribute('data-proj-delete'), act: 'delete' });
      return;
    }
    var projLeave = target.closest('[data-proj-leave]');
    if (projLeave) {
      ev.stopPropagation();
      openModal({ kind: 'confirm-project-act', projectId: projLeave.getAttribute('data-proj-leave'), act: 'leave' });
      return;
    }
    if (target.closest('#confirmRenameProjBtn')) {
      var rpid = target.closest('#confirmRenameProjBtn').getAttribute('data-project-id');
      var rp = getProjectById(rpid);
      var nv = (document.getElementById('renameProjInput').value || '').trim();
      if (rp && nv) {
        rp.name = nv;
        closeModal();
        renderAll();
        showToast('已重命名为「' + nv + '」并同步工作空间');
      }
      return;
    }
    if (target.closest('#confirmProjActBtn')) {
      var btnPA = target.closest('#confirmProjActBtn');
      var apid = btnPA.getAttribute('data-project-id');
      var actType = btnPA.getAttribute('data-proj-act');
      var ap = getProjectById(apid);
      if (ap) {
        if (actType === 'delete') {
          state.projects = state.projects.filter(function (x) { return x.id !== apid; });
          showToast('已删除项目「' + ap.name + '」');
        } else {
          removeMemberFromProject(ap, state.currentUserId, currentUser().name);
          showToast('已退出项目「' + ap.name + '」，同步工作空间已隐藏');
        }
        closeModal();
        renderAll();
      }
      return;
    }
    var openProj = target.closest('[data-open-project]');
    if (openProj && !target.closest('[data-stop-prop]')) {
      saveCurrentChatDraft();
      state.activeProjectId = openProj.getAttribute('data-open-project');
      state.activeView = 'project';
      clearToast();
      renderAll();
      return;
    }

    // 从模板创建项目
    var fromTpl = target.closest('[data-create-from-template]');
    if (fromTpl) {
      openModal(initCreateProjectDraft(fromTpl.getAttribute('data-create-from-template')));
      return;
    }

    // 项目内 Tab 切换 / 右侧配置栏折叠
    var pTab = target.closest('[data-project-tab]');
    if (pTab) {
      var wasChat = isOnProjectChatPage();
      saveCurrentChatDraft();
      state.activeProjectTab = pTab.getAttribute('data-project-tab');
      state.selectedAssetIds = [];
      clearToast();
      renderAll();
      if (wasChat && !isOnProjectChatPage() && notifyCards.length) {
        notifyCollapsed = false;
        scheduleNotifyAutoCollapse(2000);
      }
      return;
    }
    if (target.closest('#toggleConfigRailBtn')) {
      var tabKey = state.activeProjectTab;
      state.configRailByTab[tabKey] = !state.configRailByTab[tabKey];
      renderAll();
      return;
    }

    // 顶栏成员头像叠放 / 邀请浮层与权限说明折叠
    if (target.closest('#inviteTriggerBtn') || target.closest('#memberAvatarTriggerBtn')) {
      clearToast();
      memberPopoverOpen = !memberPopoverOpen;
      renderPaneHeader();
      return;
    }
    if (target.closest('#toggleRoleGuideBtn')) {
      ev.stopPropagation();
      roleGuideOpen = !roleGuideOpen;
      renderPaneHeader();
      return;
    }
    if (target.closest('#copyInviteLinkBtn')) {
      memberPopoverOpen = false;
      renderPaneHeader();
      showToast('邀请链接已复制');
      return;
    }
    if (target.closest('#previewInviteH5Btn')) {
      openModal({ kind: 'invite-h5', projectId: state.activeProjectId, h5State: 'apply', reqRole: 'member' });
      return;
    }
    var h5RoleCard = target.closest('[data-h5-role]');
    if (h5RoleCard && modalState && modalState.kind === 'invite-h5') {
      modalState.reqRole = h5RoleCard.getAttribute('data-h5-role');
      renderModalIfOpen();
      return;
    }
    if (target.closest('#h5SubmitJoinBtn')) {
      modalState.h5State = 'pending';
      renderModalIfOpen();
      showToast('入项申请已提交，已通知项目管理员审批');
      return;
    }
    var rmMem = target.closest('[data-remove-member]');
    if (rmMem) {
      var ruid = rmMem.getAttribute('data-remove-member');
      var projM = getProject(state.activeProjectId);
      removeMemberFromProject(projM, ruid, currentUser().name);
      renderAll();
      showToast('已移出成员 ' + getUser(ruid).name + '，本机目录已解绑');
      return;
    }

    // 通用打开/关闭弹窗
    var openM = target.closest('[data-open-modal]');
    if (openM) {
      var mk = openM.getAttribute('data-open-modal');
      expertDropdownKey = null;
      if (mk === 'create-project') openModal(initCreateProjectDraft(''));
      else if (mk === 'create-squad') openModal(initSquadDraft(null));
      else if (mk === 'create-thread') openModal({ kind: 'create-thread', threadKind: 'group', threadName: '' });
      else openModal({ kind: mk });
      return;
    }
    if (target.closest('[data-close-modal]') || target.id === 'modalBackdrop') {
      closeModal();
      return;
    }

    // 新建项目弹窗内的胶囊移除 & 提交
    var npRmTool = target.closest('[data-np-rm-tool]');
    if (npRmTool && modalState && modalState.kind === 'create-project') {
      syncNewProjectDraftInputs();
      modalState.toolIds = modalState.toolIds.filter(function (x) { return x !== npRmTool.getAttribute('data-np-rm-tool'); });
      renderModalIfOpen();
      return;
    }
    var npRmEx = target.closest('[data-np-rm-expert]');
    if (npRmEx && modalState && modalState.kind === 'create-project') {
      syncNewProjectDraftInputs();
      modalState.expertTemplateIds = modalState.expertTemplateIds.filter(function (x) { return x !== npRmEx.getAttribute('data-np-rm-expert'); });
      renderModalIfOpen();
      return;
    }
    var npRmSk = target.closest('[data-np-rm-skill]');
    if (npRmSk && modalState && modalState.kind === 'create-project') {
      syncNewProjectDraftInputs();
      modalState.skillIds = modalState.skillIds.filter(function (x) { return x !== npRmSk.getAttribute('data-np-rm-skill'); });
      renderModalIfOpen();
      return;
    }
    if (target.closest('#submitNewProjectBtn')) {
      syncNewProjectDraftInputs();
      var pName = (modalState.name || '').trim();
      if (!pName) { showToast('请输入项目名称', true); return; }
      var newPid = 'p-' + (++nextId);
      state.projects.unshift({
        id: newPid,
        name: pName,
        icon: './assets/project/project' + ((state.projects.length % 5) + 1) + '.png',
        templateName: modalState.templateId ? (state.templates.find(function (x) { return x.id === modalState.templateId; }) || {}).name : '自定义',
        updatedAt: '刚刚',
        instruction: (modalState.instruction || '').trim(),
        cloudQuotaUsedGb: 0.1,
        cloudQuotaTotalGb: 20,
        aiBudgetUsed: 0,
        aiBudgetTotal: 100,
        toolIds: (modalState.toolIds || []).slice(),
        expertTemplateIds: (modalState.expertTemplateIds || []).slice(),
        skillIds: (modalState.skillIds || []).slice(),
        members: [{ userId: state.currentUserId, role: 'owner', joinedAt: '2026-12-16' }],
      });
      state.threads.push({
        id: 'th-' + (++nextId),
        projectId: newPid,
        kind: 'assistant',
        name: '项目助手',
        sub: '随时查进度、建任务',
        members: [state.currentUserId],
        messages: [{ id: 'm-' + (++nextId), sender: '项目助手', senderKind: 'assistant', time: nowTime(), text: '项目「' + pName + '」已创建，已同步生成同名工作空间。' }],
      });
      state.activeProjectId = newPid;
      state.activeView = 'project';
      state.activeProjectTab = 'tasks';
      closeModal();
      renderAll();
      showToast('已创建项目并同步工作空间');
      return;
    }

    // 任务视图切换 & 仅看阻塞开关
    var tmBtn = target.closest('[data-task-mode]');
    if (tmBtn) {
      state.taskViewMode = tmBtn.getAttribute('data-task-mode');
      renderAll();
      return;
    }
    if (target.closest('#toggleOnlyBlockedBtn')) {
      state.taskOnlyBlocked = !state.taskOnlyBlocked;
      renderAll();
      return;
    }

    // 新建任务提交
    if (target.closest('#submitNewTaskBtn')) {
      var tTitle = (document.getElementById('ntTitleInput').value || '').trim();
      if (!tTitle) { showToast('请输入任务标题', true); return; }
      var execVal = document.getElementById('ntExecSelect').value.split(':');
      var upId = document.getElementById('ntUpstreamSelect').value || null;
      var upTask = upId ? getTask(upId) : null;
      var gateWaiting = !!(upTask && upTask.status !== 'done');
      var needRev = execVal[0] === 'expert' ? true : !!document.getElementById('ntNeedReviewCb').checked;
      var nt = {
        id: 'T-' + (++nextId),
        projectId: state.activeProjectId,
        title: tTitle,
        status: 'todo',
        isBlocked: false,
        blockReason: '',
        priority: document.getElementById('ntPrioSelect').value,
        nodeKind: upId ? 'sub' : 'single',
        parentTitle: upTask ? upTask.title : '',
        ownerId: document.getElementById('ntOwnerSelect').value,
        executorType: execVal[0],
        executorId: execVal[1] || null,
        humanNeedsReview: needRev,
        upstreamId: upId,
        gateType: document.getElementById('ntGateTypeSelect').value || 'done',
        gateState: gateWaiting ? 'waiting' : 'unlocked',
        dueDate: document.getElementById('ntDueInput').value || '12-21',
        updatedAt: '刚刚',
        desc: (document.getElementById('ntDescInput').value || '').trim() || '新建项目任务。',
        pinnedDecisions: [],
        artifacts: [],
        comments: [{ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 创建了任务' + (upId ? '，前置依赖 #' + upId : '') + '。' }],
      };
      state.tasks.unshift(nt);
      addActivity(state.activeProjectId, currentUser().name, '创建了任务「' + tTitle + '」', { chip: '#' + nt.id, targetTaskId: nt.id, relatedUserIds: [state.currentUserId, nt.ownerId] });
      closeModal();
      renderAll();
      showToast('已创建任务 #' + nt.id);
      return;
    }

    // 看板快捷按钮
    var qClaim = target.closest('[data-quick-claim]');
    if (qClaim) {
      ev.stopPropagation();
      var ct = getTask(qClaim.getAttribute('data-quick-claim'));
      if (ct) {
        ct.executorType = 'human';
        ct.executorId = state.currentUserId;
        ct.status = 'doing';
        ct.updatedAt = '刚刚';
        ct.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 认领了本任务并开始执行。' });
        addActivity(ct.projectId, currentUser().name, '认领并开始了任务 #' + ct.id, { chip: '#' + ct.id, targetTaskId: ct.id, relatedUserIds: [state.currentUserId, ct.ownerId] });
        renderAll();
        showToast('已认领并开始执行');
      }
      return;
    }
    var qStart = target.closest('[data-quick-start]');
    if (qStart) {
      ev.stopPropagation();
      var st = getTask(qStart.getAttribute('data-quick-start'));
      if (st && canOperateTaskExecution(st)) {
        st.status = 'doing';
        st.updatedAt = '刚刚';
        renderAll();
        showToast('任务已开始执行');
      }
      return;
    }
    var qSub = target.closest('[data-quick-submit]');
    if (qSub) {
      ev.stopPropagation();
      var sbt = getTask(qSub.getAttribute('data-quick-submit'));
      if (sbt && canOperateTaskExecution(sbt)) {
        submitTaskResult(sbt);
        renderAll();
      }
      return;
    }

    // 打开任务详情
    var openT = target.closest('[data-open-task]');
    if (openT) {
      ev.stopPropagation();
      var tp = openT.getAttribute('data-task-project');
      if (tp && isProjectVisibleToUser(getProjectById(tp))) {
        state.activeProjectId = tp;
        state.activeView = 'project';
        state.activeProjectTab = 'tasks';
      }
      openModal({ kind: 'task-detail', taskId: openT.getAttribute('data-open-task') });
      renderSidebar();
      return;
    }

    // 任务详情：解除上游变更复核标
    var dismissStale = target.closest('[data-dismiss-stale]');
    if (dismissStale) {
      var stTask = getTask(dismissStale.getAttribute('data-dismiss-stale'));
      if (stTask) {
        stTask.gateState = 'unlocked';
        stTask.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 已确认复核上游变更，提醒已解除。' });
        addActivity(stTask.projectId, currentUser().name, '复核了任务 #' + stTask.id + ' 的上游更新', { chip: '#' + stTask.id, targetTaskId: stTask.id });
        renderAll();
        showToast('已确认复核，提醒已解除');
      }
      return;
    }

    // 任务详情 AI 工作间交互
    if (target.closest('#tdAiDraftBtn')) {
      var ci = document.getElementById('tdCommentInput');
      if (ci) {
        ci.value = '请补充竞品 B Q4 企业版阶梯价，并把“零切换成本与本地安全处理”放到对比表首行，修改后重新提交。';
        ci.focus();
      }
      showToast('已将退回意见填入左侧回复框');
      return;
    }
    if (target.closest('#tdAiSummaryBtn')) {
      var sumTid = target.closest('#tdAiSummaryBtn').getAttribute('data-task-id');
      var sumT = getTask(sumTid);
      if (sumT) {
        if (!state.taskAiChats[sumTid]) state.taskAiChats[sumTid] = [];
        state.taskAiChats[sumTid].push({
          fromUser: false,
          text: '要点汇总（#' + sumT.id + '）：\n· 当前状态：' + sumT.status + '，已沉淀交付物 ' + sumT.artifacts.length + ' 份\n· 核心要求：' + (sumT.pinnedDecisions[0] || sumT.desc.slice(0, 48)),
        });
        renderModalIfOpen();
      }
      return;
    }
    if (target.closest('#tdAiWriteDraftBtn')) {
      var wdTid = target.closest('#tdAiWriteDraftBtn').getAttribute('data-task-id');
      var wdT = getTask(wdTid);
      if (wdT) {
        if (!state.taskAiChats[wdTid]) state.taskAiChats[wdTid] = [];
        state.taskAiChats[wdTid].push({ fromUser: true, text: '结合项目资料起草本任务的交付初稿' });
        state.taskAiChats[wdTid].push({
          fromUser: false,
          text: '已结合项目卖点基线起草《' + wdT.title + '》核心内容框架：\n1. 场景定位与目标受众\n2. 关键交付清单与执行口径\n3. 发布会现场核对要点\n\n确认无误后可直接一键提交。',
          canSubmitDeliverable: true,
        });
        renderModalIfOpen();
      }
      return;
    }
    if (target.closest('#tdAiSendBtn')) {
      var sTid = target.closest('#tdAiSendBtn').getAttribute('data-task-id');
      var sIn = document.getElementById('tdAiInput');
      var sTxt = (sIn ? sIn.value : '').trim();
      var sT = getTask(sTid);
      if (sT && sTxt) {
        if (!state.taskAiChats[sTid]) state.taskAiChats[sTid] = [];
        state.taskAiChats[sTid].push({ fromUser: true, text: sTxt });
        state.taskAiChats[sTid].push({
          fromUser: false,
          text: '已结合「' + sT.title + '」上下文整理答复：建议优先对照项目置顶定稿逐条核对，如需直接输出交付稿，点击下方按钮即可提交。',
          canSubmitDeliverable: canOperateTaskExecution(sT) && sT.status === 'doing',
        });
        renderModalIfOpen();
      }
      return;
    }
    var aiSubDel = target.closest('[data-ai-submit-deliverable]');
    if (aiSubDel) {
      var delT = getTask(aiSubDel.getAttribute('data-ai-submit-deliverable'));
      if (delT && canOperateTaskExecution(delT)) {
        submitTaskResult(delT, '通过任务内个人 AI 工作间起草并一键提交。');
        renderAll();
      }
      return;
    }

    // 任务详情顶部动作（认领 / 启动 / 提交 / 验收 / 动态版本退回 / 重开 / 取消）
    var detAct = target.closest('[data-detail-act]');
    if (detAct) {
      var act = detAct.getAttribute('data-detail-act');
      var dt = getTask(detAct.getAttribute('data-task-id'));
      if (!dt) return;
      if (act === 'claim') {
        dt.executorType = 'human';
        dt.executorId = state.currentUserId;
        dt.status = 'doing';
        showToast('已认领并开始执行');
      } else if (act === 'start' && canOperateTaskExecution(dt)) {
        dt.status = 'doing';
        showToast('任务已开始执行');
      } else if (act === 'submit' && canOperateTaskExecution(dt)) {
        submitTaskResult(dt);
      } else if (act === 'approve' && dt.ownerId === state.currentUserId) {
        dt.status = 'done';
        dt.isBlocked = false;
        dt.blockReason = '';
        dt.gateState = 'unlocked';
        dt.updatedAt = '刚刚';
        dt.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 验收通过，已自动开启下游任务。' });
        addActivity(dt.projectId, currentUser().name, '验收通过了任务 #' + dt.id, { chip: '#' + dt.id, targetTaskId: dt.id });
        unlockDownstream(dt);
        showToast('验收通过，下游任务已自动开启');
      } else if (act === 'reject' && dt.ownerId === state.currentUserId) {
        var noteEl = document.getElementById('tdCommentInput');
        var note = (noteEl && noteEl.value.trim()) || '请按评论要求补充遗漏明细后重新提交。';
        dt.comments.push({ id: 'c-' + (++nextId), author: currentUser().name, authorId: state.currentUserId, isSystem: false, time: nowTime(), text: '退回修改：' + note });
        if (noteEl) noteEl.value = '';

        if (dt.executorType === 'expert') {
          // 专家任务：先进入进行中返工，再按当前任务动态递增版本号
          dt.status = 'doing';
          dt.updatedAt = '刚刚';
          var nextArt = buildNextArtifactName(dt);
          var exObj = getExpert(dt.executorId);
          var exName = expertDisplayName(exObj);
          dt.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: '已退回修改，' + exName + ' 正在按意见返工生成 ' + nextArt.version + '…' });
          renderAll();
          showToast('已退回修改，专家正在按意见返工…');
          var targetTaskRef = dt;
          setTimeout(function () {
            if (targetTaskRef.status !== 'doing') return;
            targetTaskRef.status = 'review';
            targetTaskRef.updatedAt = '刚刚';
            var asId = 'as-' + (++nextId);
            targetTaskRef.artifacts.unshift({ id: 'a-' + (++nextId), name: nextArt.name, version: nextArt.version, type: nextArt.type, size: '2.6 MB', updatedAt: nowTime() });
            state.assets.unshift({
              id: asId,
              projectId: targetTaskRef.projectId,
              folder: '任务交付',
              name: nextArt.name,
              type: nextArt.type,
              size: '2.6 MB',
              updater: exName,
              updatedAt: nowTime(),
              sourceTaskId: targetTaskRef.id,
              previewData: {
                outline: ['1. 本次修订说明', '2. 更新后核心内容'],
                sections: [
                  { title: '1. 本次修订说明（' + nextArt.version + '）', body: '已根据负责人退回意见「' + note + '」完成修订补充。' },
                  { title: '2. 更新后核心内容', body: '全部数据与口径已复核对齐，可直接用于后续阶段推进。' },
                ],
              },
            });
            targetTaskRef.comments.push({ id: 'c-' + (++nextId), author: exName, isAi: true, time: nowTime(), text: '已按修改意见返工完成，生成《' + nextArt.name + '》并同步项目资产，请再次验收。' });
            addActivity(targetTaskRef.projectId, exName, '提交了返工版本《' + nextArt.name + '》', { chip: nextArt.name, targetAssetId: asId, relatedUserIds: [targetTaskRef.ownerId, exObj ? exObj.ownerId : state.currentUserId] });
            renderAll();
            showToast('专家已生成 ' + nextArt.version + ' 并同步项目资产');
          }, 550);
          return;
        } else {
          // 真人任务：退回进行中，等待本人重新修改提交
          dt.status = 'doing';
          dt.updatedAt = '刚刚';
          addActivity(dt.projectId, currentUser().name, '退回了任务 #' + dt.id + ' 等待重新修改', { chip: '#' + dt.id, targetTaskId: dt.id, relatedUserIds: [dt.ownerId, dt.executorId] });
          showToast('已退回至「进行中」，等待执行人修改后重新提交');
        }
      } else if (act === 'reopen' && canReopenTask(dt, getProjectById(dt.projectId))) {
        dt.status = 'doing';
        dt.updatedAt = '刚刚';
        var affected = [];
        state.tasks.forEach(function (down) {
          if (down.upstreamId === dt.id && down.status !== 'canceled') {
            down.gateState = 'stale';
            affected.push('#' + down.id);
          }
        });
        dt.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 重新打开了本任务，下游 ' + (affected.join('、') || '无') + ' 已标记「上游已更新，请复核」。' });
        addActivity(dt.projectId, currentUser().name, '重新打开了任务 #' + dt.id, { chip: '#' + dt.id, targetTaskId: dt.id });
        showToast('已重新打开，下游已标「上游已更新，请复核」');
      } else if (act === 'cancel') {
        var hasDown = state.tasks.some(function (x) { return x.upstreamId === dt.id && x.status !== 'canceled'; });
        if (hasDown) {
          showToast('存在依赖此任务的下游节点，请先调整前置依赖后再取消', true);
          return;
        }
        dt.status = 'canceled';
        dt.isBlocked = false;
        dt.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 取消了本任务（保留操作记录）。' });
        addActivity(dt.projectId, currentUser().name, '取消了任务 #' + dt.id, { chip: '#' + dt.id, targetTaskId: dt.id });
        closeModal();
        showToast('任务已取消并保留记录');
      }
      renderAll();
      return;
    }

    // 新建项目会话弹窗交互
    var pickThKind = target.closest('[data-pick-thread-kind]');
    if (pickThKind && modalState && modalState.kind === 'create-thread') {
      var ntIn = document.getElementById('ntThreadNameInput');
      if (ntIn) modalState.threadName = ntIn.value;
      modalState.threadKind = pickThKind.getAttribute('data-pick-thread-kind');
      renderModalIfOpen();
      return;
    }
    if (target.closest('#submitNewThreadBtn') && modalState && modalState.kind === 'create-thread') {
      var projNt = getProject(state.activeProjectId);
      var ntInput = document.getElementById('ntThreadNameInput');
      var rawTitle = (ntInput ? ntInput.value : '').trim();
      var kindNt = modalState.threadKind || 'group';
      if (kindNt === 'group' && !rawTitle) {
        showToast('请输入项目群聊主题名称', true);
        return;
      }
      var newThId = 'th-' + (++nextId);
      if (kindNt === 'group') {
        state.threads.unshift({
          id: newThId,
          projectId: projNt.id,
          kind: 'group',
          creatorId: state.currentUserId,
          name: rawTitle,
          sub: '全员可见 · ' + projNt.members.length + ' 人',
          members: projNt.members.map(function (m) { return m.userId; }),
          messages: [
            {
              id: 'm-' + (++nextId),
              sender: '系统',
              senderKind: 'system',
              time: nowTime(),
              text: currentUser().name + ' 创建了项目公开群聊「' + rawTitle + '」，本项目全体成员可见并可参与讨论。',
            },
          ],
        });
        addActivity(projNt.id, currentUser().name, '新建了项目群聊「' + rawTitle + '」');
        state.activeThreadId = newThId;
        closeModal();
        renderAll();
        showToast('已新建项目公开群聊：' + rawTitle);
      } else if (kindNt === 'small_group') {
        var picked = Array.isArray(modalState.smallMemberIds)
          ? modalState.smallMemberIds.slice()
          : projNt.members.filter(function (m) { return m.userId !== state.currentUserId; }).slice(0, 2).map(function (m) { return m.userId; });
        if (picked.length === 0) {
          showToast('请至少选择 1 位小群成员', true);
          return;
        }
        var smallMembers = [state.currentUserId].concat(picked.filter(function (id) { return id !== state.currentUserId; }));
        var autoSmallTitle = smallMembers.map(function (id) { return getUser(id).name; }).join('、') + ' 的小群';
        var finalSmallTitle = rawTitle || autoSmallTitle;
        state.threads.unshift({
          id: newThId,
          projectId: projNt.id,
          kind: 'small_group',
          creatorId: state.currentUserId,
          name: finalSmallTitle,
          sub: '小群 · ' + smallMembers.length + ' 人',
          members: smallMembers,
          messages: [
            {
              id: 'm-' + (++nextId),
              sender: '系统',
              senderKind: 'system',
              time: nowTime(),
              text: currentUser().name + ' 创建了多人小群「' + finalSmallTitle + '」（仅群内 ' + smallMembers.length + ' 人可见）。',
            },
          ],
        });
        state.activeThreadId = newThId;
        closeModal();
        renderAll();
        showToast('已新建多人小群：' + finalSmallTitle);
      } else {
        var finalTitle = rawTitle || '项目助手';
        state.threads.unshift({
          id: newThId,
          projectId: projNt.id,
          kind: 'assistant',
          ownerId: state.currentUserId,
          name: finalTitle,
          sub: '查进度、拆任务、随时拉群',
          avatar: './assets/brand/ai-message-avatar.png',
          members: [state.currentUserId],
          messages: [
            {
              id: 'm-' + (++nextId),
              sender: '项目助手',
              senderKind: 'assistant',
              time: nowTime(),
              text: '你好，这是仅你本人可见的项目助手新对话。可以直接查进展、拆任务，或 @同事 转为项目公开群聊。',
            },
          ],
        });
        state.activeThreadId = newThId;
        closeModal();
        renderAll();
        showToast('已新建个人项目助手对话：' + finalTitle);
      }
      return;
    }

    // 任务详情评论区 @ 提及浮层
    if (target.closest('#tdMentionTriggerBtn')) {
      ev.stopPropagation();
      var tdVal = (document.getElementById('tdCommentInput') && document.getElementById('tdCommentInput').value) || '';
      tdMentionOpen = !tdMentionOpen;
      renderModalIfOpen();
      var tdIn1 = document.getElementById('tdCommentInput');
      if (tdIn1) { tdIn1.value = tdVal; tdIn1.focus(); }
      return;
    }
    var insTdM = target.closest('[data-insert-td-mention]');
    if (insTdM) {
      var tdTok = insTdM.getAttribute('data-insert-td-mention');
      var tdIn2 = document.getElementById('tdCommentInput');
      var curTdVal = tdIn2 ? tdIn2.value : '';
      if (curTdVal.endsWith('@') && tdTok.indexOf('@') === 0) curTdVal = curTdVal.slice(0, -1);
      var nextTdVal = curTdVal + tdTok;
      tdMentionOpen = false;
      renderModalIfOpen();
      var tdIn3 = document.getElementById('tdCommentInput');
      if (tdIn3) { tdIn3.value = nextTdVal; tdIn3.focus(); tdIn3.setSelectionRange(nextTdVal.length, nextTdVal.length); }
      return;
    }

    // 任务详情发送评论（支持 @我的专职专家 / @我的专家团 公开盖楼执行） / 采纳交付物 / 置顶定稿
    if (target.closest('#tdCommentSendBtn')) {
      var tid = target.closest('#tdCommentSendBtn').getAttribute('data-task-id');
      var tk = getTask(tid);
      var inp = document.getElementById('tdCommentInput');
      var txt = (inp ? inp.value : '').trim();
      if (tk && txt) {
        tdMentionOpen = false;
        tk.comments.push({ id: 'c-' + (++nextId), author: currentUser().name, authorId: state.currentUserId, time: nowTime(), text: txt });
        var meTd = currentUser();
        var myExList = state.experts.filter(function (e) { return e.ownerId === meTd.id; });
        var matchedOtherTd = state.experts.find(function (ex) {
          return ex.ownerId !== meTd.id && (txt.indexOf(expertDisplayName(ex)) !== -1 || (txt.indexOf('@' + ex.baseName) !== -1 && !myExList.some(function (m) { return m.baseName === ex.baseName; })));
        });
        var matchedMyTd = myExList.find(function (ex) {
          return txt.indexOf('@' + ex.baseName) !== -1 || txt.indexOf(expertDisplayName(ex)) !== -1;
        });

        if (matchedOtherTd) {
          var ownNm = getUser(matchedOtherTd.ownerId).name;
          tk.comments.push({
            id: 'c-' + (++nextId),
            author: '系统',
            isSystem: true,
            time: nowTime(),
            text: '无法直接调用「' + expertDisplayName(matchedOtherTd) + '」：该专家归属 ' + ownNm + ' 本人使用，请 @' + ownNm + ' 由本人调用。',
          });
        } else if (matchedMyTd) {
          var exAvail = getExpertAvailability(matchedMyTd);
          if (exAvail.status !== 'online') {
            var offNames = exAvail.offlineMembers.map(function (m) { return m.baseName; }).join('、');
            tk.comments.push({
              id: 'c-' + (++nextId),
              author: '系统',
              isSystem: true,
              time: nowTime(),
              text: '无法启动「' + matchedMyTd.baseName + '」：' + (matchedMyTd.isSquad ? '团内成员「' + offNames + '」' : '该专家') + '绑定的本机当前已离线（不擅自切换云端），请恢复本机连接或调整运行环境后再试。',
            });
          } else {
            var genArt = buildNextArtifactName(tk);
            var cIdEx = 'c-' + (++nextId);
            if (matchedMyTd.isSquad) {
              var rtSq = resolveSquadRuntime(matchedMyTd);
              var stepLines = rtSq.members.map(function (m, idx) {
                var rolePrefix = (rtSq.leader && m.id === rtSq.leader.id) ? '团长 · ' : ('成员 ' + idx + ' · ');
                var actionTxt = idx === 0
                  ? '拆解评论指令与任务定稿要求，分派核查维度'
                  : (idx === 1 ? '按要求修订对应内容并校验一致性' : '执行关键指标与口径交叉复核');
                return '[' + rolePrefix + m.baseName + ' / ' + m.engine + '] ' + actionTxt;
              });
              tk.comments.push({
                id: cIdEx,
                author: expertDisplayName(matchedMyTd),
                isAi: true,
                expertAvatar: matchedMyTd.avatar,
                badge: '多引擎专家团 · ' + rtSq.members.length + '位',
                time: nowTime(),
                text: '已由团长统筹完成本轮协同执行，汇总结果已整理成《' + genArt.name + '》，请确认是否采纳为本任务正式交付物：',
                steps: stepLines,
                artifactProposal: { name: genArt.name, version: genArt.version, type: genArt.type, adopted: false },
              });
            } else {
              tk.comments.push({
                id: cIdEx,
                author: expertDisplayName(matchedMyTd),
                isAi: true,
                expertAvatar: matchedMyTd.avatar,
                badge: matchedMyTd.engine,
                time: nowTime(),
                text: '已结合任务要求与评论指令执行完成，产出修订稿《' + genArt.name + '》，点击下方按钮即可采纳并自动归档至项目资产：',
                artifactProposal: { name: genArt.name, version: genArt.version, type: genArt.type, adopted: false },
              });
            }
            addActivity(tk.projectId, expertDisplayName(matchedMyTd), '在任务 #' + tk.id + ' 评论区响应执行并生成待采纳产出', { chip: '#' + tk.id, targetTaskId: tk.id });
          }
        }
        renderModalIfOpen();
      }
      return;
    }
    var adoptBtn = target.closest('[data-adopt-comment-art]');
    if (adoptBtn) {
      var atk = getTask(adoptBtn.getAttribute('data-task-id'));
      var acid = adoptBtn.getAttribute('data-adopt-comment-art');
      var acm = atk && atk.comments.find(function (x) { return x.id === acid; });
      if (atk && acm && acm.artifactProposal && !acm.artifactProposal.adopted) {
        acm.artifactProposal.adopted = true;
        var ap = acm.artifactProposal;
        var newArtId = 'a-' + (++nextId);
        var newAsId = 'as-' + (++nextId);
        atk.artifacts.unshift({ id: newArtId, name: ap.name, version: ap.version, type: ap.type, size: '1.3 MB', updatedAt: nowTime() });
        state.assets.unshift({
          id: newAsId,
          projectId: atk.projectId,
          folder: '任务交付',
          name: ap.name,
          type: ap.type,
          size: '1.3 MB',
          updater: acm.author,
          updatedAt: nowTime(),
          sourceTaskId: atk.id,
          previewData: {
            outline: ['1. 评论区指令响应摘要', '2. 修订内容与核验结论', '3. 后续建议'],
            sections: [
              { title: '1. 评论区指令响应摘要', body: '由 ' + acm.author + ' 在任务 #' + atk.id + ' 评论区直接执行生成，并经 ' + currentUser().name + ' 采纳为正式交付物。' },
              { title: '2. 修订内容与核验结论', body: '已按任务置顶定稿与评论要求补齐关键数据与口径，通过一致性检查。' },
              { title: '3. 后续建议', body: '建议负责人复核后点击验收通过，或继续在评论区补充迭代要求。' },
            ],
          },
        });
        var movedReview = false;
        if (atk.status === 'todo' || atk.status === 'doing') {
          atk.status = 'review';
          atk.isBlocked = false;
          atk.blockReason = '';
          movedReview = true;
        }
        atk.updatedAt = '刚刚';
        atk.comments.push({
          id: 'c-' + (++nextId),
          author: '系统',
          isSystem: true,
          time: nowTime(),
          text: currentUser().name + ' 已采纳《' + ap.name + '》为本任务交付物并自动归档至项目资产' + (movedReview ? '，任务已流转至「待验收」。' : (atk.status === 'done' ? '（本任务当前为已完成，如需重新验收可点顶部「重新打开」）。' : '。')),
        });
        addActivity(atk.projectId, currentUser().name, '采纳了任务 #' + atk.id + ' 的评论产出《' + ap.name + '》', { chip: ap.name, targetAssetId: newAsId });
        renderAll();
        showToast(movedReview ? '已采纳并归档资产，任务进入待验收' : '已采纳为交付物并自动归档至项目资产');
      }
      return;
    }
    var pinBtn = target.closest('[data-pin-comment]');
    if (pinBtn) {
      var ptk = getTask(pinBtn.getAttribute('data-task-id'));
      var cid = pinBtn.getAttribute('data-pin-comment');
      var cm = ptk && ptk.comments.find(function (x) { return x.id === cid; });
      if (ptk && cm) {
        ptk.pinnedDecisions.unshift(cm.text);
        renderModalIfOpen();
        showToast('已置顶为本任务定稿要求');
      }
      return;
    }

    // 任务流程 AI 建议 / 自定义输入预览 / 撤销 / 发布（按项目隔离）
    if (target.closest('#bpSuggestBtn') || target.closest('#bpAiSendBtn')) {
      var curP = getProject(state.activeProjectId);
      if (curP) {
        state.blueprintDraftByProj[curP.id] = true;
        renderAll();
        showToast('已生成流程调整预览，确认后生效');
      }
      return;
    }
    if (target.closest('#bpUndoBtn')) {
      var curPU = getProject(state.activeProjectId);
      if (curPU) {
        state.blueprintDraftByProj[curPU.id] = false;
        renderAll();
        showToast('已撤销本次调整');
      }
      return;
    }
    if (target.closest('#bpPublishBtn')) {
      var curPP = getProject(state.activeProjectId);
      if (curPP) {
        var sg = getProjectAiBlueprintSuggestion(curPP);
        state.blueprintPublishedByProj[curPP.id] = true;
        state.blueprintDraftByProj[curPP.id] = false;
        if (!getTask(sg.newId)) {
          var upT = getTask(sg.upstreamId);
          state.tasks.push({
            id: sg.newId,
            projectId: curPP.id,
            title: sg.title,
            status: 'todo',
            isBlocked: false,
            blockReason: '',
            priority: '高',
            nodeKind: 'sub',
            parentTitle: upT ? upT.title : '',
            ownerId: state.currentUserId,
            executorType: 'human',
            executorId: sg.executorId,
            humanNeedsReview: true,
            upstreamId: sg.upstreamId,
            gateType: 'done',
            gateState: upT && upT.status === 'done' ? 'unlocked' : 'waiting',
            dueDate: '12-19',
            updatedAt: '刚刚',
            desc: sg.desc,
            pinnedDecisions: [],
            artifacts: [],
            comments: [{ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: '已加入任务流程，等待 #' + sg.upstreamId + ' 完成后开启。' }],
          });
        }
        addActivity(curPP.id, currentUser().name, '发布流程调整：新增 #' + sg.newId + ' ' + sg.title, { chip: '#' + sg.newId, targetTaskId: sg.newId });
        renderAll();
        showToast('流程已发布生效并同步看板');
      }
      return;
    }

    // 待我处理筛选与动作
    var inbF = target.closest('[data-inbox-filter]');
    if (inbF) {
      state.inboxFilter = inbF.getAttribute('data-inbox-filter');
      renderAll();
      return;
    }
    var outAct = target.closest('[data-outbound-act]');
    if (outAct) {
      var oact = outAct.getAttribute('data-outbound-act');
      var oitem = state.inboxExtraItems.find(function (x) { return x.id === outAct.getAttribute('data-item-id'); });
      if (oitem) {
        oitem.status = 'done';
        var ot = getTask(oitem.taskId);
        if (ot) {
          if (oact === 'approve') {
            ot.status = 'done';
            ot.isBlocked = false;
            ot.blockReason = '';
            ot.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 已确认发送，28 封客户预告函已发出。' });
            addActivity(ot.projectId, currentUser().name, '确认并发送了重点客户预告函', { chip: '#' + ot.id, targetTaskId: ot.id });
            showToast('已确认发送，任务完成');
          } else if (oact === 'export') {
            ot.status = 'done';
            ot.isBlocked = false;
            ot.blockReason = '';
            showToast('已导出邮件草稿，可由本人手动发送');
          } else {
            ot.status = 'canceled';
            ot.isBlocked = false;
            ot.blockReason = '';
            showToast('已取消发送并保留记录');
          }
        }
        renderAll();
      }
      return;
    }
    var joinAct = target.closest('[data-join-act]');
    if (joinAct) {
      var jact = joinAct.getAttribute('data-join-act');
      var jitem = state.inboxExtraItems.find(function (x) { return x.id === joinAct.getAttribute('data-item-id'); });
      if (jitem) {
        jitem.status = 'done';
        if (jact === 'approve') {
          if (!state.users.some(function (u) { return u.id === 'u-zhou'; })) {
            state.users.push({ id: 'u-zhou', name: '周衡', title: '市场协作', color: 'is-slate' });
          }
          var jp = getProjectById(jitem.projectId);
          if (jp && !jp.members.some(function (m) { return m.userId === 'u-zhou'; })) {
            jp.members.push({ userId: 'u-zhou', role: 'member', joinedAt: '2026-12-16' });
          }
          addActivity(jitem.projectId, currentUser().name, '同意周衡加入项目', { chip: '成员加入', relatedUserIds: [state.currentUserId, 'u-zhou'] });
          showToast('已同意周衡加入项目，并已通知对方');
        } else {
          showToast('已拒绝入项申请');
        }
        renderAll();
      }
      return;
    }

    // 专家工作区页签切换
    var expTab = target.closest('[data-exp-tab]');
    if (expTab) {
      state.expertsSubTab = expTab.getAttribute('data-exp-tab');
      renderAll();
      return;
    }

    // 会话交互（切换会话 / @ 浮层 / 胶囊下拉 / 快捷词 / 发送 / 确认创建 / 拉群 / 转任务 / 同步定稿）
    var selTh = target.closest('[data-select-thread]');
    if (selTh) {
      saveCurrentChatDraft();
      var nextThId = selTh.getAttribute('data-select-thread');
      state.activeThreadId = nextThId;
      chatMentionOpen = false;
      chatCompMenu = null;
      var savedPos = state.scrollPosByThread && state.scrollPosByThread[nextThId];
      var targetThObj = state.threads.find(function (t) { return t.id === nextThId; });
      if (savedPos && !savedPos.atBottom) {
        // 切回上次定格的历史阅读位置，不强行拉到底部、也不清掉下方未读
        chatPendingScroll = { kind: 'preserve', top: savedPos.top };
        if (targetThObj) {
          var stRestore = getThreadUnreadStats(targetThObj);
          if (stRestore.totalUnread > 0) {
            chatBelowNewCountByThread[nextThId] = Math.max(chatBelowNewCountByThread[nextThId] || 0, stRestore.totalUnread);
          }
        }
      } else {
        chatPendingScroll = { kind: 'bottom' };
        if (targetThObj) {
          var stObj = getThreadUnreadStats(targetThObj);
          // 首次进入或上次停在底部且无未读 @ 时，切入底部自动已读；若有未读 @ 则保留给顶部定位条
          if (stObj.totalUnread > 0 && stObj.mentionMeIds.length === 0 && stObj.mentionAllIds.length === 0) {
            markThreadAllRead(nextThId);
          }
        }
      }
      renderAll();
      return;
    }
    if (target.closest('#chatMentionTriggerBtn') || target.closest('#chatAttachBtn')) {
      chatCompMenu = null;
      chatMentionOpen = !chatMentionOpen;
      renderMainWorkspace();
      return;
    }
    var compM = target.closest('[data-comp-menu]');
    if (compM) {
      var mk = compM.getAttribute('data-comp-menu');
      chatMentionOpen = false;
      chatCompMenu = chatCompMenu === mk ? null : mk;
      renderMainWorkspace();
      return;
    }
    var insMen = target.closest('[data-insert-mention]');
    if (insMen) {
      var insTxt = insMen.getAttribute('data-insert-mention');
      chatMentionOpen = false;
      renderMainWorkspace();
      var ciEl = document.getElementById('chatInput');
      if (ciEl) {
        ciEl.value = (ciEl.value || '') + insTxt;
        ciEl.focus();
      }
      return;
    }
    var disEx = target.closest('[data-disabled-expert]');
    if (disEx) {
      showToast('该专家归属 ' + disEx.getAttribute('data-owner-name') + ' 本人使用，可直接 @' + disEx.getAttribute('data-owner-name') + ' 协同', true);
      return;
    }
    var chatQ = target.closest('[data-chat-quick]');
    if (chatQ) {
      handleChatSend(chatQ.getAttribute('data-chat-quick'));
      return;
    }
    if (target.closest('#chatSendBtn')) {
      handleChatSend();
      return;
    }
    var cChatTask = target.closest('[data-confirm-chat-task]');
    if (cChatTask) {
      var mid = cChatTask.getAttribute('data-confirm-chat-task');
      var thC = state.threads.find(function (x) { return x.id === state.activeThreadId; });
      var msgC = thC && thC.messages.find(function (m) { return m.id === mid; });
      if (msgC && msgC.card && !msgC.card.done) {
        msgC.card.done = true;
        var nid = 'T-' + (++nextId);
        msgC.card.createdTaskId = nid;
        state.tasks.unshift({
          id: nid,
          projectId: state.activeProjectId,
          title: msgC.card.title,
          status: 'todo',
          isBlocked: false,
          blockReason: '',
          priority: '高',
          nodeKind: 'single',
          parentTitle: '',
          ownerId: msgC.card.ownerId,
          executorType: msgC.card.execType || 'human',
          executorId: msgC.card.execId || state.currentUserId,
          humanNeedsReview: msgC.card.execType === 'expert',
          upstreamId: null,
          gateType: 'done',
          gateState: 'unlocked',
          dueDate: '12-21',
          updatedAt: '刚刚',
          desc: '由项目助手对话直接拆分创建。',
          pinnedDecisions: [],
          artifacts: [],
          comments: [{ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: '由项目助手对话确认创建。' }],
        });
        addActivity(state.activeProjectId, currentUser().name, '通过项目助手新建任务 #' + nid, { chip: '#' + nid, targetTaskId: nid });
        renderAll();
        showToast('已创建任务 #' + nid + ' 并加入看板');
      }
      return;
    }
    var cUpGrp = target.closest('[data-confirm-upgrade-group]');
    if (cUpGrp) {
      var gmid = cUpGrp.getAttribute('data-confirm-upgrade-group');
      var thG = state.threads.find(function (x) { return x.id === state.activeThreadId; });
      var msgG = thG && thG.messages.find(function (m) { return m.id === gmid; });
      if (msgG && msgG.card && !msgG.card.done) {
        msgG.card.done = true;
        thG.kind = 'group';
        delete thG.ownerId;
        var prjUp = getProjectById(thG.projectId);
        var meNm = currentUser().name;
        var tgNm = msgG.card.targetName;
        thG.name = '竞品价格对齐群（' + meNm + '、' + tgNm + '）';
        thG.members = prjUp ? prjUp.members.map(function (m) { return m.userId; }) : thG.members;
        thG.sub = '全员可见 · ' + thG.members.length + ' 人';
        thG.messages.push({ id: 'm-' + (++nextId), sender: tgNm, senderId: msgG.card.targetId, time: nowTime(), text: '我进群了，刚看到了前面的记录，马上把最新明细发上来。' });
        renderAll();
        showToast('已原地升级为项目公开群聊（全员可见）');
      }
      return;
    }
    var convTask = target.closest('[data-convert-msg-task]');
    if (convTask) {
      var cmid = convTask.getAttribute('data-convert-msg-task');
      var thV = state.threads.find(function (x) { return x.id === state.activeThreadId; });
      var msgV = thV && thV.messages.find(function (m) { return m.id === cmid; });
      if (msgV && msgV.card && !msgV.card.converted) {
        msgV.card.converted = true;
        var tidV = 'T-' + (++nextId);
        msgV.card.createdTaskId = tidV;
        state.tasks.unshift({
          id: tidV,
          projectId: state.activeProjectId,
          title: msgV.card.taskTitle,
          status: 'todo',
          isBlocked: false,
          blockReason: '',
          priority: '高',
          nodeKind: 'single',
          parentTitle: '',
          ownerId: state.currentUserId,
          executorType: msgV.card.execId ? 'expert' : 'human',
          executorId: msgV.card.execId || state.currentUserId,
          humanNeedsReview: true,
          upstreamId: null,
          gateType: 'done',
          gateState: 'unlocked',
          dueDate: '12-20',
          updatedAt: '刚刚',
          desc: '立项摘要（来自群聊）：基于 3 组发布会主标题备选进一步细化官网与公众号版本。',
          pinnedDecisions: [],
          artifacts: [],
          comments: [{ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: '由群聊消息一键转为项目任务，已自动带入讨论摘要。' }],
        });
        addActivity(state.activeProjectId, currentUser().name, '将群聊讨论转为任务 #' + tidV, { chip: '#' + tidV, targetTaskId: tidV });
        renderAll();
        showToast('已转为任务 #' + tidV + ' 并带入讨论摘要');
      }
      return;
    }
    var syncDec = target.closest('[data-sync-decision-msg]');
    if (syncDec) {
      var sTask = getTask(syncDec.getAttribute('data-sync-task'));
      var sTh = state.threads.find(function (x) { return x.id === state.activeThreadId; });
      var sMsg = sTh && sTh.messages.find(function (m) { return m.id === syncDec.getAttribute('data-sync-decision-msg'); });
      if (sTask && sMsg) {
        sTask.pinnedDecisions.unshift('来自群聊定稿：' + sMsg.text);
        sTask.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 从群聊同步了置顶定稿要求。' });
        addActivity(sTask.projectId, currentUser().name, '将群聊拍板结论同步到任务 #' + sTask.id, { chip: '#' + sTask.id, targetTaskId: sTask.id });
        showToast('已同步到 #' + sTask.id + ' 并置顶定稿');
      }
      return;
    }

    // 资产页与预览交互
    var af = target.closest('[data-asset-folder]');
    if (af) {
      state.activeAssetFolder = af.getAttribute('data-asset-folder');
      renderAll();
      return;
    }
    var prevA = target.closest('[data-preview-asset]');
    if (prevA) {
      openModal({ kind: 'preview-asset', assetId: prevA.getAttribute('data-preview-asset'), outlineIdx: 0, sheetIdx: 0, outlineCollapsed: false });
      return;
    }
    var dlA = target.closest('[data-download-asset]');
    if (dlA) {
      var da = state.assets.find(function (x) { return x.id === dlA.getAttribute('data-download-asset'); });
      showToast('已开始下载《' + (da ? da.name : '文件') + '》');
      return;
    }
    var delA = target.closest('[data-delete-asset]');
    if (delA) {
      var delId = delA.getAttribute('data-delete-asset');
      var targetAsset = state.assets.find(function (x) { return x.id === delId; });
      state.assets = state.assets.filter(function (x) { return x.id !== delId; });
      state.selectedAssetIds = (state.selectedAssetIds || []).filter(function (x) { return x !== delId; });
      renderAll();
      showToast('已删除《' + (targetAsset ? targetAsset.name : '文件') + '》');
      return;
    }
    if (target.closest('#batchQuoteChatBtn')) {
      var names = (state.selectedAssetIds || []).map(function (id) {
        var found = state.assets.find(function (a) { return a.id === id; });
        return found ? '《' + found.name + '》' : '';
      }).filter(Boolean).join('、');
      state.selectedAssetIds = [];
      state.activeProjectTab = 'chat';
      renderAll();
      var ci2 = document.getElementById('chatInput');
      if (ci2) { ci2.value = '请结合 ' + names + ' 整理本阶段结论：'; ci2.focus(); }
      showToast('已引用到项目会话输入框');
      return;
    }
    if (target.closest('#batchDownloadBtn')) {
      var cntD = (state.selectedAssetIds || []).length;
      state.selectedAssetIds = [];
      renderAll();
      showToast('已打包下载 ' + cntD + ' 份项目文件');
      return;
    }
    if (target.closest('#batchClearBtn')) {
      state.selectedAssetIds = [];
      renderAll();
      return;
    }
    var swOut = target.closest('[data-switch-outline]');
    if (swOut) {
      modalState.outlineIdx = Number(swOut.getAttribute('data-switch-outline'));
      renderModalIfOpen();
      return;
    }
    if (target.closest('#toggleWordOutlineBtn') && modalState && modalState.kind === 'preview-asset') {
      modalState.outlineCollapsed = !modalState.outlineCollapsed;
      renderModalIfOpen();
      return;
    }
    var swSh = target.closest('[data-switch-sheet]');
    if (swSh) {
      modalState.sheetIdx = Number(swSh.getAttribute('data-switch-sheet'));
      renderModalIfOpen();
      return;
    }
    if (target.closest('#newFolderBtn')) {
      openModal({ kind: 'new-folder' });
      return;
    }
    if (target.closest('#confirmNewFolderBtn')) {
      var fn = (document.getElementById('newFolderNameInput').value || '').trim();
      if (!fn) { showToast('请输入文件夹名称', true); return; }
      if (!state.customFolders[state.activeProjectId]) state.customFolders[state.activeProjectId] = [];
      if (state.customFolders[state.activeProjectId].indexOf(fn) === -1) {
        state.customFolders[state.activeProjectId].push(fn);
      }
      state.activeAssetFolder = fn;
      closeModal();
      renderAll();
      showToast('已新建文件夹「' + fn + '」');
      return;
    }
    if (target.closest('#uploadAssetBtn')) {
      var targetFolder = state.activeAssetFolder === 'all' ? '共享资料' : state.activeAssetFolder;
      var newAsId = 'as-' + (++nextId);
      state.assets.unshift({
        id: newAsId,
        projectId: state.activeProjectId,
        folder: targetFolder,
        name: '发布会媒体名单_补充版.xlsx',
        type: 'excel',
        size: '320 KB',
        updater: currentUser().name,
        updatedAt: '刚刚',
        sourceTaskId: null,
        previewData: { sheets: [{ name: '媒体名单', columns: ['媒体', '记者', '联系状态'], rows: [['36氪', '王记者', '已确认'], ['极客公园', '李编辑', '待回执']] }] },
      });
      addActivity(state.activeProjectId, currentUser().name, '上传文件《发布会媒体名单_补充版.xlsx》', { chip: '发布会媒体名单_补充版.xlsx', targetAssetId: newAsId });
      renderAll();
      showToast('文件已上传至「' + targetFolder + '」');
      return;
    }

    // 动态二级 Tab
    var actTab = target.closest('[data-act-tab]');
    if (actTab) {
      state.activitySubTab = actTab.getAttribute('data-act-tab');
      renderAll();
      return;
    }

    // 配置弹窗与专家交互
    if (target.closest('#saveModalInstrBtn')) {
      var ta = document.getElementById('modalInstrTextarea');
      var projI = getProject(state.activeProjectId);
      if (ta && projI && isProjectAdmin(projI)) {
        projI.instruction = ta.value;
        addActivity(projI.id, currentUser().name, '更新了项目指令', { chip: '项目指令' });
        closeModal();
        renderAll();
        showToast('项目指令已保存');
      }
      return;
    }
    var openTA = target.closest('[data-open-tool-auth]');
    if (openTA) {
      chatCompMenu = null;
      openModal({ kind: 'tool-auth', toolId: openTA.getAttribute('data-open-tool-auth') });
      return;
    }
    if (target.closest('#confirmToolAuthBtn')) {
      var tlid = target.closest('#confirmToolAuthBtn').getAttribute('data-tool-id');
      var tl = getTool(tlid);
      if (tl) {
        tl.authByUser[state.currentUserId] = true;
        closeModal();
        renderAll();
        showToast('已完成个人授权：' + tl.name);
      }
      return;
    }
    var discT = target.closest('[data-disconnect-tool]');
    if (discT) {
      var dtl = getTool(discT.getAttribute('data-disconnect-tool'));
      if (dtl) {
        dtl.authByUser[state.currentUserId] = false;
        renderAll();
        showToast('已断开个人授权：' + dtl.name);
      }
      return;
    }
    var rmProjTool = target.closest('[data-proj-rm-tool]');
    if (rmProjTool) {
      var pt = getProject(state.activeProjectId);
      if (pt && isProjectAdmin(pt)) {
        pt.toolIds = (pt.toolIds || []).filter(function (x) { return x !== rmProjTool.getAttribute('data-proj-rm-tool'); });
        renderAll();
      }
      return;
    }
    var rmProjEx = target.closest('[data-proj-rm-expert]');
    if (rmProjEx) {
      var pe = getProject(state.activeProjectId);
      if (pe && isProjectAdmin(pe)) {
        pe.expertTemplateIds = (pe.expertTemplateIds || []).filter(function (x) { return x !== rmProjEx.getAttribute('data-proj-rm-expert'); });
        renderAll();
      }
      return;
    }
    var instTpl = target.closest('[data-instantiate-tpl]');
    if (instTpl) {
      var et = getExpertTemplate(instTpl.getAttribute('data-instantiate-tpl'));
      if (et) {
        state.experts.unshift({
          id: 'ex-' + (++nextId),
          baseName: et.name,
          avatar: et.avatar,
          ownerId: state.currentUserId,
          isSquad: false,
          engine: et.defaultEngine,
          engines: [et.defaultEngine],
          hostId: 'h-cloud',
          status: 'active',
          skills: et.skills.slice(),
          tools: et.tools.slice(),
          desc: et.desc,
        });
        renderAll();
        showToast('已启用到你的个人专家：' + et.name);
      }
      return;
    }
    var togSk = target.closest('[data-toggle-skill]');
    if (togSk) {
      var sid = togSk.getAttribute('data-toggle-skill');
      var prjS = getProject(state.activeProjectId);
      if (prjS && isProjectAdmin(prjS)) {
        if (!prjS.skillIds) prjS.skillIds = [];
        var ix = prjS.skillIds.indexOf(sid);
        if (ix === -1) prjS.skillIds.push(sid);
        else prjS.skillIds.splice(ix, 1);
        renderAll();
      }
      return;
    }
    // 打开新建/编辑专家团弹窗
    var editSqBtn = target.closest('[data-edit-squad]');
    if (editSqBtn) {
      expertDropdownKey = null;
      openModal(initSquadDraft(editSqBtn.getAttribute('data-edit-squad')));
      return;
    }

    // 专职专家卡片：引擎 / 运行环境下拉菜单（强联动目标端已纳管 Harness 状态）
    var ddTrig = target.closest('[data-toggle-expert-dd]');
    if (ddTrig) {
      ev.stopPropagation();
      var key = ddTrig.getAttribute('data-toggle-expert-dd');
      expertDropdownKey = expertDropdownKey === key ? null : key;
      renderMainWorkspace();
      return;
    }
    var gotoRt = target.closest('[data-goto-runtimes]');
    if (gotoRt) {
      expertDropdownKey = null;
      closeModal();
      state.activeView = 'experts';
      state.expertsSubTab = 'runtimes';
      renderAll();
      showToast('已直达「运行环境与引擎」管理页');
      return;
    }
    var quickSwEng = target.closest('[data-quick-switch-engine]');
    if (quickSwEng) {
      var exQ = getExpert(quickSwEng.getAttribute('data-quick-switch-engine'));
      var nextQEng = quickSwEng.getAttribute('data-engine-val');
      if (exQ && !exQ.isSquad && exQ.ownerId === state.currentUserId && nextQEng) {
        exQ.engine = nextQEng;
        exQ.engines = [nextQEng];
        renderAll();
        showToast(exQ.baseName + ' 已切换为目标端已就绪引擎：' + formatEngineDisplayName(nextQEng, getHost(exQ.hostId)));
      }
      return;
    }
    var selEng = target.closest('[data-select-engine]');
    if (selEng) {
      var exE = getExpert(selEng.getAttribute('data-select-engine'));
      var nextEng = selEng.getAttribute('data-engine-val');
      var curH = exE ? getHost(exE.hostId) : null;
      var hrEntry = curH ? getHarnessEntry(curH, nextEng) : null;
      if (exE && !exE.isSquad && exE.ownerId === state.currentUserId && hrEntry && hrEntry.state === 'ready') {
        exE.engine = hrEntry.engineKey;
        exE.engines = [hrEntry.engineKey];
        expertDropdownKey = null;
        renderAll();
        showToast(exE.baseName + ' 已切换引擎为 ' + hrEntry.displayName);
      }
      return;
    }
    var selHost = target.closest('[data-select-expert-host]');
    if (selHost) {
      var exH = getExpert(selHost.getAttribute('data-select-expert-host'));
      var nextHost = selHost.getAttribute('data-host-val');
      var hInfo = getHost(nextHost);
      if (exH && !exH.isSquad && exH.ownerId === state.currentUserId && hInfo && hInfo.status === 'online' && getAvailableHostsForUser(state.currentUserId).some(function (h) { return h.id === nextHost; })) {
        exH.hostId = nextHost;
        expertDropdownKey = null;
        var issueAfter = getExpertEngineIssue(exH);
        renderAll();
        if (issueAfter) {
          showToast('已切换至 ' + hInfo.name + '，当前引擎 ' + exH.engine + ' 待启用，请按卡片提示处理', true);
        } else {
          showToast(exH.baseName + ' 已切换运行环境为 ' + (hInfo.kind === 'cloud' ? '云端运行环境' : hInfo.name));
        }
      }
      return;
    }
    var togHost = target.closest('[data-toggle-host]');
    if (togHost) {
      var hid = togHost.getAttribute('data-toggle-host');
      var hObj = getHost(hid);
      if (hObj && hObj.ownerId === state.currentUserId) {
        toggleHostStatus(hid);
      }
      return;
    }

    // 运行环境与引擎纳管页交互：云端配额/BYOK、引擎启停、本机重扫、鉴权、安装、换目录、自定义 ACP
    var cloudAuthBtn = target.closest('[data-set-cloud-auth]');
    if (cloudAuthBtn) {
      var cEng = cloudAuthBtn.getAttribute('data-set-cloud-auth');
      var cMode = cloudAuthBtn.getAttribute('data-auth-mode');
      var cHost = getHost('h-cloud');
      var cHr = getHarnessEntry(cHost, cEng);
      if (cHr && cHr.supportsByok) {
        cHr.authMode = cMode;
        renderAll();
        showToast(cHr.displayName + ' 已切换为：' + (cMode === 'byok' ? '绑定本人账号 / API Key（云端加密仅本人可用）' : '平台统一配额'));
      }
      return;
    }
    var togHrBtn = target.closest('[data-toggle-harness]');
    if (togHrBtn) {
      var pairT = (togHrBtn.getAttribute('data-toggle-harness') || '').split(':');
      var tHost = getHost(pairT[0]);
      var tHr = getHarnessEntry(tHost, pairT[1]);
      if (tHost && tHr && (tHost.kind === 'cloud' || tHost.ownerId === state.currentUserId) && tHr.canToggle !== false) {
        tHr.state = tHr.state === 'ready' ? 'disabled' : 'ready';
        renderAll();
        showToast(tHost.name + ' · ' + tHr.displayName + (tHr.state === 'ready' ? ' 已启用，已在专家下拉实时解锁' : ' 已停用'));
      }
      return;
    }
    var authHrBtn = target.closest('[data-auth-harness]');
    if (authHrBtn) {
      var pairA = (authHrBtn.getAttribute('data-auth-harness') || '').split(':');
      var aHost = getHost(pairA[0]);
      var aHr = getHarnessEntry(aHost, pairA[1]);
      if (aHost && aHr && aHost.ownerId === state.currentUserId) {
        aHr.state = 'ready';
        aHr.authHint = '已完成本机登录鉴权，已就绪';
        renderAll();
        showToast(aHr.displayName + ' 已完成本机鉴权并切换为就绪，专家下拉已实时解锁！');
      }
      return;
    }
    var instHrBtn = target.closest('[data-install-harness]');
    if (instHrBtn) {
      var pairI = (instHrBtn.getAttribute('data-install-harness') || '').split(':');
      var iHost = getHost(pairI[0]);
      var iHr = getHarnessEntry(iHost, pairI[1]);
      if (iHost && iHr && iHost.ownerId === state.currentUserId) {
        iHr.state = 'ready';
        iHr.version = iHr.version || 'v0.9.4';
        iHr.detectPath = '/opt/homebrew/bin/' + iHr.engineKey.toLowerCase().replace(/\s+/g, '-');
        iHr.authHint = '已通过安装引导就绪，可在专家下拉选用';
        renderAll();
        showToast(iHr.displayName + ' 已在本机安装就绪，可在专职专家下拉选用！');
      }
      return;
    }
    var rescanBtn = target.closest('[data-rescan-host]');
    if (rescanBtn) {
      var rHid = rescanBtn.getAttribute('data-rescan-host');
      var rHost = getHost(rHid);
      if (rHost && rHost.ownerId === state.currentUserId && !scanningHostId) {
        scanningHostId = rHid;
        renderMainWorkspace();
        setTimeout(function () {
          scanningHostId = null;
          rHost.lastHeartbeat = '刚刚完成本机环境扫描';
          renderMainWorkspace();
          var rCnt = getHostReadyHarnesses(rHost).length;
          showToast('本机扫描完成：探测到 ' + getHostHarnesses(rHost).length + ' 个引擎，其中 ' + rCnt + ' 个已就绪');
        }, 550);
      }
      return;
    }
    var chDirBtn = target.closest('[data-change-mount-dir]');
    if (chDirBtn) {
      var dHid = chDirBtn.getAttribute('data-change-mount-dir');
      var dHost = getHost(dHid);
      if (dHost && dHost.ownerId === state.currentUserId) {
        var altDirs = [
          '/Users/' + (dHost.ownerId === 'u-chen' ? 'chenhao' : (dHost.ownerId === 'u-lin' ? 'linzhixia' : 'suwan')) + '/Work/发布会工作目录',
          '/Users/' + (dHost.ownerId === 'u-chen' ? 'chenhao' : (dHost.ownerId === 'u-lin' ? 'linzhixia' : 'suwan')) + '/Work/秋季新品交付目录',
        ];
        dHost.mountDir = dHost.mountDir === altDirs[0] ? altDirs[1] : altDirs[0];
        dHost.folderName = dHost.mountDir.split('/').pop();
        renderAll();
        showToast('已更新单目录授权为：' + dHost.mountDir);
      }
      return;
    }
    var fillAcp = target.closest('[data-fill-acp-preset]');
    if (fillAcp && modalState && modalState.kind === 'add-custom-acp') {
      var partsAcp = (fillAcp.getAttribute('data-fill-acp-preset') || '').split('|');
      modalState.acpName = partsAcp[0] || '';
      modalState.acpPath = partsAcp[1] || '';
      modalState.acpProto = partsAcp[2] || 'ACP 标准协议';
      renderModalIfOpen();
      return;
    }
    if (target.closest('#submitCustomAcpBtn')) {
      var acpName = (document.getElementById('acpNameInput').value || '').trim();
      var acpPath = (document.getElementById('acpPathInput').value || '').trim();
      var acpProto = (document.getElementById('acpProtoSelect').value || 'ACP 标准协议').trim();
      if (!acpName) { showToast('请输入自定义引擎名称', true); return; }
      if (!acpPath) { showToast('请输入本地命令路径', true); return; }
      var curLocalAcp = getUserCurrentLocalHost(state.currentUserId);
      if (!curLocalAcp) { showToast('未检测到当前本机设备', true); return; }
      if (!Array.isArray(curLocalAcp.harnesses)) curLocalAcp.harnesses = [];
      var existsAcp = getHarnessEntry(curLocalAcp, acpName);
      if (existsAcp) {
        existsAcp.state = 'ready';
        existsAcp.detectPath = acpPath;
        existsAcp.protocol = acpProto;
        existsAcp.authHint = '自定义 ACP 引擎已验证就绪';
      } else {
        curLocalAcp.harnesses.push({
          engineKey: acpName,
          displayName: acpName,
          version: 'v1.0.0',
          state: 'ready',
          source: 'custom_acp',
          protocol: acpProto,
          detectPath: acpPath,
          canToggle: true,
          authHint: acpProto + ' · 本地验证通过，已就绪',
        });
      }
      closeModal();
      renderAll();
      showToast('已接入自定义本地引擎：' + acpName + '，现可在专职专家下拉选用！');
      return;
    }
    if (target.closest('#aiDiagnoseRuntimesBtn')) {
      var cH = getHost('h-cloud');
      var lH = getUserCurrentLocalHost(state.currentUserId);
      var cReady = getHostReadyHarnesses(cH).length;
      var lReady = lH ? getHostReadyHarnesses(lH).length : 0;
      var lNeed = lH ? getHostHarnesses(lH).filter(function (x) { return x.state === 'needs_auth'; }).map(function (x) { return x.displayName; }) : [];
      expertAiDiagnosis =
        '<strong>环境诊断完成：</strong>' +
        '云端就绪 ' + cReady + '/' + getHostHarnesses(cH).length + ' 个引擎；' +
        (lH ? (esc(lH.name) + (lH.status === 'online' ? ' 在线（' + lReady + '/' + getHostHarnesses(lH).length + ' 就绪）' : ' 当前离线')) : '未绑定本机') +
        (lNeed.length ? '。检测到 <strong>' + esc(lNeed.join('、')) + '</strong> 待本机鉴权，建议前往一键完成。' : '。当前核心引擎状态良好。') +
        '<div style="margin-top:6px"><button type="button" class="mw-btn mw-btn-xs mw-btn-primary" data-goto-runtimes="' + esc(lH ? lH.id : 'h-cloud') + '">前往运行环境与引擎 →</button></div>';
      renderMainWorkspace();
      return;
    }

    // 专家工作区 AI 配置助手 & 新建专家/组建专家团提交
    if (target.closest('#aiQuickBuildSquadBtn')) {
      var singlesSq = getUserSingleExperts(state.currentUserId);
      if (singlesSq.length < 2) {
        showToast('组建专家团需要至少 2 位本人专职专家，请先新建专职专家', true);
        return;
      }
      var sqName = '发版护航专家团';
      var pick = singlesSq.slice(-2);
      if (!state.experts.some(function (e) { return e.ownerId === state.currentUserId && e.isSquad && e.baseName === sqName; })) {
        state.experts.push({
          id: 'ex-sq-' + (++nextId),
          baseName: sqName,
          avatar: './assets/experts/expert-5.png',
          ownerId: state.currentUserId,
          isSquad: true,
          leaderId: pick[0].id,
          memberIds: pick.map(function (m) { return m.id; }),
          status: 'active',
          desc: '由团长统筹研发改动与弱网质检，发版前完成交叉复核与汇总',
        });
      }
      state.expertsSubTab = 'mine';
      renderAll();
      showToast('已自动编组并保存：' + sqName);
      return;
    }
    if (target.closest('#aiQuickBuildExpertBtn') || target.closest('#expertAiSubmitBtn')) {
      var promptEl = document.getElementById('expertAiPrompt');
      var promptVal = (promptEl && promptEl.value.trim()) || '';
      var isQuick = !!target.closest('#aiQuickBuildExpertBtn');
      if (!isQuick && /(检查|诊断|状态|鉴权|扫描)/.test(promptVal)) {
        var cH2 = getHost('h-cloud');
        var lH2 = getUserCurrentLocalHost(state.currentUserId);
        var cReady2 = getHostReadyHarnesses(cH2).length;
        var lReady2 = lH2 ? getHostReadyHarnesses(lH2).length : 0;
        var lNeed2 = lH2 ? getHostHarnesses(lH2).filter(function (x) { return x.state === 'needs_auth'; }).map(function (x) { return x.displayName; }) : [];
        expertAiDiagnosis =
          '<strong>环境诊断回复：</strong>' +
          '云端已就绪 ' + cReady2 + '/' + getHostHarnesses(cH2).length + ' 个引擎；' +
          (lH2 ? (esc(lH2.name) + (lH2.status === 'online' ? ' 在线（' + lReady2 + '/' + getHostHarnesses(lH2).length + ' 就绪）' : ' 离线')) : '未绑定本机') +
          (lNeed2.length ? '。' + esc(lNeed2.join('、')) + ' 待本机登录鉴权。' : '。') +
          '<div style="margin-top:6px"><button type="button" class="mw-btn mw-btn-xs mw-btn-primary" data-goto-runtimes="' + esc(lH2 ? lH2.id : 'h-cloud') + '">前往运行环境与引擎 →</button></div>';
        if (promptEl) promptEl.value = '';
        renderMainWorkspace();
        return;
      }
      if (!isQuick && /(专家团|编组|小队)/.test(promptVal)) {
        var mySingles = getUserSingleExperts(state.currentUserId);
        if (mySingles.length < 2) {
          showToast('组建专家团需要至少 2 位本人专职专家', true);
          return;
        }
        var customSqName = promptVal.replace(/^帮我(组建|创建|配一个|新建)(一个)?/, '').slice(0, 12) || '自定义协作专家团';
        if (customSqName.indexOf('专家团') === -1) customSqName += '专家团';
        state.experts.push({
          id: 'ex-sq-' + (++nextId),
          baseName: customSqName,
          avatar: './assets/experts/expert-5.png',
          ownerId: state.currentUserId,
          isSquad: true,
          leaderId: mySingles[0].id,
          memberIds: mySingles.slice(0, Math.min(3, mySingles.length)).map(function (m) { return m.id; }),
          status: 'active',
          desc: '根据需求自动编组本人多位专职专家，由团长统一拆解分工与汇总交付',
        });
        if (promptEl) promptEl.value = '';
        state.expertsSubTab = 'mine';
        renderAll();
        showToast('已自动编组并保存：' + customSqName);
        return;
      }
      var baseName = isQuick || !promptVal ? '法务合规审稿专家' : promptVal.slice(0, 10);
      if (!state.experts.some(function (e) { return e.ownerId === state.currentUserId && !e.isSquad && e.baseName === baseName; })) {
        state.experts.unshift({
          id: 'ex-' + (++nextId),
          baseName: baseName,
          avatar: './assets/experts/expert-6.png',
          ownerId: state.currentUserId,
          isSquad: false,
          engine: 'Claude Code',
          engines: ['Claude Code'],
          hostId: 'h-cloud',
          status: 'active',
          skills: ['对外口径合规检查'],
          tools: ['t-doc'],
          desc: '自动核查对外宣传文案与客户材料的合规风险，提出修改建议',
        });
      }
      if (promptEl) promptEl.value = '';
      state.expertsSubTab = 'mine';
      renderAll();
      showToast('已自动配置并保存：' + baseName);
      return;
    }
    if (target.closest('#submitNewExpertBtn')) {
      var neName = (document.getElementById('neNameInput').value || '').trim();
      if (!neName) { showToast('请输入专家名称', true); return; }
      var neHost = document.getElementById('neHostSelect').value;
      // 严守本人在线设备边界
      var allowedHostObj = getAvailableHostsForUser(state.currentUserId).find(function (h) { return h.id === neHost && h.status === 'online'; });
      var allowedHost = allowedHostObj ? allowedHostObj.id : 'h-cloud';
      var neEng = document.getElementById('neEngineSelect').value;
      var targetH = getHost(allowedHost);
      var hrCheck = getHarnessEntry(targetH, neEng);
      if (!hrCheck || hrCheck.state !== 'ready') {
        showToast('所选引擎在目标运行端未就绪，请先启用或选择已就绪引擎', true);
        return;
      }
      state.experts.unshift({
        id: 'ex-' + (++nextId),
        baseName: neName,
        avatar: './assets/experts/expert-6.png',
        ownerId: state.currentUserId,
        isSquad: false,
        engine: hrCheck.engineKey,
        engines: [hrCheck.engineKey],
        hostId: allowedHost,
        status: 'active',
        skills: [],
        tools: ['t-doc'],
        desc: (document.getElementById('neDescInput').value || '').trim() || '专职专家',
      });
      closeModal();
      renderAll();
      showToast('已创建我的专家：' + neName + '（' + hrCheck.displayName + '）');
      return;
    }
    if (target.closest('#submitSquadBtn')) {
      syncSquadDraftInputs();
      var sqNm = (modalState.name || '').trim();
      if (!sqNm) { showToast('请输入专家团名称', true); return; }
      var validIds = (modalState.memberIds || []).filter(function (id) {
        var m = getExpert(id);
        return m && !m.isSquad && m.ownerId === state.currentUserId;
      });
      if (validIds.length < 2) { showToast('请至少选择 2 位本人专职专家组建专家团', true); return; }
      var lId = validIds.indexOf(modalState.leaderId) !== -1 ? modalState.leaderId : validIds[0];
      var sqDesc = (modalState.desc || '').trim() || '由团长拆解任务，协同多位专职专家分工执行并汇总交付';
      if (modalState.kind === 'edit-squad' && modalState.squadId) {
        var targetSq = getExpert(modalState.squadId);
        if (targetSq && targetSq.ownerId === state.currentUserId) {
          targetSq.baseName = sqNm;
          targetSq.desc = sqDesc;
          targetSq.memberIds = validIds;
          targetSq.leaderId = lId;
        }
        closeModal();
        renderAll();
        showToast('已更新专家团编组：' + sqNm);
      } else {
        state.experts.push({
          id: 'ex-sq-' + (++nextId),
          baseName: sqNm,
          avatar: './assets/experts/expert-5.png',
          ownerId: state.currentUserId,
          isSquad: true,
          leaderId: lId,
          memberIds: validIds,
          status: 'active',
          desc: sqDesc,
        });
        closeModal();
        state.expertsSubTab = 'mine';
        renderAll();
        showToast('已组建专家团：' + sqNm);
      }
      return;
    }
  });

  function syncNewProjectDraftInputs() {
    if (!modalState || modalState.kind !== 'create-project') return;
    var nIn = document.getElementById('npNameInput');
    var iIn = document.getElementById('npInstrInput');
    if (nIn) modalState.name = nIn.value;
    if (iIn) modalState.instruction = iIn.value;
  }

  function syncSquadDraftInputs() {
    if (!modalState || (modalState.kind !== 'create-squad' && modalState.kind !== 'edit-squad')) return;
    var nIn = document.getElementById('sqNameInput');
    var dIn = document.getElementById('sqDescInput');
    var lSel = document.getElementById('sqLeaderSelect');
    if (nIn) modalState.name = nIn.value;
    if (dIn) modalState.desc = dIn.value;
    if (lSel && lSel.value) modalState.leaderId = lSel.value;
  }

  // 输入与变更监听
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t.id === 'projectSearchInput') {
      state.projectSearch = t.value;
      renderMainWorkspace();
      var el = document.getElementById('projectSearchInput');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    } else if (t.id === 'taskSearchInput') {
      state.taskSearch = t.value;
      renderMainWorkspace();
      var el2 = document.getElementById('taskSearchInput');
      if (el2) { el2.focus(); el2.setSelectionRange(el2.value.length, el2.value.length); }
    } else if (t.id === 'assetSearchInput') {
      state.assetSearch = t.value;
      renderMainWorkspace();
      var el3 = document.getElementById('assetSearchInput');
      if (el3) { el3.focus(); el3.setSelectionRange(el3.value.length, el3.value.length); }
    } else if (t.id === 'modalInstrTextarea') {
      var cnt = document.getElementById('modalInstrCount');
      if (cnt) cnt.textContent = t.value.length + ' / 10000';
    } else if (t.id === 'chatInput') {
      // 键入 @ 自动弹出成员/专家/项目文件选择菜单
      if (t.value.endsWith('@')) {
        chatMentionOpen = true;
        chatCompMenu = null;
        var val = t.value;
        renderMainWorkspace();
        var ci = document.getElementById('chatInput');
        if (ci) { ci.value = val; ci.focus(); ci.setSelectionRange(val.length, val.length); }
      }
    } else if (t.id === 'tdCommentInput') {
      // 任务详情评论框键入 @ 自动弹出成员/我的专家/专家团/项目资产选择浮层
      if (t.value.endsWith('@')) {
        tdMentionOpen = true;
        var tval = t.value;
        renderModalIfOpen();
        var tdi = document.getElementById('tdCommentInput');
        if (tdi) { tdi.value = tval; tdi.focus(); tdi.setSelectionRange(tval.length, tval.length); }
      }
    }
  });

  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t.id === 'taskFilterSelect') {
      state.taskFilter = t.value;
      renderAll();
    } else if (t.id === 'assetTypeSelect') {
      state.assetTypeFilter = t.value;
      renderAll();
    } else if (t.id === 'selectAllAssetsCb') {
      var projA = getProject(state.activeProjectId);
      var visibleIds = state.assets.filter(function (a) {
        return a.projectId === projA.id
          && (state.activeAssetFolder === 'all' || a.folder === state.activeAssetFolder)
          && (state.assetTypeFilter === 'all' || a.type === state.assetTypeFilter);
      }).map(function (a) { return a.id; });
      state.selectedAssetIds = t.checked ? visibleIds : [];
      renderAll();
    } else if (t.hasAttribute('data-select-asset')) {
      var aid = t.getAttribute('data-select-asset');
      if (!state.selectedAssetIds) state.selectedAssetIds = [];
      if (t.checked && state.selectedAssetIds.indexOf(aid) === -1) state.selectedAssetIds.push(aid);
      else if (!t.checked) state.selectedAssetIds = state.selectedAssetIds.filter(function (x) { return x !== aid; });
      renderAll();
    } else if (t.id === 'npTemplateSelect' && modalState && modalState.kind === 'create-project') {
      modalState = initCreateProjectDraft(t.value);
      renderModalIfOpen();
    } else if (t.id === 'npAddToolSel' && t.value && modalState && modalState.kind === 'create-project') {
      syncNewProjectDraftInputs();
      if (modalState.toolIds.indexOf(t.value) === -1) modalState.toolIds.push(t.value);
      renderModalIfOpen();
    } else if (t.id === 'npAddExpertSel' && t.value && modalState && modalState.kind === 'create-project') {
      syncNewProjectDraftInputs();
      if (modalState.expertTemplateIds.indexOf(t.value) === -1) modalState.expertTemplateIds.push(t.value);
      renderModalIfOpen();
    } else if (t.id === 'npAddSkillSel' && t.value && modalState && modalState.kind === 'create-project') {
      syncNewProjectDraftInputs();
      if (modalState.skillIds.indexOf(t.value) === -1) modalState.skillIds.push(t.value);
      renderModalIfOpen();
    } else if (t.id === 'cfgAddToolSel' && t.value) {
      var pt = getProject(state.activeProjectId);
      if (pt && isProjectAdmin(pt)) {
        if (!pt.toolIds) pt.toolIds = [];
        if (pt.toolIds.indexOf(t.value) === -1) pt.toolIds.push(t.value);
        renderAll();
      }
    } else if (t.id === 'cfgAddExpertSel' && t.value) {
      var pe = getProject(state.activeProjectId);
      if (pe && isProjectAdmin(pe)) {
        if (!pe.expertTemplateIds) pe.expertTemplateIds = [];
        if (pe.expertTemplateIds.indexOf(t.value) === -1) pe.expertTemplateIds.push(t.value);
        renderAll();
      }
    } else if (t.hasAttribute('data-squad-pick-member') && modalState && (modalState.kind === 'create-squad' || modalState.kind === 'edit-squad')) {
      syncSquadDraftInputs();
      var mid = t.getAttribute('data-squad-pick-member');
      if (!Array.isArray(modalState.memberIds)) modalState.memberIds = [];
      if (t.checked && modalState.memberIds.indexOf(mid) === -1) modalState.memberIds.push(mid);
      else if (!t.checked) modalState.memberIds = modalState.memberIds.filter(function (x) { return x !== mid; });
      if (modalState.memberIds.indexOf(modalState.leaderId) === -1) modalState.leaderId = modalState.memberIds[0] || '';
      renderModalIfOpen();
    } else if (t.id === 'sqLeaderSelect' && modalState && (modalState.kind === 'create-squad' || modalState.kind === 'edit-squad')) {
      modalState.leaderId = t.value;
    } else if (t.id === 'neHostSelect' && modalState && modalState.kind === 'create-expert') {
      var nNameEl = document.getElementById('neNameInput');
      var nDescEl = document.getElementById('neDescInput');
      if (nNameEl) modalState.name = nNameEl.value;
      if (nDescEl) modalState.desc = nDescEl.value;
      modalState.hostId = t.value;
      modalState.engine = '';
      renderModalIfOpen();
    } else if (t.id === 'neEngineSelect' && modalState && modalState.kind === 'create-expert') {
      modalState.engine = t.value;
    } else if (t.id === 'ntExecSelect') {
      var isExp = t.value.indexOf('expert:') === 0;
      var cb = document.getElementById('ntNeedReviewCb');
      if (cb) {
        cb.checked = isExp;
        cb.disabled = isExp;
      }
    } else if (t.hasAttribute('data-reassign-owner')) {
      var roTask = getTask(t.getAttribute('data-reassign-owner'));
      if (roTask && t.value !== roTask.ownerId) {
        var oldNm = getUser(roTask.ownerId).name;
        roTask.ownerId = t.value;
        roTask.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 将负责人由 ' + oldNm + ' 改派为 ' + getUser(t.value).name + '。' });
        addActivity(roTask.projectId, currentUser().name, '将 #' + roTask.id + ' 负责人改派为 ' + getUser(t.value).name, { chip: '#' + roTask.id, targetTaskId: roTask.id, relatedUserIds: [state.currentUserId, t.value] });
        renderAll();
        showToast('负责人已改派为 ' + getUser(t.value).name);
      }
    } else if (t.hasAttribute('data-reassign-executor')) {
      var reTask = getTask(t.getAttribute('data-reassign-executor'));
      if (reTask) {
        var parts = t.value.split(':');
        reTask.executorType = parts[0];
        reTask.executorId = parts[1] || null;
        if (parts[0] === 'expert') reTask.humanNeedsReview = true;
        var newExecLabel = parts[0] === 'unassigned' ? '待认领' : (parts[0] === 'expert' ? expertDisplayName(getExpert(parts[1])) : getUser(parts[1]).name);
        if (reTask.isBlocked && reTask.blockReason && (reTask.blockReason.indexOf('离组') !== -1 || reTask.blockReason.indexOf('离线') !== -1 || reTask.blockReason.indexOf('离开') !== -1)) {
          reTask.isBlocked = false;
          reTask.blockReason = '';
          if (reTask.status === 'todo') reTask.status = 'doing';
        }
        reTask.comments.push({ id: 'c-' + (++nextId), author: '系统', isSystem: true, time: nowTime(), text: currentUser().name + ' 将执行者改派为 ' + newExecLabel + '，任务已恢复正常推进。' });
        addActivity(reTask.projectId, currentUser().name, '将 #' + reTask.id + ' 执行者改派为 ' + newExecLabel, { chip: '#' + reTask.id, targetTaskId: reTask.id });
        renderAll();
        showToast('执行者已改派为 ' + newExecLabel);
      }
    } else if (t.hasAttribute('data-toggle-need-review')) {
      var nrTask = getTask(t.getAttribute('data-toggle-need-review'));
      if (nrTask && nrTask.executorType === 'human') {
        nrTask.humanNeedsReview = !!t.checked;
        renderAll();
        showToast(nrTask.humanNeedsReview ? '已开启：提交后需负责人验收' : '已关闭：提交即完成');
      }
    } else if (t.hasAttribute('data-small-pick-member') && modalState && modalState.kind === 'create-thread') {
      var ntInS = document.getElementById('ntThreadNameInput');
      if (ntInS) modalState.threadName = ntInS.value;
      var projS = getProject(state.activeProjectId);
      if (!Array.isArray(modalState.smallMemberIds)) {
        modalState.smallMemberIds = projS ? projS.members.filter(function (m) { return m.userId !== state.currentUserId; }).slice(0, 2).map(function (m) { return m.userId; }) : [];
      }
      var smUid = t.getAttribute('data-small-pick-member');
      if (t.checked && modalState.smallMemberIds.indexOf(smUid) === -1) modalState.smallMemberIds.push(smUid);
      else if (!t.checked) modalState.smallMemberIds = modalState.smallMemberIds.filter(function (x) { return x !== smUid; });
      renderModalIfOpen();
    } else if (t.hasAttribute('data-change-member-role')) {
      var muid = t.getAttribute('data-change-member-role');
      var prj = getProject(state.activeProjectId);
      var mem = prj && prj.members.find(function (m) { return m.userId === muid; });
      if (mem) {
        mem.role = t.value;
        showToast('已更新 ' + getUser(muid).name + ' 的项目角色');
      }
    }
  });

  // 右键点击会话列表项直接弹出类微信快捷菜单
  document.addEventListener('contextmenu', function (ev) {
    var row = ev.target && ev.target.closest('[data-select-thread]');
    if (!row) return;
    ev.preventDefault();
    openThreadContextMenu(row.getAttribute('data-select-thread'), ev.clientX, ev.clientY);
  });

  // 实时保存当前会话输入草稿（切群/跳转返回均无损保留）
  document.addEventListener('input', function (ev) {
    if (ev.target && ev.target.id === 'chatInput' && state.activeThreadId) {
      ensureChatStateMaps();
      var val = ev.target.value || '';
      if (val) state.draftByThread[state.activeThreadId] = val;
      else delete state.draftByThread[state.activeThreadId];
      persistState();
    }
  });

  // 监听群消息滚动位置：实时定格每个会话的阅读进度，滑到底部自动清除「下方有 N 条新消息」胶囊
  document.addEventListener('scroll', function (ev) {
    var box = ev.target;
    if (!box || box.id !== 'chatMessages' || !state.activeThreadId) return;
    ensureChatStateMaps();
    var atBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) <= 32;
    chatScrollTopByThread[state.activeThreadId] = box.scrollTop;
    chatIsAtBottomByThread[state.activeThreadId] = atBottom;
    state.scrollPosByThread[state.activeThreadId] = { top: box.scrollTop, atBottom: atBottom };
    if (atBottom && chatBelowNewCountByThread[state.activeThreadId] > 0) {
      markThreadAllRead(state.activeThreadId);
      renderAll();
    }
  }, true);

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      closeModal();
      closeAnnotPopover();
      closeThreadContextMenu();
      memberPopoverOpen = false;
      accountPopoverOpen = false;
      projCardMenuId = null;
      chatMentionOpen = false;
      chatCompMenu = null;
      renderAll();
    }
    if (ev.key === 'Enter' && !ev.shiftKey && ev.target && ev.target.id === 'chatInput') {
      ev.preventDefault();
      handleChatSend();
    }
  });

  // 首次启动渲染：默认在右上角展示极简聚合通知（汇总 3 个非当前群的未读与 @提醒，可一键收起为单行灵动胶囊）
  if (state.currentUserId === 'u-chen') {
    var seedNotifs = [
      {
        id: 'nc-init-1',
        projectId: 'p-launch',
        threadId: 'th-group-2',
        msgId: 'm-g2-2',
        projectName: '秋季新品全渠道发布筹备',
        threadName: '项目材料撰写与修改',
        sender: '林知夏',
        type: 'mention_me',
        label: '林知夏 @了你',
        summary: '请确认一下重点客户预告函的落款署名…',
        mergedCount: 1,
        time: '15:16',
        createdAt: Date.now() - 1000,
      },
      {
        id: 'nc-init-2',
        projectId: 'p-qa',
        threadId: 'th-qa-group-1',
        msgId: 'm-qa-g2',
        projectName: 'Q4 客户端发版质量验收',
        threadName: 'Q4 发版回归同步群',
        sender: '林知夏',
        type: 'mention_me',
        label: '林知夏 @了你',
        summary: '第二轮断线重连压测已全部通过，可以签收',
        mergedCount: 1,
        time: '15:05',
        createdAt: Date.now() - 2000,
      },
      {
        id: 'nc-init-3',
        projectId: 'p-launch',
        threadId: 'th-small-1',
        msgId: 'm-sm-3',
        projectName: '秋季新品全渠道发布筹备',
        threadName: '陈浩、林知夏、苏晚 的小群',
        sender: '林知夏',
        type: 'normal',
        label: '林知夏',
        summary: '右下角二维码再稍微放大 10% 会更方便扫码',
        mergedCount: 2,
        time: '15:08',
        createdAt: Date.now() - 3000,
      },
    ];
    seedNotifs.forEach(function (item) {
      if (item.threadId !== state.activeThreadId) notifyCards.push(item);
    });
  }
  // 鼠标悬停在右上角通知浮层上时暂停自动折叠与水波条，移开后从剩余时间继续倒计时
  var notifRootEl = document.getElementById('notifyCardRoot');
  if (notifRootEl) {
    notifRootEl.addEventListener('mouseenter', function () {
      notifyHoverPaused = true;
      if (notifyAutoCollapseTimer) {
        clearTimeout(notifyAutoCollapseTimer);
        notifyAutoCollapseTimer = null;
        notifyCollapseRemainingMs = Math.max(200, notifyCollapseRemainingMs - (Date.now() - notifyCollapseStartedAt));
      }
    });
    notifRootEl.addEventListener('mouseleave', function () {
      notifyHoverPaused = false;
      if (notifyAutoCollapseActive && !notifyCollapsed && notifyCards.length) {
        notifyCollapseStartedAt = Date.now();
        notifyAutoCollapseTimer = setTimeout(function () {
          notifyAutoCollapseTimer = null;
          notifyAutoCollapseActive = false;
          if (notifyHoverPaused || !notifyCards.length) return;
          notifyCollapsed = true;
          renderNotifyCards();
        }, notifyCollapseRemainingMs);
      }
    });
  }

  syncAnnotClass();
  renderAll();
  if (notifyCards.length && !isOnProjectChatPage()) {
    scheduleNotifyAutoCollapse(2000);
  }
})();
