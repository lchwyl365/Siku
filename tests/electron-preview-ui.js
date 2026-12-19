const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const iconv = require('iconv-lite');
const { makeDocx, makePdf, makeXlsx, makePptx, png1x1 } = require('./helpers');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'yunshen-ui-'));
const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 'yunshen-ui-src-'));
const PORT = 9334;
const PASSWORD = 'YunShen#2026';
const OUT = process.env.YUNSHEN_SHOT_DIR || path.join(ROOT, 'shots');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    }).on('error', reject);
  });
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
  }
  send(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
      throw new Error(detail || result.exceptionDetails.text || 'evaluate failed');
    }
    return result.result.value;
  }
  async shot(name) {
    const shot = await this.send('Page.captureScreenshot', { format: 'png' });
    const dest = path.join(OUT, name);
    fs.writeFileSync(dest, Buffer.from(shot.data, 'base64'));
    return dest;
  }
}

async function waitPage() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json`);
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('no page');
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(SRC, '说明.txt'), '云深中文预览测试');
  fs.writeFileSync(path.join(SRC, '笔记.md'), '# 云深笔记\n');
  fs.writeFileSync(path.join(SRC, '照片.png'), png1x1());
  fs.writeFileSync(path.join(SRC, '文档.docx'), makeDocx('合同正文可以阅读'));
  fs.writeFileSync(path.join(SRC, '资料.pdf'), makePdf('YunShen'));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.doc'), path.join(SRC, '旧文档.doc'));
  fs.writeFileSync(path.join(SRC, '表格.xlsx'), makeXlsx('云深库存表'));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.xls'), path.join(SRC, '旧表格.xls'));
  fs.writeFileSync(path.join(SRC, '幻灯片.pptx'), makePptx('云深幻灯片正文'));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.ppt'), path.join(SRC, '旧幻灯片.ppt'));
  fs.writeFileSync(path.join(SRC, '查询.sql'), iconv.encode('select 云深文本;', 'gb18030'));
  fs.writeFileSync(path.join(SRC, '脚本.js'), 'const 名称 = "云深脚本";\n');
  fs.writeFileSync(path.join(SRC, 'Main.java'), 'class Main { String s = "云深程序"; }\n');
  fs.writeFileSync(path.join(SRC, '清单.csv'), '品名,数量,备注\n茶叶,12,云深库存\n"瓷器,青",3,"他说""好"""\n');

  const child = spawn(require('electron'), ['.', `--remote-debugging-port=${PORT}`], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, YUNSHEN_ROOT: ROOT, YUNSHEN_TEST: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const stop = () => { try { child.kill('SIGTERM'); } catch {} };
  try {
    const page = await waitPage();
    const cdp = new Cdp(page.webSocketDebuggerUrl);
    await cdp.connect();
    await sleep(700);
    const setupLook = await cdp.evaluate(`({
      mark: document.querySelector('.brand-mark').textContent,
      sub: document.querySelector('.brand-sub').textContent,
      logo: document.querySelector('.auth-logo') && document.querySelector('.auth-logo').naturalWidth,
      setup: !document.getElementById('setup-fields').hidden,
      hint: document.querySelector('#auth-view .hint').innerText,
      restore: document.getElementById('btn-restore-auth').innerText,
      classical: !!document.querySelector('.auth-shelf, .auth-book, .auth-cases, .auth-verse, .auth-seal'),
      button: getComputedStyle(document.getElementById('btn-setup')).backgroundColor,
      page: getComputedStyle(document.getElementById('auth-view')).backgroundColor,
      titleSize: parseFloat(getComputedStyle(document.querySelector('.titlebar-name')).fontSize),
      markSize: parseFloat(getComputedStyle(document.querySelector('.brand-mark')).fontSize),
      fontControl: !!document.getElementById('auth-font-size')
    })`);
    if (setupLook.mark !== '四库' || setupLook.sub !== '经史子集，汇于一库' || !setupLook.logo || !setupLook.setup) {
      throw new Error('setup page incomplete: ' + JSON.stringify(setupLook));
    }
    if (setupLook.classical) throw new Error('setup page still has classical decoration');
    if (setupLook.button !== 'rgb(43, 127, 255)') throw new Error('setup button is not blue: ' + setupLook.button);
    if (!/忘记密码无法找回/.test(setupLook.hint) || setupLook.restore !== '从备份还原') {
      throw new Error('setup page missing hint or restore');
    }
    if (!(setupLook.titleSize <= 13) || !(setupLook.markSize <= 16) || !setupLook.fontControl) {
      throw new Error('login titles are too large or font setting missing: ' + JSON.stringify(setupLook));
    }
    await cdp.shot('01-setup.png');
    await cdp.evaluate(`(async () => {
      const select = document.getElementById('auth-font-size');
      select.value = 'large';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
    })()`);
    const largeNow = await cdp.evaluate(`({
      font: document.documentElement.dataset.font,
      zoom: document.documentElement.style.zoom
    })`);
    if (largeNow.font !== 'large' || largeNow.zoom !== '1.14') {
      throw new Error('font size did not apply immediately: ' + JSON.stringify(largeNow));
    }
    await cdp.evaluate(`(async () => {
      const select = document.getElementById('auth-font-size');
      select.value = 'medium';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
    })()`);

    await cdp.evaluate(`(async () => {
      document.getElementById('setup-password').value = '${PASSWORD}';
      document.getElementById('setup-confirm').value = '${PASSWORD}';
      document.getElementById('btn-setup').click();
      await new Promise(r => setTimeout(r, 800));
    })()`);
    await cdp.shot('02-empty-main.png');

    await cdp.evaluate(`(async () => {
      document.getElementById('btn-lock').click();
      await new Promise(r => setTimeout(r, 500));
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8 });
    await sleep(50);
    const unlockLook = await cdp.evaluate(`({
      unlock: !document.getElementById('unlock-fields').hidden,
      auth: !document.getElementById('auth-view').hidden,
      hint: document.querySelector('#auth-view .hint').innerText,
      restore: document.getElementById('btn-restore-auth').innerText,
      classical: !!document.querySelector('.auth-shelf, .auth-book, .auth-cases, .auth-verse, .auth-seal'),
      button: getComputedStyle(document.getElementById('btn-unlock')).backgroundColor
    })`);
    if (!unlockLook.unlock || !unlockLook.auth || !/忘记密码无法找回/.test(unlockLook.hint) || unlockLook.restore !== '从备份还原') {
      throw new Error('unlock page incomplete: ' + JSON.stringify(unlockLook));
    }
    if (unlockLook.classical || unlockLook.button !== 'rgb(43, 127, 255)') {
      throw new Error('unlock page is not the office style: ' + JSON.stringify(unlockLook));
    }
    await cdp.shot('10-locked.png');
    await cdp.evaluate(`(async () => {
      document.getElementById('unlock-password').value = '${PASSWORD}';
      document.getElementById('btn-unlock').click();
      await new Promise(r => setTimeout(r, 800));
    })()`);

    fs.utimesSync(path.join(SRC, '文档.docx'), new Date('2024-01-01T00:00:00Z'), new Date('2024-01-01T00:00:00Z'));
    fs.utimesSync(path.join(SRC, '旧文档.doc'), new Date('2025-06-01T00:00:00Z'), new Date('2025-06-01T00:00:00Z'));
    const upload = await cdp.evaluate(`window.yunshen.uploadPaths(${JSON.stringify([
      path.join(SRC, '说明.txt'),
      path.join(SRC, '笔记.md'),
      path.join(SRC, '照片.png'),
      path.join(SRC, '文档.docx'),
      path.join(SRC, '资料.pdf'),
      path.join(SRC, '旧文档.doc'),
      path.join(SRC, '表格.xlsx'),
      path.join(SRC, '旧表格.xls'),
      path.join(SRC, '幻灯片.pptx'),
      path.join(SRC, '旧幻灯片.ppt'),
      path.join(SRC, '查询.sql'),
      path.join(SRC, '脚本.js'),
      path.join(SRC, 'Main.java'),
      path.join(SRC, '清单.csv')
    ])}, 'root', {})`);
    const nested = path.join(SRC, '资料夹', '子目录');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, '笔记.txt'), '文件夹里的笔记');
    fs.writeFileSync(path.join(SRC, '资料夹', '甲.txt'), '甲');
    fs.writeFileSync(path.join(SRC, '资料夹', '乙.txt'), '乙');
    fs.writeFileSync(path.join(SRC, '资料夹', '丙.txt'), '丙');
    const folderUpload = await cdp.evaluate(`window.yunshen.uploadPaths(${JSON.stringify([path.join(SRC, '资料夹')])}, 'root', {})`);
    if (!folderUpload.ok) throw new Error('folder upload failed');
    if (!upload.ok) throw new Error('upload failed');
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(900);
    await cdp.send('Runtime.enable');
    await cdp.shot('03-file-list.png');

    async function openNamed(name) {
      await cdp.evaluate(`(async () => {
        const rows = [...document.querySelectorAll('#file-body tr')];
        const row = rows.find(r => r.innerText.includes(${JSON.stringify(name)}));
        if (!row) throw new Error('row missing: ' + ${JSON.stringify(name)});
        const target = row.querySelector('.file-name') || row;
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 900));
      })()`);
    }

    const chrome = await cdp.evaluate(`({
      titlebar: document.getElementById('titlebar').innerText,
      menus: !!document.getElementById('titlebar-menus'),
      name: document.querySelector('.titlebar-name') && document.querySelector('.titlebar-name').textContent,
      icon: !!document.querySelector('.titlebar-icon'),
      iconSrc: document.querySelector('.titlebar-icon') && document.querySelector('.titlebar-icon').getAttribute('src'),
      iconReady: !!(document.querySelector('.titlebar-icon') && document.querySelector('.titlebar-icon').naturalWidth),
      min: !!document.getElementById('btn-win-min'),
      max: !!document.getElementById('btn-win-max'),
      close: !!document.getElementById('btn-win-close'),
      more: document.getElementById('more-menu').textContent,
      listTabs: [...document.querySelectorAll('#list-tabs .list-tab')].map((tab) => tab.innerText).join('|'),
      usage: document.getElementById('usage-box').innerText,
      bodyText: document.body.innerText,
      headers: [...document.querySelectorAll('th')].map((th) => th.innerText).join('|'),
      tabs: !!document.getElementById('tab-files') || !!document.getElementById('preview-tabs'),
      sidebar: !!document.querySelector('.sidebar') || !!document.getElementById('nav-all') || !!document.getElementById('nav-recent') || !!document.getElementById('folder-list'),
      subtitleOk: true
    })`);
    if (chrome.menus) throw new Error('title menus should be removed');
    if (chrome.name !== '四库' || !chrome.icon || chrome.iconSrc !== './icon.png' || !chrome.iconReady) {
      throw new Error('title bar brand missing: ' + JSON.stringify(chrome));
    }
    if (/文件|编辑|查看|帮助/.test(chrome.titlebar)) throw new Error('title bar still has menus: ' + chrome.titlebar);
    if (!chrome.min || !chrome.max || !chrome.close) throw new Error('window buttons missing');
    if (!/导出备份/.test(chrome.more) || !/还原备份/.test(chrome.more)) throw new Error('backup actions missing from more menu');
    if (chrome.sidebar) throw new Error('left sidebar should be removed');
    if (chrome.listTabs !== '全部|最近|Word|Excel|PPT|SQL|MD|图片') throw new Error('list tabs missing: ' + chrome.listTabs);
    const searchLook = await cdp.evaluate(`({
      width: document.querySelector('.search-wrap').getBoundingClientRect().width,
      placeholder: document.getElementById('search').placeholder,
      sidebar: !!document.querySelector('.sidebar'),
      preview: !!document.getElementById('preview-pane')
    })`);
    if (!(searchLook.width >= 560) || searchLook.placeholder !== '搜索文件或文件夹' || searchLook.sidebar || !searchLook.preview) {
      throw new Error('search or file list chrome incomplete: ' + JSON.stringify(searchLook));
    }
    if (chrome.tabs) throw new Error('preview tabs should be removed');
    if (/未分类|移动到分类|入库时间/.test(chrome.bodyText)) throw new Error('category ui still visible');
    if (!chrome.headers.includes('修改时间')) throw new Error('modified time column missing: ' + chrome.headers);
    const icons = await cdp.evaluate(`({
      folder: !!document.querySelector('#file-body .file-ico.folder'),
      word: !!document.querySelector('#file-body .file-ico.word'),
      excel: !!document.querySelector('#file-body .file-ico.excel'),
      csv: !!document.querySelector('#file-body .file-ico.csv'),
      text: !!document.querySelector('#file-body .file-ico.text'),
      list: document.getElementById('file-body').innerText
    })`);
    if (!icons.folder || !icons.word || !icons.excel || !icons.csv || !icons.text) {
      throw new Error('type icons missing: ' + JSON.stringify(icons));
    }
    if (!icons.list.includes('资料夹')) throw new Error('uploaded folder missing from list');
    const topOps = await cdp.evaluate(`(() => {
      const search = document.querySelector('.search-wrap').getBoundingClientRect();
      const download = document.getElementById('btn-download').getBoundingClientRect();
      const del = document.getElementById('btn-delete').getBoundingClientRect();
      const lock = document.getElementById('btn-lock').getBoundingClientRect();
      const more = document.getElementById('btn-more').getBoundingClientRect();
      return {
        downloadRightOfSearch: download.left >= search.right - 1,
        deleteRightOfDownload: del.left >= download.right - 1,
        lockRightOfDelete: lock.left >= del.right - 1,
        moreRightOfLock: more.left >= lock.right - 1,
        nearRight: window.innerWidth - more.right < 48,
        inActions: !!document.querySelector('.actions #btn-download') || !!document.querySelector('.actions #btn-lock') || !!document.querySelector('.actions #btn-more'),
        lockInTop: !!document.querySelector('.topbar #btn-lock'),
        moreInTop: !!document.querySelector('.topbar #btn-more')
      };
    })()`);
    if (!topOps.downloadRightOfSearch || !topOps.deleteRightOfDownload || !topOps.lockRightOfDelete || !topOps.moreRightOfLock || !topOps.nearRight || topOps.inActions || !topOps.lockInTop || !topOps.moreInTop) {
      throw new Error('download, delete, lock and more should sit on the right of search: ' + JSON.stringify(topOps));
    }
    const actionPlace = await cdp.evaluate(`(() => {
      const tab = document.querySelector('#list-tabs [data-tab="all"]').getBoundingClientRect();
      const search = document.querySelector('.search-wrap').getBoundingClientRect();
      const ids = ['btn-upload', 'btn-upload-folder', 'btn-new-folder-main', 'btn-rename', 'btn-move'];
      const buttons = ids.map((id) => {
        const el = document.getElementById(id);
        const box = el.getBoundingClientRect();
        return { id, text: el.textContent.trim(), top: box.top, left: box.left };
      });
      return {
        labels: buttons.map((item) => item.text).join('|'),
        belowTab: buttons.every((item) => item.top >= tab.bottom - 1),
        belowSearch: buttons.every((item) => item.top >= search.bottom - 1),
        inTopbar: !!document.querySelector('.topbar .actions'),
        inList: ids.every((id) => !!document.querySelector('#list-pane #' + id)),
        lockInList: !!document.querySelector('#list-pane #btn-lock'),
        moreInList: !!document.querySelector('#list-pane #btn-more'),
        downloadInTop: !!document.querySelector('.topbar #btn-download'),
        deleteInTop: !!document.querySelector('.topbar #btn-delete')
      };
    })()`);
    if (actionPlace.labels !== '上传|上传文件夹|新建文件夹|重命名|移动到' || !actionPlace.belowTab || !actionPlace.belowSearch || actionPlace.inTopbar || !actionPlace.inList || actionPlace.lockInList || actionPlace.moreInList || !actionPlace.downloadInTop || !actionPlace.deleteInTop) {
      throw new Error('upload actions should sit below the 全部 tab: ' + JSON.stringify(actionPlace));
    }
    await cdp.shot('42-lock-more-top.png');
    await cdp.shot('43-all-tab-actions.png');
    const hoverTarget = await cdp.evaluate(`(() => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('说明.txt'));
      row.scrollIntoView({ block: 'center' });
      const box = row.getBoundingClientRect();
      return { x: Math.round(box.left + 120), y: Math.round(box.top + box.height / 2) };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 80 });
    await sleep(150);
    const beforeHover = await cdp.evaluate(`(() => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('说明.txt'));
      const name = row.querySelector('.file-name');
      const cell = row.querySelector('.name-cell');
      return {
        nameWidth: name.getBoundingClientRect().width,
        cellWidth: cell.getBoundingClientRect().width,
        nameText: name.textContent,
        actions: getComputedStyle(row.querySelector('.row-actions')).visibility
      };
    })()`);
    await cdp.shot('34-before-hover.png');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverTarget.x, y: hoverTarget.y });
    await sleep(200);
    const hoverActions = await cdp.evaluate(`(() => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('说明.txt'));
      const actions = row.querySelector('.row-actions');
      const other = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('资料.pdf'));
      const name = row.querySelector('.file-name');
      const cell = row.querySelector('.name-cell');
      const button = actions.querySelector('.row-action');
      const icon = button.querySelector('svg');
      const color = getComputedStyle(button).color;
      const channels = (color.match(/\\d+/g) || []).map(Number);
      return {
        visibility: getComputedStyle(actions).visibility,
        otherVisibility: getComputedStyle(other.querySelector('.row-actions')).visibility,
        labels: [...actions.querySelectorAll('.row-action')].map((btn) => btn.getAttribute('aria-label')).join('|'),
        previewHidden: document.getElementById('preview-pane').hidden,
        color,
        dark: channels.length >= 3 && channels[0] <= 40 && channels[1] <= 40 && channels[2] <= 40,
        stroke: parseFloat(getComputedStyle(icon).strokeWidth),
        nameWidth: name.getBoundingClientRect().width,
        cellWidth: cell.getBoundingClientRect().width,
        nameText: name.textContent
      };
    })()`);
    if (beforeHover.actions !== 'hidden' || hoverActions.visibility !== 'visible' || hoverActions.otherVisibility !== 'hidden' || hoverActions.labels !== '下载|重命名|移动到|删除' || !hoverActions.previewHidden || !hoverActions.dark || !(hoverActions.stroke >= 2.2)) {
      throw new Error('row hover actions missing: ' + JSON.stringify({ beforeHover, hoverActions }));
    }
    if (Math.abs(hoverActions.nameWidth - beforeHover.nameWidth) > 0.5 || Math.abs(hoverActions.cellWidth - beforeHover.cellWidth) > 0.5 || hoverActions.nameText !== beforeHover.nameText) {
      throw new Error('filename width changed when hover actions appeared: ' + JSON.stringify({ beforeHover, hoverActions }));
    }
    await cdp.shot('34-row-actions.png');
    const folderCount = await cdp.evaluate(`({
      row: [...document.querySelectorAll('#file-body tr')].map((item) => item.innerText).find((text) => text.includes('资料夹')) || '',
      nestedNamed: document.getElementById('file-body').innerText.includes('共 4 个文件')
    })`);
    if (!folderCount.row.includes('资料夹') || !folderCount.row.includes('共 3 个文件') || folderCount.nestedNamed) {
      throw new Error('folder file count should ignore nested files: ' + JSON.stringify(folderCount));
    }
    await cdp.shot('33-folder-count.png');
    await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('说明.txt'));
      const box = row.querySelector('input[type="checkbox"]');
      box.click();
      await new Promise((r) => setTimeout(r, 300));
    })()`);
    const checkedOnly = await cdp.evaluate(`({
      previewHidden: document.getElementById('preview-pane').hidden,
      checked: [...document.querySelectorAll('#file-body tr')].some((row) => row.innerText.includes('说明.txt') && row.querySelector('input[type="checkbox"]').checked),
      title: document.getElementById('scope-title').textContent
    })`);
    if (!checkedOnly.previewHidden || !checkedOnly.checked || checkedOnly.title !== '全部文件') {
      throw new Error('checkbox opened preview or failed to select: ' + JSON.stringify(checkedOnly));
    }
    await cdp.shot('32-checkbox-no-preview.png');
    await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('说明.txt'));
      row.querySelector('input[type="checkbox"]').click();
      await new Promise((r) => setTimeout(r, 200));
    })()`);
    await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('资料夹'));
      row.querySelector('input[type="checkbox"]').click();
      await new Promise((r) => setTimeout(r, 200));
    })()`);
    const folderChecked = await cdp.evaluate(`({
      title: document.getElementById('scope-title').textContent,
      previewHidden: document.getElementById('preview-pane').hidden,
      checked: [...document.querySelectorAll('#file-body tr')].some((row) => row.innerText.includes('资料夹') && row.querySelector('input[type="checkbox"]').checked)
    })`);
    if (folderChecked.title !== '全部文件' || !folderChecked.previewHidden || !folderChecked.checked) {
      throw new Error('folder checkbox entered folder or opened preview: ' + JSON.stringify(folderChecked));
    }
    await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('资料夹'));
      row.querySelector('input[type="checkbox"]').click();
      await new Promise((r) => setTimeout(r, 200));
    })()`);
    await cdp.evaluate(`document.querySelector('#list-tabs [data-tab="word"]').click()`);
    await sleep(200);
    const wordTab = await cdp.evaluate(`({
      title: document.getElementById('scope-title').textContent,
      names: [...document.querySelectorAll('#file-body tr')].map((row) => row.innerText),
      list: document.getElementById('file-body').innerText,
      actionsHidden: document.querySelector('.actions').hidden,
      topOps: ['btn-download', 'btn-delete', 'btn-lock', 'btn-more'].every((id) => !document.getElementById(id).hidden && document.getElementById(id).getBoundingClientRect().width > 0)
    })`);
    if (wordTab.title !== 'Word' || wordTab.names.length !== 2) throw new Error('word tab failed: ' + JSON.stringify(wordTab));
    if (!wordTab.names[0].includes('旧文档.doc') || !wordTab.names[1].includes('文档.docx')) {
      throw new Error('word tab was not sorted by modified time: ' + JSON.stringify(wordTab.names));
    }
    if (/说明\\.txt|资料夹|表格\\.xlsx/.test(wordTab.list)) throw new Error('word tab included other files: ' + wordTab.list);
    if (!wordTab.actionsHidden || !wordTab.topOps) throw new Error('word tab should hide the upload toolbar: ' + JSON.stringify(wordTab));
    await cdp.shot('31-word-tab.png');
    await cdp.shot('43-word-tab-no-actions.png');
    for (const [tab, needle, blocked] of [
      ['excel', '表格.xlsx', '说明.txt'],
      ['ppt', '幻灯片.pptx', '说明.txt'],
      ['sql', '查询.sql', '说明.txt'],
      ['md', '笔记.md', '说明.txt'],
      ['image', '照片.png', '说明.txt']
    ]) {
      await cdp.evaluate(`document.querySelector('#list-tabs [data-tab="${tab}"]').click()`);
      await sleep(150);
      const tabState = await cdp.evaluate(`({
        text: document.getElementById('file-body').innerText,
        actionsHidden: document.querySelector('.actions').hidden,
        topOps: ['btn-download', 'btn-delete', 'btn-lock', 'btn-more'].every((id) => document.getElementById(id).getBoundingClientRect().width > 0)
      })`);
      if (!tabState.text.includes(needle) || tabState.text.includes(blocked) || tabState.text.includes('资料夹')) {
        throw new Error(tab + ' tab failed: ' + tabState.text);
      }
      if (!tabState.actionsHidden || !tabState.topOps) throw new Error(tab + ' tab should hide the upload toolbar: ' + JSON.stringify(tabState));
    }
    await cdp.evaluate(`document.querySelector('#list-tabs [data-tab="all"]').click()`);
    await sleep(150);
    const allAgain = await cdp.evaluate(`({
      actionsHidden: document.querySelector('.actions').hidden,
      uploadVisible: document.getElementById('btn-upload').getBoundingClientRect().width > 0
    })`);
    if (allAgain.actionsHidden || !allAgain.uploadVisible) throw new Error('全部 tab should show the upload toolbar again: ' + JSON.stringify(allAgain));
    await cdp.shot('03-file-list.png');
    await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('资料夹'));
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
    })()`);
    const insideFolder = await cdp.evaluate(`({
      title: document.getElementById('scope-title').textContent,
      crumb: document.getElementById('breadcrumb').innerText,
      crumbHidden: document.getElementById('breadcrumb').hidden,
      up: !!document.getElementById('btn-up'),
      list: document.getElementById('file-body').innerText
    })`);
    if (insideFolder.title !== '资料夹' || !insideFolder.list.includes('子目录') || !insideFolder.list.includes('甲.txt') || insideFolder.list.includes('说明.txt')) {
      throw new Error('folder browse failed: ' + JSON.stringify(insideFolder));
    }
    if (insideFolder.crumbHidden || !insideFolder.crumb.includes('全部文件') || !insideFolder.crumb.includes('资料夹')) {
      throw new Error('folder breadcrumb missing: ' + JSON.stringify(insideFolder));
    }
    if (insideFolder.up) throw new Error('back button should be removed');
    const folderActions = await cdp.evaluate(`({
      actionsHidden: document.querySelector('.actions').hidden,
      allActive: document.querySelector('#list-tabs [data-tab="all"]').classList.contains('active')
    })`);
    if (folderActions.actionsHidden || !folderActions.allActive) throw new Error('folder view under 全部 should keep the upload toolbar: ' + JSON.stringify(folderActions));
    await cdp.shot('29-folder.png');
    await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('#file-body tr')].find((item) => item.innerText.includes('子目录'));
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
    })()`);
    const nestedView = await cdp.evaluate(`({
      list: document.getElementById('file-body').innerText,
      crumb: document.getElementById('breadcrumb').innerText
    })`);
    if (!nestedView.list.includes('笔记.txt')) throw new Error('nested folder missing file: ' + nestedView.list);
    if (!nestedView.crumb.includes('全部文件') || !nestedView.crumb.includes('资料夹') || !nestedView.crumb.includes('子目录')) {
      throw new Error('nested breadcrumb missing: ' + nestedView.crumb);
    }
    await cdp.evaluate(`(() => {
      const btn = [...document.querySelectorAll('#breadcrumb button')].find((item) => item.textContent === '资料夹');
      if (!btn) throw new Error('parent path missing');
      btn.click();
    })()`);
    await sleep(200);
    const backOnce = await cdp.evaluate(`({
      title: document.getElementById('scope-title').textContent,
      list: document.getElementById('file-body').innerText
    })`);
    if (backOnce.title !== '资料夹' || !backOnce.list.includes('子目录')) {
      throw new Error('path did not return to parent folder: ' + JSON.stringify(backOnce));
    }
    await cdp.evaluate(`(() => {
      const btn = [...document.querySelectorAll('#breadcrumb button')].find((item) => item.textContent === '全部文件');
      if (!btn) throw new Error('root path missing');
      btn.click();
    })()`);
    await sleep(200);
    const backRoot = await cdp.evaluate('document.getElementById("file-body").innerText');
    if (!backRoot.includes('说明.txt') || !backRoot.includes('资料夹')) {
      throw new Error('back did not return to the file list: ' + backRoot);
    }
    const brand = await cdp.evaluate(`({
      title: document.title,
      mark: document.querySelector('.brand-mark') && document.querySelector('.brand-mark').textContent,
      sub: document.querySelector('.brand-sub') && document.querySelector('.brand-sub').textContent
    })`);
    if (brand.title !== '四库' || brand.mark !== '四库' || brand.sub !== '经史子集，汇于一库') {
      throw new Error('product name not updated: ' + JSON.stringify(brand));
    }
    if (/程序/.test(chrome.usage)) throw new Error('program usage should be hidden: ' + chrome.usage);
    if (!/仓库/.test(chrome.usage) || /仓库\s+计算中/.test(chrome.usage)) throw new Error('vault usage missing: ' + chrome.usage);
    const titles = await cdp.evaluate(`({
      title: parseFloat(getComputedStyle(document.querySelector('.titlebar-name')).fontSize),
      fontMenu: document.getElementById('more-menu').textContent
    })`);
    if (!(titles.title <= 13) || !/字体大小/.test(titles.fontMenu)) {
      throw new Error('main titles or font setting missing: ' + JSON.stringify(titles));
    }
    await cdp.evaluate(`document.getElementById('btn-more').click()`);
    await sleep(150);
    await cdp.shot('27-font-menu.png');
    await cdp.evaluate(`document.querySelector('[data-font-choice="large"]').click()`);
    await sleep(200);
    const mainLarge = await cdp.evaluate(`document.documentElement.dataset.font`);
    if (mainLarge !== 'large') throw new Error('main font size did not apply: ' + mainLarge);
    await cdp.shot('26-font-large.png');
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(900);
    await cdp.send('Runtime.enable');
    const remembered = await cdp.evaluate(`({
      font: document.documentElement.dataset.font,
      zoom: document.documentElement.style.zoom
    })`);
    if (remembered.font !== 'large' || remembered.zoom !== '1.14') {
      throw new Error('font size was not remembered: ' + JSON.stringify(remembered));
    }
    await cdp.evaluate(`document.querySelector('[data-font-choice="medium"]').click()`);
    await sleep(200);
    await cdp.shot('14-window-tabs.png');

    async function visiblePreviewText() {
      return cdp.evaluate(`(() => {
        const pane = document.getElementById('preview-pane');
        return pane && !pane.hidden ? pane.innerText : '';
      })()`);
    }
    async function backToFiles() {
      await sleep(50);
    }
    async function officeShadowText() {
      return cdp.evaluate(`(() => {
        const pane = document.getElementById('preview-pane');
        const host = pane && !pane.hidden && pane.querySelector('.office-host');
        let text = (pane && pane.innerText) || '';
        const walk = (root) => {
          if (!root) return;
          root.querySelectorAll('*').forEach((el) => {
            if (el.shadowRoot) {
              text += '\\n' + (el.shadowRoot.textContent || '');
              walk(el.shadowRoot);
            }
          });
        };
        if (host && host.shadowRoot) text += host.shadowRoot.textContent || '';
        walk(host || pane);
        return text;
      })()`);
    }
    async function waitOfficeText(needles, timeoutMs) {
      const start = Date.now();
      let text = '';
      while (Date.now() - start < timeoutMs) {
        text = await officeShadowText();
        if (needles.some((needle) => text.includes(needle))) return text;
        await sleep(400);
      }
      return text;
    }

    await openNamed('说明.txt');
    const textPreview = await visiblePreviewText();
    if (!textPreview.includes('云深中文预览测试')) throw new Error('text ui preview failed: ' + textPreview);
    const sidePreview = await cdp.evaluate(`({
      listHidden: document.getElementById('list-pane').hidden,
      listHasFile: document.getElementById('file-body').innerText.includes('说明.txt'),
      previewHidden: document.getElementById('preview-pane').hidden,
      previewText: document.getElementById('preview-pane').innerText,
      tabs: !!document.getElementById('preview-tabs')
    })`);
    if (sidePreview.listHidden || !sidePreview.listHasFile || sidePreview.previewHidden || sidePreview.tabs) {
      throw new Error('preview should stay beside the file list: ' + JSON.stringify(sidePreview));
    }
    if (!sidePreview.previewText.includes('云深中文预览测试')) throw new Error('side preview missing text');
    const previewSize = await cdp.evaluate(`({
      width: document.getElementById('preview-pane').getBoundingClientRect().width,
      listWidth: document.getElementById('list-pane').getBoundingClientRect().width,
      workspace: document.querySelector('.workspace').getBoundingClientRect().width,
      resizer: !!document.getElementById('preview-resizer'),
      windowWidth: window.innerWidth
    })`);
    if (!(previewSize.width >= 680) || !(previewSize.listWidth >= previewSize.workspace * 0.4 - 1) || !previewSize.resizer) {
      throw new Error('preview should open wider by default: ' + JSON.stringify(previewSize));
    }
    await cdp.shot('04-preview-text.png');
    await cdp.shot('36-preview-wide.png');
    async function dragPreview(deltaX) {
      const from = await cdp.evaluate(`(() => {
        const box = document.getElementById('preview-resizer').getBoundingClientRect();
        return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + 120) };
      })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + deltaX, y: from.y, button: 'left', buttons: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + deltaX, y: from.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(200);
    }
    await dragPreview(80);
    const narrowed = await cdp.evaluate(`({
      width: document.getElementById('preview-pane').getBoundingClientRect().width,
      listWidth: document.getElementById('list-pane').getBoundingClientRect().width,
      listVisible: document.getElementById('file-body').innerText.includes('说明.txt'),
      previewHidden: document.getElementById('preview-pane').hidden
    })`);
    if (!(narrowed.width <= previewSize.width - 40) || !(narrowed.listWidth >= previewSize.workspace * 0.4 - 1) || !narrowed.listVisible || narrowed.previewHidden) {
      throw new Error('dragging preview edge should narrow preview: ' + JSON.stringify({ previewSize, narrowed }));
    }
    await dragPreview(-400);
    const dragged = await cdp.evaluate(`({
      width: document.getElementById('preview-pane').getBoundingClientRect().width,
      listWidth: document.getElementById('list-pane').getBoundingClientRect().width,
      workspace: document.querySelector('.workspace').getBoundingClientRect().width,
      listVisible: document.getElementById('file-body').innerText.includes('说明.txt'),
      previewHidden: document.getElementById('preview-pane').hidden
    })`);
    const listShare = dragged.listWidth / dragged.workspace;
    if (!(dragged.width >= narrowed.width + 40) || !(listShare >= 0.4 - 0.002) || listShare > 0.41 || !(dragged.width <= dragged.workspace * 0.6 + 2) || !dragged.listVisible || dragged.previewHidden) {
      throw new Error('dragging preview edge should stop when the list reaches 40% of the main area: ' + JSON.stringify({ narrowed, dragged, listShare }));
    }
    const squeezed = await cdp.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('#list-tabs .list-tab')];
      const allTab = tabs[0].getBoundingClientRect();
      const imageTab = tabs[tabs.length - 1].getBoundingClientRect();
      const headers = [...document.querySelectorAll('th')];
      const typeHeader = headers.find((th) => th.innerText.includes('类型'));
      const sizeHeader = headers.find((th) => th.innerText.includes('大小'));
      const timeHeader = headers.find((th) => th.innerText.includes('修改时间'));
      const name = [...document.querySelectorAll('.file-name')].find((el) => el.textContent === '说明.txt');
      const folder = [...document.querySelectorAll('.file-name')].find((el) => el.textContent === '资料夹');
      const timeRow = [...document.querySelectorAll('#file-body tr')].find((row) => row.innerText.includes('说明.txt'));
      const timeCell = timeRow && timeRow.querySelector('td:last-child');
      const line = (el) => el && getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollHeight <= el.clientHeight + 1 && el.getBoundingClientRect().height < 48;
      const cellLine = (el) => el && getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollHeight <= el.clientHeight + 2;
      return {
        imageSameRow: Math.abs(imageTab.top - allTab.top) < 4,
        tabsNowrap: getComputedStyle(document.getElementById('list-tabs')).flexWrap === 'nowrap',
        typeLine: line(typeHeader),
        sizeLine: line(sizeHeader),
        timeHeaderLine: line(timeHeader),
        timeCellLine: cellLine(timeCell),
        timeText: timeCell && timeCell.innerText.trim(),
        nameLine: line(name),
        nameText: name && name.textContent,
        folderLine: line(folder),
        folderText: folder && folder.textContent,
        nameOverflow: name ? name.scrollWidth - name.clientWidth : 99
      };
    })()`);
    if (!squeezed.imageSameRow || !squeezed.tabsNowrap || !squeezed.typeLine || !squeezed.sizeLine || !squeezed.timeHeaderLine || !squeezed.timeCellLine || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(squeezed.timeText || '') || !squeezed.nameLine || squeezed.nameText !== '说明.txt' || !squeezed.folderLine || squeezed.folderText !== '资料夹' || squeezed.nameOverflow > 1) {
      throw new Error('widened preview squeezed the file list: ' + JSON.stringify(squeezed));
    }
    await cdp.shot('37-preview-resized.png');
    await cdp.shot('38-preview-before-max.png');
    const beforeMax = await cdp.evaluate(`({
      width: document.getElementById('preview-pane').getBoundingClientRect().width,
      listHidden: getComputedStyle(document.getElementById('list-pane')).display === 'none',
      label: document.getElementById('btn-preview-max').textContent
    })`);
    await cdp.evaluate(`document.getElementById('btn-preview-max').click()`);
    await sleep(200);
    const maximized = await cdp.evaluate(`({
      width: document.getElementById('preview-pane').getBoundingClientRect().width,
      workspace: document.querySelector('.workspace').getBoundingClientRect().width,
      listHidden: getComputedStyle(document.getElementById('list-pane')).display === 'none',
      previewHidden: document.getElementById('preview-pane').hidden,
      label: document.getElementById('btn-preview-max').textContent,
      text: document.getElementById('preview-pane').innerText
    })`);
    if (maximized.previewHidden || !maximized.listHidden || maximized.label !== '还原' || !(maximized.width >= maximized.workspace - 2) || !maximized.text.includes('云深中文预览测试')) {
      throw new Error('preview maximize should fill the main area: ' + JSON.stringify(maximized));
    }
    await cdp.shot('38-preview-maximized.png');
    await cdp.evaluate(`document.getElementById('btn-preview-max').click()`);
    await sleep(200);
    const restored = await cdp.evaluate(`({
      width: document.getElementById('preview-pane').getBoundingClientRect().width,
      listHidden: getComputedStyle(document.getElementById('list-pane')).display === 'none',
      listHasFile: document.getElementById('file-body').innerText.includes('说明.txt'),
      label: document.getElementById('btn-preview-max').textContent,
      previewHidden: document.getElementById('preview-pane').hidden,
      resizer: getComputedStyle(document.getElementById('preview-resizer')).display !== 'none'
    })`);
    if (restored.previewHidden || restored.listHidden || !restored.listHasFile || restored.label !== '最大化' || !restored.resizer || Math.abs(restored.width - beforeMax.width) > 2) {
      throw new Error('preview restore should return to the previous width: ' + JSON.stringify({ beforeMax, restored }));
    }
    await cdp.shot('39-preview-restored.png');
    await backToFiles();
    const listVisible = await cdp.evaluate('!document.getElementById("list-pane").hidden && document.getElementById("file-body").innerText.includes("说明.txt")');
    if (!listVisible) throw new Error('file list left the main area');

    await openNamed('照片.png');
    const imgOk = await cdp.evaluate('!!document.querySelector("#preview-pane:not([hidden]) .preview-image")');
    if (!imgOk) throw new Error('image ui preview failed');
    await cdp.shot('05-preview-image.png');
    await backToFiles();

    await openNamed('资料.pdf');
    for (let i = 0; i < 20; i += 1) {
      const ready = await cdp.evaluate('document.querySelectorAll("#preview-pane:not([hidden]) .pdf-page canvas").length');
      if (ready >= 2) break;
      await sleep(200);
    }
    const pdfScroll = await cdp.evaluate(`(() => {
      const body = document.getElementById('preview-body');
      const pages = [...document.querySelectorAll('#preview-pane:not([hidden]) .pdf-page canvas')];
      const before = body.scrollTop;
      body.scrollTop = body.scrollHeight;
      return {
        pages: pages.length,
        label: document.getElementById('page-label').textContent,
        next: !!document.getElementById('btn-next-page'),
        canScroll: body.scrollHeight > body.clientHeight + 8,
        scrolled: body.scrollTop > before,
        overflow: getComputedStyle(body).overflowY
      };
    })()`);
    if (pdfScroll.pages !== 2 || !/2\s*页/.test(pdfScroll.label) || pdfScroll.next) {
      const body = await visiblePreviewText();
      throw new Error('pdf ui preview failed: ' + JSON.stringify(pdfScroll) + ' ' + body);
    }
    if (!pdfScroll.canScroll || !pdfScroll.scrolled || !/auto|scroll/.test(pdfScroll.overflow)) {
      throw new Error('pdf preview cannot scroll to later pages: ' + JSON.stringify(pdfScroll));
    }
    await cdp.shot('06-preview-pdf.png');
    await backToFiles();

    await openNamed('文档.docx');
    const docxText = await visiblePreviewText();
    if (!docxText.includes('合同正文可以阅读')) throw new Error('docx ui preview failed: ' + docxText);
    await cdp.shot('07-preview-docx.png');
    await backToFiles();

    await openNamed('旧文档.doc');
    const docText = await visiblePreviewText();
    if (!docText.includes('My name is Ryan')) throw new Error('doc ui preview failed: ' + docText);
    await cdp.shot('08-preview-doc.png');
    await backToFiles();

    for (const name of ['查询.sql', '脚本.js', 'Main.java']) {
      await openNamed(name);
      const text = await visiblePreviewText();
      if (!text.includes('云深')) throw new Error(name + ' text preview failed: ' + text);
      await backToFiles();
    }
    await openNamed('查询.sql');
    await cdp.shot('15-preview-sql.png');
    await backToFiles();

    await openNamed('清单.csv');
    const csvPreview = await cdp.evaluate(`({
      table: !!document.querySelector('#preview-pane:not([hidden]) .csv-table'),
      text: document.getElementById('preview-pane').innerText,
      icon: !!document.querySelector('#file-body .file-ico.csv'),
      pre: !!document.querySelector('#preview-pane:not([hidden]) pre')
    })`);
    if (!csvPreview.table || !csvPreview.icon || csvPreview.pre || !csvPreview.text.includes('茶叶') || !csvPreview.text.includes('云深库存') || !csvPreview.text.includes('瓷器,青')) {
      throw new Error('csv table preview failed: ' + JSON.stringify(csvPreview));
    }
    await cdp.shot('35-preview-csv.png');
    await backToFiles();

    await openNamed('表格.xlsx');
    await sleep(1200);
    const xlsxFail = await cdp.evaluate('document.body.innerText.includes("预览失败") || document.body.innerText.includes("无法预览")');
    const xlsxHost = await cdp.evaluate('!!document.querySelector("#preview-pane:not([hidden]) .office-host")');
    if (xlsxFail || !xlsxHost) throw new Error('xlsx preview failed');
    await cdp.shot('16-preview-xlsx.png');
    await backToFiles();

    await openNamed('旧表格.xls');
    await sleep(1200);
    const xlsHost = await cdp.evaluate('!!document.querySelector("#preview-pane:not([hidden]) .office-host") && !document.body.innerText.includes("预览失败")');
    if (!xlsHost) throw new Error('xls preview failed');
    await cdp.shot('17-preview-xls.png');
    await backToFiles();

    await openNamed('幻灯片.pptx');
    const pptxText = await waitOfficeText(['云深幻灯片正文'], 12000);
    await cdp.shot('18-preview-pptx.png');
    if (!pptxText.includes('云深幻灯片正文')) throw new Error('pptx preview failed: ' + pptxText.slice(-200));
    await backToFiles();

    await openNamed('旧幻灯片.ppt');
    const pptCanvas = await (async () => {
      const start = Date.now();
      let state = { canvases: 0, ink: 0 };
      while (Date.now() - start < 12000) {
        state = await cdp.evaluate(`(() => {
          const pane = document.getElementById('preview-pane');
          const host = pane && !pane.hidden && pane.querySelector('.office-host');
          const canvases = [];
          const walk = (root) => {
            if (!root) return;
            root.querySelectorAll('canvas').forEach((canvas) => canvases.push(canvas));
            root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) walk(el.shadowRoot); });
          };
          if (host) walk(host.shadowRoot || host);
          let ink = 0;
          canvases.forEach((canvas) => {
            if (!canvas.width || !canvas.height) return;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            const data = ctx.getImageData(0, 0, canvas.width, Math.min(canvas.height, 400)).data;
            for (let i = 0; i < data.length; i += 16) {
              if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) ink += 1;
            }
          });
          return { canvases: canvases.length, ink };
        })()`);
        if (state.canvases > 0 && state.ink > 20) return state;
        await sleep(400);
      }
      return state;
    })();
    await cdp.shot('19-preview-ppt.png');
    if (!(pptCanvas.canvases > 0 && pptCanvas.ink > 20)) {
      throw new Error('ppt preview failed: ' + JSON.stringify(pptCanvas));
    }

    await cdp.evaluate(`document.getElementById('btn-preview-close').click()`);
    await sleep(300);
    const closed = await cdp.evaluate(`({
      hidden: document.getElementById('preview-pane').hidden,
      list: document.getElementById('file-body').innerText
    })`);
    if (!closed.hidden) throw new Error('preview did not close');
    if (!closed.list.includes('说明.txt')) throw new Error('file list disappeared after closing preview');
    await cdp.evaluate(`document.querySelector('#list-tabs [data-tab="recent"]').click()`);
    await sleep(200);
    const recentText = await cdp.evaluate('document.getElementById("file-body").innerText');
    if (!recentText.includes('说明.txt')) throw new Error('recent list missing opened file: ' + recentText);
    if (recentText.includes('笔记.txt')) throw new Error('recent list included a file that was not opened: ' + recentText);
    if (!recentText.includes('修改时间') && !(await cdp.evaluate(`[...document.querySelectorAll('th')].some((th) => th.innerText.includes('修改时间'))`))) {
      throw new Error('recent list lost modified time column');
    }
    const recentActions = await cdp.evaluate(`({
      actionsHidden: document.querySelector('.actions').hidden,
      topOps: ['btn-download', 'btn-delete', 'btn-lock', 'btn-more'].every((id) => document.getElementById(id).getBoundingClientRect().width > 0)
    })`);
    if (!recentActions.actionsHidden || !recentActions.topOps) throw new Error('recent tab should hide the upload toolbar: ' + JSON.stringify(recentActions));
    await cdp.shot('28-recent.png');
    await cdp.shot('43-recent-tab-no-actions.png');
    await cdp.evaluate(`document.querySelector('#list-tabs [data-tab="all"]').click()`);
    await sleep(200);
    const restoredActions = await cdp.evaluate('!document.querySelector(".actions").hidden && document.getElementById("btn-upload").getBoundingClientRect().width > 0');
    if (!restoredActions) throw new Error('returning to 全部 should show the upload toolbar');
    await cdp.shot('20-preview-closed.png');
    await cdp.shot('03-file-list.png');

    console.log(JSON.stringify({ ok: true, shots: OUT, root: ROOT }, null, 2));
    cdp.ws.close();
  } finally {
    stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
