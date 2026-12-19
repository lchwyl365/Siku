const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeDocx, makePdf } = require('./helpers');
const { buildPreview } = require('../src/main/preview');

describe('document preview conversion', () => {
  it('extracts readable docx paragraphs', async () => {
    const preview = await buildPreview(
      { ext: '.docx', name: '合同.docx' },
      makeDocx('这是一份可阅读的合同正文')
    );
    assert.equal(preview.kind, 'word');
    assert.match(preview.html, /这是一份可阅读的合同正文/);
  });

  it('extracts readable .doc body text', async () => {
    const buf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.doc'));
    const preview = await buildPreview({ ext: '.doc', name: 'sample.doc' }, buf);
    assert.equal(preview.kind, 'word');
    assert.match(preview.html, /My name is Ryan/);
    assert.match(preview.html, /several paragraphs/);
  });

  it('renders csv as an escaped html table', async () => {
    const preview = await buildPreview(
      { ext: '.csv', name: '清单.csv' },
      Buffer.from('品名,备注\n茶叶,<b>库存</b>\n', 'utf8')
    );
    assert.equal(preview.kind, 'csv');
    assert.match(preview.html, /茶叶/);
    assert.match(preview.html, /&lt;b&gt;库存&lt;\/b&gt;/);
    assert.equal(preview.html.includes('<b>库存</b>'), false);
  });

  it('decodes sql, js and java as text including gb18030', async () => {
    const iconv = require('iconv-lite');
    const sql = await buildPreview({ ext: '.sql', name: '查询.sql' }, iconv.encode('select 云深;', 'gb18030'));
    const js = await buildPreview({ ext: '.js', name: '脚本.js' }, Buffer.from('const 名称 = "云深";', 'utf8'));
    const java = await buildPreview({ ext: '.java', name: 'Main.java' }, Buffer.from('class Main { /* 云深 */ }', 'utf8'));
    const txt = await buildPreview({ ext: '.txt', name: '说明.txt' }, Buffer.from('文本仍可预览', 'utf8'));
    assert.equal(sql.kind, 'text');
    assert.equal(sql.text, 'select 云深;');
    assert.equal(js.text.includes('云深'), true);
    assert.equal(java.text.includes('云深'), true);
    assert.equal(txt.text, '文本仍可预览');
  });

  it('keeps spreadsheet and presentation bytes for local table and slide preview', async () => {
    const xlsx = await buildPreview({ ext: '.xlsx', name: '表.xlsx' }, Buffer.from('PK-xlsx'));
    const xls = await buildPreview({ ext: '.xls', name: '表.xls' }, fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.xls')));
    const pptx = await buildPreview({ ext: '.pptx', name: '片.pptx' }, Buffer.from('PK-pptx'));
    const ppt = await buildPreview({ ext: '.ppt', name: '片.ppt' }, fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.ppt')));
    assert.equal(xlsx.kind, 'spreadsheet');
    assert.equal(xls.kind, 'spreadsheet');
    assert.equal(pptx.kind, 'presentation');
    assert.equal(ppt.kind, 'presentation');
    assert.equal(Buffer.from(xls.dataBase64, 'base64').subarray(0, 4).toString('hex'), 'd0cf11e0');
  });

  it('keeps pdf bytes for local rendering', async () => {
    const pdf = makePdf('YunShen PDF');
    const preview = await buildPreview({ ext: '.pdf', name: 'a.pdf' }, pdf);
    assert.equal(preview.kind, 'pdf');
    const restored = Buffer.from(preview.dataBase64, 'base64');
    assert.equal(restored.subarray(0, 5).toString(), '%PDF-');
  });
});
