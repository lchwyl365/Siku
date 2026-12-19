const path = require('path');
const iconv = require('iconv-lite');
const mammoth = require('mammoth');
const WordExtractor = require('word-extractor');

const PREVIEW_LIMITS = {
  image: 80 * 1024 * 1024,
  pdf: 40 * 1024 * 1024,
  text: 8 * 1024 * 1024,
  word: 30 * 1024 * 1024,
  sheet: 30 * 1024 * 1024,
  slide: 40 * 1024 * 1024
};

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp']);
const TEXT_EXTS = new Set(['.txt', '.md', '.log', '.json', '.xml', '.sql', '.js', '.java']);
const WORD_EXTS = new Set(['.docx', '.doc']);
const SHEET_EXTS = new Set(['.xls', '.xlsx']);
const SLIDE_EXTS = new Set(['.ppt', '.pptx']);
const CSV_EXTS = new Set(['.csv']);
const CSV_PREVIEW_ROWS = 500;
const CSV_PREVIEW_COLS = 40;
const CSV_CELL_MAX = 500;

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp'
};

function previewKind(ext) {
  const e = (ext || '').toLowerCase();
  if (IMAGE_EXTS.has(e)) return 'image';
  if (e === '.pdf') return 'pdf';
  if (TEXT_EXTS.has(e)) return 'text';
  if (CSV_EXTS.has(e)) return 'csv';
  if (WORD_EXTS.has(e)) return 'word';
  if (SHEET_EXTS.has(e)) return 'spreadsheet';
  if (SLIDE_EXTS.has(e)) return 'presentation';
  return 'unsupported';
}

function limitFor(kind) {
  if (kind === 'spreadsheet' || kind === 'csv') return PREVIEW_LIMITS.sheet;
  if (kind === 'presentation') return PREVIEW_LIMITS.slide;
  return PREVIEW_LIMITS[kind] || 0;
}

function looksLikeUtf8(buf) {
  try {
    const text = buf.toString('utf8');
    const round = Buffer.from(text, 'utf8');
    return round.equals(buf) && !text.includes('\uFFFD');
  } catch {
    return false;
  }
}

function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return iconv.decode(buf, 'utf16-le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return iconv.decode(buf, 'utf16-be');
  }
  if (looksLikeUtf8(buf)) {
    return buf.toString('utf8');
  }
  if (iconv.encodingExists('gb18030')) {
    return iconv.decode(buf, 'gb18030');
  }
  return buf.toString('utf8');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((cell) => cell === '')) rows.pop();
  return rows;
}

function csvCellHtml(value, tag) {
  const text = String(value || '');
  const clipped = text.length > CSV_CELL_MAX ? `${text.slice(0, CSV_CELL_MAX)}…` : text;
  return `<${tag}>${escapeHtml(clipped) || '&nbsp;'}</${tag}>`;
}

function csvTableHtml(text) {
  const rows = parseCsv(text);
  if (!rows.length) {
    return { html: '<p class="preview-placeholder">（表格没有可显示的内容）</p>', truncated: false };
  }
  const shown = rows.slice(0, CSV_PREVIEW_ROWS);
  const widest = shown.reduce((max, row) => Math.max(max, row.length), 0);
  const colCount = Math.min(CSV_PREVIEW_COLS, widest || 1);
  const truncated = rows.length > CSV_PREVIEW_ROWS || widest > CSV_PREVIEW_COLS;
  const header = shown[0] || [];
  const body = shown.slice(1);
  const headHtml = `<tr>${Array.from({ length: colCount }, (_, i) => csvCellHtml(header[i] || '', 'th')).join('')}</tr>`;
  const bodyHtml = body.map((row) => `<tr>${Array.from({ length: colCount }, (_, i) => csvCellHtml(row[i] || '', 'td')).join('')}</tr>`).join('');
  const note = truncated
    ? `<p class="csv-note">预览显示前 ${shown.length} 行、前 ${colCount} 列。完整内容请下载后打开。</p>`
    : '';
  return {
    html: `${note}<div class="csv-wrap"><table class="csv-table"><thead>${headHtml}</thead><tbody>${bodyHtml}</tbody></table></div>`,
    truncated
  };
}

function paragraphsFromText(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const html = lines
    .map((line) => `<p>${escapeHtml(line) || '&nbsp;'}</p>`)
    .join('');
  return html || '<p>（文档没有可显示的正文）</p>';
}

async function convertDocx(buffer) {
  const result = await mammoth.convertToHtml({ buffer });
  const html = sanitizeHtml(result.value || '');
  if (!html.replace(/<[^>]+>/g, '').trim()) {
    throw new Error('EMPTY_DOC');
  }
  return html;
}

async function convertDoc(buffer) {
  const extractor = new WordExtractor();
  const doc = await extractor.extract(buffer);
  const body = (doc.getBody && doc.getBody()) || '';
  if (!String(body).trim()) {
    throw new Error('EMPTY_DOC');
  }
  return paragraphsFromText(body);
}

async function buildPreview(file, plain) {
  const kind = previewKind(file.ext);
  if (kind === 'unsupported') {
    return {
      kind: 'unsupported',
      message: '暂不支持预览，可下载后用其他程序打开'
    };
  }
  const limit = limitFor(kind);
  if (plain.length > limit) {
    return {
      kind: 'too-large',
      message: `文件超过预览上限（${Math.round(limit / 1024 / 1024)} MB），请下载后打开。`,
      limit
    };
  }
  if (kind === 'image') {
    return {
      kind: 'image',
      mime: MIME[file.ext] || 'application/octet-stream',
      dataBase64: plain.toString('base64')
    };
  }
  if (kind === 'pdf') {
    return {
      kind: 'pdf',
      dataBase64: plain.toString('base64')
    };
  }
  if (kind === 'text') {
    return {
      kind: 'text',
      text: decodeText(plain)
    };
  }
  if (kind === 'csv') {
    const table = csvTableHtml(decodeText(plain));
    return {
      kind: 'csv',
      html: table.html,
      truncated: table.truncated
    };
  }
  if (kind === 'word') {
    try {
      const html = file.ext === '.doc' ? await convertDoc(plain) : await convertDocx(plain);
      return { kind: 'word', html };
    } catch {
      const err = new Error('无法预览该文档，可尝试下载后用其他程序打开。');
      err.code = 'PREVIEW_FAILED';
      throw err;
    }
  }
  if (kind === 'spreadsheet' || kind === 'presentation') {
    return {
      kind,
      filename: file.name || ('preview' + file.ext),
      dataBase64: plain.toString('base64')
    };
  }
  return {
    kind: 'unsupported',
    message: '暂不支持预览，可下载后用其他程序打开'
  };
}

function limitsSummary() {
  return {
    imageMb: PREVIEW_LIMITS.image / 1024 / 1024,
    pdfMb: PREVIEW_LIMITS.pdf / 1024 / 1024,
    textMb: PREVIEW_LIMITS.text / 1024 / 1024,
    wordMb: PREVIEW_LIMITS.word / 1024 / 1024,
    sheetMb: PREVIEW_LIMITS.sheet / 1024 / 1024,
    slideMb: PREVIEW_LIMITS.slide / 1024 / 1024
  };
}

module.exports = {
  PREVIEW_LIMITS,
  previewKind,
  decodeText,
  buildPreview,
  limitsSummary,
  IMAGE_EXTS,
  TEXT_EXTS,
  SHEET_EXTS,
  SLIDE_EXTS,
  CSV_EXTS,
  parseCsv
};
