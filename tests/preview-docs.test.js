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

  it('keeps pdf bytes for local rendering', async () => {
    const pdf = makePdf('YunShen PDF');
    const preview = await buildPreview({ ext: '.pdf', name: 'a.pdf' }, pdf);
    assert.equal(preview.kind, 'pdf');
    const restored = Buffer.from(preview.dataBase64, 'base64');
    assert.equal(restored.subarray(0, 5).toString(), '%PDF-');
  });
});
