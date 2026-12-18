#!/usr/bin/env node
/**
 * 重新抓取功能全景导图所需的 25 张 2x 高清原型截图（输出至 mindmap-assets/*.webp）。
 * 依赖本机已安装 playwright 与 ffmpeg（可选；若无 ffmpeg 则需自行转换）。
 * 用法：
 *   node scripts/capture-mindmap-screens.mjs
 *   WRITE_BOXES=1 node scripts/capture-mindmap-screens.mjs   # 额外输出元素百分比坐标到 .tmp/mindmap-boxes.json
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(PROTO_DIR, 'mindmap-assets');
const TMP_DIR = path.join(PROTO_DIR, '.tmp', 'mindmap-png');
const BOX_REPORT = path.join(PROTO_DIR, '.tmp', 'mindmap-boxes.json');

function loadPlaywright() {
  const candidates = [
    path.join(PROTO_DIR, 'node_modules/'),
    '/opt/homebrew/lib/node_modules/',
    '/usr/local/lib/node_modules/',
  ];
  for (const base of candidates) {
    try {
      const req = createRequire(base);
      return req('playwright');
    } catch {
      // try next
    }
  }
  try {
    const req = createRequire(import.meta.url);
    return req('playwright');
  } catch {
    console.error('未找到 playwright，请先执行 npm i -D playwright 或全局安装 playwright。');
    process.exit(1);
  }
}

const { chromium } = loadPlaywright();

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(TMP_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
      const full = path.join(rootDir, rel);
      if (!full.startsWith(rootDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function waitUi(page, ms = 320) {
  await page.waitForTimeout(ms);
}

const hashes = new Map();
const boxes = {};

async function measureBoxes(page, key, selectors) {
  const res = {};
  for (const [name, sel] of Object.entries(selectors || {})) {
    const box = await page.locator(sel).evaluateAll((els) => {
      const vis = els.filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (!vis.length) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const e of vis) {
        const r = e.getBoundingClientRect();
        minX = Math.min(minX, r.left);
        minY = Math.min(minY, r.top);
        maxX = Math.max(maxX, r.right);
        maxY = Math.max(maxY, r.bottom);
      }
      return {
        x: Number(((minX / 1440) * 100).toFixed(1)),
        y: Number(((minY / 900) * 100).toFixed(1)),
        w: Number((((maxX - minX) / 1440) * 100).toFixed(1)),
        h: Number((((maxY - minY) / 900) * 100).toFixed(1)),
      };
    });
    if (box) res[name] = box;
  }
  boxes[key] = res;
}

async function captureWebp(page, name, boxSelectors) {
  if (boxSelectors) await measureBoxes(page, name, boxSelectors);
  const tmpPng = path.join(TMP_DIR, `${name}.png`);
  const outWebp = path.join(OUT_DIR, `${name}.webp`);
  await page.screenshot({ path: tmpPng, type: 'png' });
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-i', tmpPng,
    '-vf', 'scale=2160:1350:flags=lanczos',
    '-c:v', 'libwebp',
    '-quality', '90',
    '-compression_level', '4',
    outWebp,
  ]);
  const buf = fs.readFileSync(outWebp);
  const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
  const kb = (buf.length / 1024).toFixed(1);
  if (hashes.has(sha)) {
    throw new Error(`DUPLICATE SCREENSHOT DETECTED: ${name}.webp matches ${hashes.get(sha)}.webp (${sha})`);
  }
  hashes.set(sha, name);
  console.log(`  ✓ ${name}.webp (${kb} KB, sha=${sha})`);
}

async function openFresh(page, baseUrl, query = '') {
  const url = `${baseUrl}/index.html${query ? `?${query}` : ''}`;
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    try { sessionStorage.clear(); } catch {}
  });
  await page.goto(url, { waitUntil: 'networkidle' });
  await waitUi(page, 380);
}

async function main() {
  const { server, url } = await startStaticServer(PROTO_DIR);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));

  try {
    console.log('Capturing 25 clean 2x Retina screenshots for Phase-1 Mindmap...');

    // 01: Projects Home (templates + workspace sync + project red dot & top dual tabs)
    await openFresh(page, url, 'view=projects');
    await captureWebp(page, '01-projects-home', {
      sidebarNav: '.mw-nav-primary',
      sidebarProjAndSpace: '.mw-sidebar-scroll',
      sidebarProjects: '.mw-tree-section:nth-child(1)',
      sidebarSpaces: '.mw-tree-section:nth-child(2)',
      paneTabs: '.mw-pane-tabs',
      templatesPanel: '.mw-home-card-panel:nth-of-type(2)',
    });

    // 02: Top bar member popover + expanded 3-role permission explanation
    await openFresh(page, url, 'view=project&tab=tasks&mode=kanban');
    await page.locator('#memberAvatarTriggerBtn').click();
    await waitUi(page, 250);
    await page.locator('#toggleRoleGuideBtn').click();
    await waitUi(page, 250);
    await captureWebp(page, '02-member-roles', {
      memberTrigger: '#memberAvatarTriggerBtn',
      memberPopover: '#memberPopover',
    });

    // 03: H5 invite apply modal
    await page.locator('#previewInviteH5Btn').click();
    await waitUi(page, 280);
    await captureWebp(page, '03-h5-invite', {
      modal: '.mw-modal',
    });

    // 04: Role isolation (Su Wan member perspective with config rail read-only)
    await openFresh(page, url, 'view=project&tab=config&user=u-su');
    await waitUi(page, 350);
    await captureWebp(page, '04-role-isolation-su', {
      configRail: '.mw-config-rail',
    });

    // 05: Outbound email pre-send confirmation card (under Project -> 待我处理 tab)
    await openFresh(page, url, 'view=inbox');
    await page.locator('[data-inbox-filter="outbound"]').click();
    await waitUi(page, 300);
    await captureWebp(page, '05-inbox-outbound', {
      paneTabs: '.mw-pane-tabs',
      outboundCard: '.mw-inbox-card',
      inboxMain: '.mw-inbox-list',
    });

    // 06: Full Cross-project Inbox (under Project -> 待我处理 tab)
    await openFresh(page, url, 'view=inbox');
    await waitUi(page, 300);
    await captureWebp(page, '06-inbox-join', {
      paneTabs: '.mw-pane-tabs',
      inboxToolbar: '.mw-toolbar',
      inboxAllCards: '.mw-inbox-card',
      joinCard: '.mw-inbox-card:has-text("周衡")',
    });

    // 07: Experts workspace
    await openFresh(page, url, 'view=experts');
    await captureWebp(page, '07-experts-workspace', {
      expMain: '.mw-expert-main',
      soloSection: '.mw-expert-main > .mw-home-card-panel:nth-child(1)',
      squadSection: '.mw-expert-main > .mw-home-card-panel:nth-child(2)',
      runtimeStrip: '#runtimeOverviewStrip',
      aiSidecar: '.mw-sidecar',
    });

    // 08: Adjust / compose squad modal
    await page.locator('[data-edit-squad]').first().click();
    await waitUi(page, 300);
    await captureWebp(page, '08-experts-squad-modal', {
      modal: '.mw-modal',
    });

    // 09: Local host offline -> squad "部分离线" + no-cloud warning
    await openFresh(page, url, 'view=experts');
    await page.locator('[data-toggle-expert-dd="host:ex-code-chen"]').click();
    await waitUi(page, 220);
    await page.locator('[data-select-expert-host="ex-code-chen"][data-host-val="h-chen-mac"]').click();
    await waitUi(page, 260);
    await page.locator('[data-toggle-host="h-chen-mac"]').first().click();
    await waitUi(page, 320);
    await page.evaluate(() => {
      const sc = document.getElementById('mainWorkspace');
      if (sc) sc.scrollTop = 65;
    });
    await waitUi(page, 220);
    await captureWebp(page, '09-experts-offline', {
      offlineExpert: '[data-expert-card="ex-code-chen"]',
      partialSquad: '[data-squad-card="ex-squad-chen"]',
      bothCards: '[data-expert-card="ex-code-chen"], [data-squad-card="ex-squad-chen"]',
    });

    // 10: Project Chat — Assistant thread (private) + confirm task creation card
    await openFresh(page, url, 'view=project&tab=chat');
    await page.locator('.mw-thread-item:has-text("项目助手")').first().click();
    await waitUi(page, 260);
    await page.locator('[data-chat-quick="split"]').click();
    await waitUi(page, 360);
    await captureWebp(page, '10-chat-assistant', {
      threadSidebar: '.mw-thread-list',
      confirmCard: '.mw-msg-card',
      chatMain: '.mw-chat-main',
    });

    // 11: Project Assistant in-place "@同事" upgrade to public project group confirmation card
    await openFresh(page, url, 'view=project&tab=chat');
    await page.locator('.mw-thread-item:has-text("项目助手")').first().click();
    await waitUi(page, 260);
    await page.locator('[data-chat-quick="pull"]').click();
    await waitUi(page, 360);
    await captureWebp(page, '11-chat-upgrade-group', {
      upgradeCard: '.mw-msg-card.is-warn',
      chatMessages: '#chatMessages',
    });

    // 12: Public group chat + "@" mention popover
    await openFresh(page, url, 'view=project&tab=chat');
    await page.locator('.mw-thread-item:has-text("发布会")').first().click();
    await waitUi(page, 260);
    const comp2 = page.locator('#chatInput');
    await comp2.click();
    await comp2.type('@', { delay: 40 });
    await waitUi(page, 320);
    await captureWebp(page, '12-chat-group-mention', {
      mentionPop: '.mw-mention-pop',
      composerBar: '.mw-composer-bar',
    });

    // 13: Unified Tasks 4-column Kanban
    await openFresh(page, url, 'view=project&tab=tasks&mode=kanban');
    await captureWebp(page, '13-tasks-kanban', {
      toolbar: '.mw-toolbar',
      kanbanBoard: '.mw-kanban',
    });

    // 14: Task Detail Dual Zone
    await openFresh(page, url, 'view=project&tab=tasks&mode=kanban');
    await page.locator('[data-open-task="T-102"]').first().click();
    await waitUi(page, 320);
    await page.locator('#tdCommentInput').fill('@新品发布专家团 请按定价表交叉复核对外口径');
    await page.locator('#tdCommentSendBtn').click();
    await waitUi(page, 650);
    await page.evaluate(() => {
      const sc = document.querySelector('.mw-td-scroll');
      if (sc) sc.scrollTop = sc.scrollHeight;
    });
    await waitUi(page, 250);
    await captureWebp(page, '14-task-detail-dual', {
      leftPublic: '.mw-td-left',
      leftScroll: '.mw-td-scroll',
      rightPrivateAi: '.mw-td-right',
      modal: '.mw-modal',
    });

    // 15: Task Rework & Review
    await openFresh(page, url, 'view=project&tab=tasks&mode=kanban');
    await page.locator('[data-open-task="T-102"]').first().click();
    await waitUi(page, 320);
    await page.locator('#tdAiDraftBtn').click();
    await waitUi(page, 260);
    await page.locator('[data-detail-act="reject"]').click();
    await waitUi(page, 1050);
    await captureWebp(page, '15-task-rework-review', {
      modalHead: '.mw-modal-head',
      propBar: '.mw-td-props',
      headAndProps: '.mw-modal-head, .mw-td-props, .mw-td-artifacts',
    });

    // 16: Blueprint Flow + right AI Flow Assistant
    await openFresh(page, url, 'view=project&tab=tasks&mode=blueprint');
    await page.locator('#bpSuggestBtn').click();
    await waitUi(page, 380);
    await captureWebp(page, '16-blueprint-flow', {
      bpStage: '.mw-bp-stage',
      bpSidecar: '.mw-sidecar',
      bpStandalone: '.mw-bp-standalone',
    });

    // 17: Anti-deadlock — Reopen completed #T-101
    await openFresh(page, url, 'view=project&tab=tasks&mode=blueprint');
    await page.locator('.mw-bp-node[data-open-task="T-101"]').first().click();
    await waitUi(page, 280);
    await page.locator('[data-detail-act="reopen"]').first().click();
    await waitUi(page, 350);
    const closeBtn = page.locator('[data-close-modal]').first();
    if (await closeBtn.count()) {
      await closeBtn.click();
      await waitUi(page, 250);
    }
    await captureWebp(page, '17-blueprint-antideadlock', {
      staleNodes: '.mw-bp-node:has(.is-stale)',
      bpCanvas: '.mw-bp-canvas',
    });

    // 18: Project Assets list
    await openFresh(page, url, 'view=project&tab=assets');
    await captureWebp(page, '18-assets-list', {
      centerPane: '.mw-project-tab-body',
      assetsTable: '.mw-table-wrap',
      localStrips: '.mw-sandbox-strip',
    });

    // 19: Project Assets rich inline preview
    await page.locator('[data-preview-asset]').first().click();
    await waitUi(page, 350);
    await captureWebp(page, '19-assets-preview-word', {
      modal: '.mw-modal',
    });

    // 20: Right ice-blue Project Config Rail expanded
    await openFresh(page, url, 'view=project&tab=tasks&mode=kanban');
    await page.locator('#toggleConfigRailBtn').click();
    await waitUi(page, 300);
    await captureWebp(page, '20-config-rail', {
      configRail: '.mw-config-rail',
    });

    // 21: Project Activity purified footprint log
    await openFresh(page, url, 'view=project&tab=activity');
    await captureWebp(page, '21-activity-log', {
      actToolbar: '.mw-toolbar',
      actList: '.mw-act-list',
      centerPane: '.mw-project-tab-body',
    });

    // 22: Member leave & handover (via Project sidebar -> Project top "待我处理" tab -> blocked filter)
    await openFresh(page, url, 'view=project&tab=tasks&mode=kanban');
    await page.locator('#memberAvatarTriggerBtn').click();
    await waitUi(page, 250);
    await page.locator('.mw-member-row:has-text("苏晚") button').last().click();
    await waitUi(page, 300);
    const confirmRm = page.locator('.mw-modal button.mw-btn-danger, .mw-modal button:has-text("确认移出"), .mw-modal button:has-text("确认")').first();
    if (await confirmRm.count()) {
      await confirmRm.click();
      await waitUi(page, 360);
    }
    await page.locator('.mw-nav-row[data-nav-view="projects"]').first().click();
    await waitUi(page, 240);
    await page.locator('.mw-pane-tab[data-nav-view="inbox"]').first().click();
    await waitUi(page, 300);
    await page.locator('[data-inbox-filter="blocked"]').click();
    await waitUi(page, 280);
    await captureWebp(page, '22-leave-handover', {
      leaveCard: '.mw-inbox-card:has-text("苏晚")',
      allBlocked: '.mw-inbox-card',
    });

    // 23: Runtime Discovery & Multi-Agent Harness Management Tab
    await openFresh(page, url, 'view=experts&expTab=runtimes');
    await waitUi(page, 320);
    await captureWebp(page, '23-experts-runtimes', {
      cloudCard: '.mw-rt-cloud-card',
      expMain: '.mw-expert-main',
    });

    // 25: Local Personal Devices Auto-Discovery + 4-State Harness Matrix
    await page.evaluate(() => {
      const sc = document.getElementById('mainWorkspace');
      if (sc) sc.scrollTop = 410;
    });
    await waitUi(page, 260);
    await captureWebp(page, '25-experts-local-devices', {
      localDevice: '[data-device-card="h-chen-mac"]',
      offlineDevice: '[data-device-card="h-chen-home"]',
      bothDevices: '[data-device-card="h-chen-mac"], [data-device-card="h-chen-home"]',
    });

    // 24: Consumer-side "Host <-> Agent Harness" Strong Coupling
    await openFresh(page, url, 'view=experts');
    await page.locator('[data-toggle-expert-dd="host:ex-qa-chen"]').click();
    await waitUi(page, 220);
    await page.locator('[data-select-expert-host="ex-qa-chen"][data-host-val="h-chen-mac"]').click();
    await waitUi(page, 260);
    await page.locator('[data-toggle-expert-dd="engine:ex-qa-chen"]').click();
    await waitUi(page, 260);
    await captureWebp(page, '24-experts-engine-coupling', {
      qaCard: '[data-expert-card="ex-qa-chen"]',
      ddMenu: '.mw-dd-menu',
      qaAndMenu: '[data-expert-card="ex-qa-chen"], .mw-dd-menu',
    });

    if (process.env.WRITE_BOXES === '1') {
      fs.writeFileSync(BOX_REPORT, JSON.stringify(boxes, null, 2));
      console.log(`📐 Exact element boxes saved to ${BOX_REPORT}`);
    }
    if (errs.length) throw new Error(`Console errors during capture: ${errs.join('; ')}`);

    const files = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.webp')).sort();
    const totalKB = files.reduce((s, f) => s + fs.statSync(path.join(OUT_DIR, f)).size, 0) / 1024;
    console.log(`\n✅ Captured ${files.length} unique crisp 2160x1350 WebP screens into ${OUT_DIR} (total ${(totalKB / 1024).toFixed(2)} MB)`);
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
