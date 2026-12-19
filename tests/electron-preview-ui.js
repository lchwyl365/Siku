const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { makeDocx, makePdf, png1x1 } = require('./helpers');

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
  fs.writeFileSync(path.join(SRC, '照片.png'), png1x1());
  fs.writeFileSync(path.join(SRC, '文档.docx'), makeDocx('合同正文可以阅读'));
  fs.writeFileSync(path.join(SRC, '资料.pdf'), makePdf('YunShen'));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.doc'), path.join(SRC, '旧文档.doc'));
  fs.writeFileSync(path.join(SRC, '表格.xlsx'), 'not-a-real-xlsx');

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
    await cdp.shot('01-setup.png');

    await cdp.evaluate(`(async () => {
      document.getElementById('setup-password').value = '${PASSWORD}';
      document.getElementById('setup-confirm').value = '${PASSWORD}';
      document.getElementById('btn-setup').click();
      await new Promise(r => setTimeout(r, 800));
    })()`);
    await cdp.shot('02-empty-main.png');

    const upload = await cdp.evaluate(`window.yunshen.uploadPaths(${JSON.stringify([
      path.join(SRC, '说明.txt'),
      path.join(SRC, '照片.png'),
      path.join(SRC, '文档.docx'),
      path.join(SRC, '资料.pdf'),
      path.join(SRC, '旧文档.doc'),
      path.join(SRC, '表格.xlsx')
    ])}, 'uncategorized', {})`);
    if (!upload.ok) throw new Error('upload failed');
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(900);
    await cdp.send('Runtime.enable');
    await cdp.shot('03-file-list.png');

    async function openNamed(name) {
      await cdp.evaluate(`(async () => {
        const rows = [...document.querySelectorAll('#file-body tr')];
        const row = rows.find(r => r.innerText.includes(${JSON.stringify(name)}));
        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await new Promise(r => setTimeout(r, 900));
      })()`);
    }

    await openNamed('说明.txt');
    const textPreview = await cdp.evaluate('document.getElementById("preview-body").innerText');
    if (!textPreview.includes('云深中文预览测试')) throw new Error('text ui preview failed: ' + textPreview);
    await cdp.shot('04-preview-text.png');
    await cdp.evaluate('document.getElementById("btn-back").click()');
    await sleep(300);

    await openNamed('照片.png');
    const imgOk = await cdp.evaluate('!!document.getElementById("preview-image")');
    if (!imgOk) throw new Error('image ui preview failed');
    await cdp.shot('05-preview-image.png');
    await cdp.evaluate('document.getElementById("btn-back").click()');
    await sleep(300);

    await openNamed('资料.pdf');
    await sleep(800);
    const pdfOk = await cdp.evaluate('!!document.querySelector(".pdf-page canvas")');
    if (!pdfOk) {
      const body = await cdp.evaluate('document.getElementById("preview-body").innerText + document.getElementById("toast").innerText');
      throw new Error('pdf ui preview failed: ' + body);
    }
    const pageLabel = await cdp.evaluate('document.getElementById("page-label").textContent');
    if (!/1\s*\/\s*2/.test(pageLabel)) throw new Error('pdf page label: ' + pageLabel);
    await cdp.evaluate('document.getElementById("btn-next-page").click()');
    await sleep(500);
    const page2 = await cdp.evaluate('document.getElementById("page-label").textContent');
    if (!/2\s*\/\s*2/.test(page2)) throw new Error('pdf page 2 failed: ' + page2);
    await cdp.shot('06-preview-pdf.png');
    await cdp.evaluate('document.getElementById("btn-back").click()');
    await sleep(300);

    await openNamed('文档.docx');
    const docxText = await cdp.evaluate('document.getElementById("preview-body").innerText');
    if (!docxText.includes('合同正文可以阅读')) throw new Error('docx ui preview failed: ' + docxText);
    await cdp.shot('07-preview-docx.png');
    await cdp.evaluate('document.getElementById("btn-back").click()');
    await sleep(300);

    await openNamed('旧文档.doc');
    const docText = await cdp.evaluate('document.getElementById("preview-body").innerText');
    if (!docText.includes('My name is Ryan')) throw new Error('doc ui preview failed: ' + docText);
    await cdp.shot('08-preview-doc.png');
    await cdp.evaluate('document.getElementById("btn-back").click()');
    await sleep(300);

    await openNamed('表格.xlsx');
    await sleep(300);
    const modal = await cdp.evaluate('document.getElementById("modal-body").innerText');
    if (!/暂不支持预览/.test(modal) && !/下载/.test(modal)) {
      throw new Error('unsupported preview prompt missing: ' + modal);
    }
    await cdp.shot('09-unsupported.png');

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
