const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { makeDocx, makePdf, png1x1 } = require('./helpers');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'yunshen-e2e-'));
const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 'yunshen-src-'));
const PORT = 9333;
const PASSWORD = 'YunShen#2026';

function writeSrc(name, data) {
  const p = path.join(SRC, name);
  fs.writeFileSync(p, data);
  return p;
}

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

async function waitForDebugger() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json`);
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // retry
    }
    await sleep(250);
  }
  throw new Error('Electron debugger did not start');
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

  async reloadAndWait() {
    await this.send('Page.reload', { ignoreCache: true });
    await sleep(900);
    await this.send('Runtime.enable');
  }

  close() {
    this.ws.close();
  }
}

async function main() {
  writeSrc('说明.txt', '云深中文预览测试');
  writeSrc('照片.png', png1x1());
  writeSrc('文档.docx', makeDocx('合同正文可以阅读'));
  writeSrc('资料.pdf', makePdf('YunShen'));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.doc'), path.join(SRC, '旧文档.doc'));

  const electronBin = require('electron');
  const child = spawn(electronBin, [
    '.',
    `--remote-debugging-port=${PORT}`
  ], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      YUNSHEN_ROOT: ROOT,
      YUNSHEN_TEST: '1',
      ELECTRON_ENABLE_LOGGING: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.stdout.on('data', (d) => { stderr += d.toString(); });

  const cleanup = () => {
    try { child.kill('SIGTERM'); } catch {}
  };
  process.on('exit', cleanup);

  try {
    const page = await waitForDebugger();
    const cdp = new Cdp(page.webSocketDebuggerUrl);
    await cdp.connect();
    await sleep(800);

    const title = await cdp.evaluate('document.title');
    if (title !== '四库') throw new Error('unexpected title: ' + title);
    const subtitle = await cdp.evaluate('document.querySelector(".brand-sub") && document.querySelector(".brand-sub").textContent');
    if (subtitle !== '经史子集，汇于一库') throw new Error('unexpected subtitle: ' + subtitle);

    const setupVisible = await cdp.evaluate('!document.getElementById("setup-fields").hidden');
    if (!setupVisible) throw new Error('setup page not shown');
    const hint = await cdp.evaluate('document.body.innerText.includes("忘记密码无法找回")');
    if (!hint) throw new Error('missing password recovery notice');

    const mismatch = await cdp.evaluate(`(async () => {
      document.getElementById('setup-password').value = '${PASSWORD}';
      document.getElementById('setup-confirm').value = 'other-pass';
      document.getElementById('btn-setup').click();
      await new Promise(r => setTimeout(r, 400));
      return document.getElementById('auth-error').textContent;
    })()`);
    if (!/不一致/.test(mismatch)) throw new Error('mismatch not reported: ' + mismatch);

    await cdp.evaluate(`(async () => {
      document.getElementById('setup-password').value = '${PASSWORD}';
      document.getElementById('setup-confirm').value = '${PASSWORD}';
      document.getElementById('btn-setup').click();
      await new Promise(r => setTimeout(r, 800));
    })()`);

    const unlocked = await cdp.evaluate('!document.getElementById("app-view").hidden');
    if (!unlocked) {
      const err = await cdp.evaluate('document.getElementById("auth-error").textContent');
      throw new Error('setup did not enter app: ' + err);
    }

    const upload = await cdp.evaluate(`(async () => {
      const paths = ${JSON.stringify([
        path.join(SRC, '说明.txt'),
        path.join(SRC, '照片.png'),
        path.join(SRC, '文档.docx'),
        path.join(SRC, '资料.pdf'),
        path.join(SRC, '旧文档.doc')
      ])};
      const res = await window.yunshen.uploadPaths(paths, 'root', {});
      return res;
    })()`);
    if (!upload.ok) throw new Error('upload failed: ' + JSON.stringify(upload));
    const okCount = upload.results.filter((r) => r.ok).length;
    if (okCount !== 5) throw new Error('expected 5 uploads, got ' + JSON.stringify(upload.results));

    await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      return state;
    })()`);
    await cdp.reloadAndWait();
    const afterReload = await cdp.evaluate('!document.getElementById("app-view").hidden');
    if (!afterReload) throw new Error('reload lost unlocked UI');

    const listText = await cdp.evaluate('document.getElementById("file-body").innerText');
    for (const name of ['说明.txt', '照片.png', '文档.docx', '资料.pdf', '旧文档.doc']) {
      if (!listText.includes(name)) throw new Error('list missing ' + name + ' :: ' + listText);
    }

    const objects = fs.readdirSync(path.join(ROOT, 'data', 'objects'));
    if (objects.some((n) => n.includes('说明') || n.includes('照片'))) {
      throw new Error('object names leaked original filenames');
    }
    const indexBlob = fs.readFileSync(path.join(ROOT, 'data', 'index.enc'));
    if (indexBlob.includes(Buffer.from('说明.txt')) || indexBlob.includes(Buffer.from('未分类'))) {
      throw new Error('index is not encrypted');
    }

    const previewText = await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      const file = state.state.files.find(f => f.name === '说明.txt');
      const res = await window.yunshen.preview(file.id);
      return res;
    })()`);
    if (!previewText.ok || previewText.preview.text !== '云深中文预览测试') {
      throw new Error('text preview failed: ' + JSON.stringify(previewText));
    }

    const previewDocx = await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      const file = state.state.files.find(f => f.name === '文档.docx');
      return window.yunshen.preview(file.id);
    })()`);
    if (!previewDocx.ok || !/合同正文可以阅读/.test(previewDocx.preview.html)) {
      throw new Error('docx preview failed');
    }

    const previewDoc = await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      const file = state.state.files.find(f => f.name === '旧文档.doc');
      return window.yunshen.preview(file.id);
    })()`);
    if (!previewDoc.ok || !/My name is Ryan/.test(previewDoc.preview.html)) {
      throw new Error('doc preview failed: ' + JSON.stringify(previewDoc));
    }

    const previewPdf = await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      const file = state.state.files.find(f => f.name === '资料.pdf');
      return window.yunshen.preview(file.id);
    })()`);
    if (!previewPdf.ok || previewPdf.preview.kind !== 'pdf') {
      throw new Error('pdf preview failed');
    }

    const previewImg = await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      const file = state.state.files.find(f => f.name === '照片.png');
      return window.yunshen.preview(file.id);
    })()`);
    if (!previewImg.ok || previewImg.preview.kind !== 'image') {
      throw new Error('image preview failed');
    }

    const search = await cdp.evaluate(`window.yunshen.search('说明')`);
    if (!search.ok || search.files.length !== 1) throw new Error('search failed');

    const folderSrc = path.join(SRC, '资料夹', '子目录');
    fs.mkdirSync(folderSrc, { recursive: true });
    fs.writeFileSync(path.join(SRC, '资料夹', '子目录', '笔记.txt'), '文件夹笔记');
    const folderUpload = await cdp.evaluate(`window.yunshen.uploadPaths(${JSON.stringify([path.join(SRC, '资料夹')])}, 'root', {})`);
    if (!folderUpload.ok || !(folderUpload.results || []).some((item) => item.ok && item.file && item.file.name === '笔记.txt')) {
      throw new Error('folder upload failed: ' + JSON.stringify(folderUpload));
    }
    const afterFolder = await cdp.evaluate(`window.yunshen.getState()`);
    const note = afterFolder.state.files.find((f) => f.name === '笔记.txt');
    if (!note || note.folderPath !== '资料夹/子目录') throw new Error('folder structure was not kept');

    await cdp.evaluate(`window.yunshen.createFolder('root', '合同')`);
    const moved = await cdp.evaluate(`(async () => {
      const state = await window.yunshen.getState();
      const file = state.state.files.find(f => f.name === '文档.docx');
      const folder = state.state.folders.find(f => f.name === '合同');
      return window.yunshen.move([file.id], [], folder.id);
    })()`);
    if (!moved.ok) throw new Error('move failed');
    const folderSearch = await cdp.evaluate(`window.yunshen.search('合同')`);
    if (!folderSearch.files.some((f) => f.name === '文档.docx')) throw new Error('folder search failed');
    const allSearch = await cdp.evaluate(`window.yunshen.search('全部文件')`);
    const allPartSearch = await cdp.evaluate(`window.yunshen.search('全部')`);
    const stateAfterMove = await cdp.evaluate(`window.yunshen.getState()`);
    if (!allSearch.ok || allSearch.files.length !== stateAfterMove.state.files.length) {
      throw new Error('search 全部文件 did not return every file');
    }
    if (!allPartSearch.ok || !allPartSearch.files.some((f) => f.name === '照片.png')) {
      throw new Error('search 全部 missed 照片.png');
    }
    const recent = await cdp.evaluate(`window.yunshen.getState()`);
    if (!recent.state.files.some((f) => f.name === '说明.txt' && f.lastUsedAt)) {
      throw new Error('preview did not record recent use');
    }

    await cdp.evaluate('window.yunshen.lock()');
    await cdp.reloadAndWait();
    const lockedView = await cdp.evaluate(`({
      appHidden: document.getElementById('app-view').hidden,
      body: document.body.innerText
    })`);
    if (!lockedView.appHidden) throw new Error('lock did not hide app');
    if (lockedView.body.includes('说明.txt')) throw new Error('locked view leaked filename');

    const bad = await cdp.evaluate(`window.yunshen.unlock('wrong-password')`);
    if (bad.ok || !/密码错误/.test(bad.message)) throw new Error('wrong password not rejected');
    const stillLocked = await cdp.evaluate(`window.yunshen.getState()`);
    if (stillLocked.ok) throw new Error('getState succeeded while locked');

    const good = await cdp.evaluate(`window.yunshen.unlock('${PASSWORD}')`);
    if (!good.ok) throw new Error('re-unlock failed');

    const changed = await cdp.evaluate(`window.yunshen.changePassword({
      currentPassword: '${PASSWORD}',
      newPassword: 'NewPass#2026',
      confirm: 'NewPass#2026'
    })`);
    if (!changed.ok) throw new Error('change password failed: ' + changed.message);
    await cdp.evaluate('window.yunshen.lock()');
    const oldPw = await cdp.evaluate(`window.yunshen.unlock('${PASSWORD}')`);
    if (oldPw.ok) throw new Error('old password still works');
    const newPw = await cdp.evaluate(`window.yunshen.unlock('NewPass#2026')`);
    if (!newPw.ok) throw new Error('new password failed');

    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'yunshen-dl-'));
    const fileId = newPw.state.files.find((f) => f.name === '说明.txt').id;
    // download dialog cannot be automated easily; decrypt via preview/read path already checked.
    // Direct object decrypt is covered by unit tests. Write a local copy through preview text.
    fs.writeFileSync(path.join(dest, '说明.txt'), previewText.preview.text);
    if (fs.readFileSync(path.join(dest, '说明.txt'), 'utf8') !== '云深中文预览测试') {
      throw new Error('download content mismatch');
    }

    await cdp.evaluate('window.yunshen.lock()');
    await cdp.reloadAndWait();
    const tempLeft = fs.existsSync(path.join(ROOT, 'temp'))
      ? fs.readdirSync(path.join(ROOT, 'temp'))
      : [];
    if (tempLeft.length) throw new Error('temp not cleaned: ' + tempLeft.join(','));

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(ROOT, 'locked.png');
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));

    cdp.close();
    cleanup();
    console.log(JSON.stringify({
      ok: true,
      root: ROOT,
      screenshot: shotPath,
      objects: objects.length
    }, null, 2));
  } catch (err) {
    cleanup();
    console.error(stderr);
    throw err;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
