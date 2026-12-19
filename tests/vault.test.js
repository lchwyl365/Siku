const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeRoot, writeSample, png1x1 } = require('./helpers');
const vault = require('../src/main/vault');
const { previewKind, decodeText, buildPreview } = require('../src/main/preview');

const PASSWORD = 'YunShen#2026';

describe('vault crypto and files', () => {
  let root;
  let masterKey;
  let index;

  before(() => {
    root = makeRoot();
    const opened = vault.setupVault(root, PASSWORD, PASSWORD);
    masterKey = opened.masterKey;
    index = opened.index;
  });

  after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rejects mismatched setup passwords and short passwords', () => {
    const other = makeRoot();
    assert.throws(() => vault.setupVault(other, 'short', 'short'), /8/);
    assert.throws(() => vault.setupVault(other, PASSWORD, PASSWORD + 'x'), /不一致/);
    fs.rmSync(other, { recursive: true, force: true });
  });

  it('does not store password plaintext in vault.meta', () => {
    const meta = fs.readFileSync(path.join(root, 'data', 'vault.meta'), 'utf8');
    assert.equal(meta.includes(PASSWORD), false);
    assert.equal(meta.includes('YunShen'), false);
  });

  it('unlocks with the right password and hides names from the wrong one', () => {
    const ok = vault.unlockVault(root, PASSWORD);
    assert.equal(ok.index.files.length, 0);
    assert.throws(() => vault.unlockVault(root, 'wrong-password'), /密码错误/);
  });

  it('uploads compresses and encrypts files including empty and Chinese names', async () => {
    const srcDir = makeRoot();
    const textPath = writeSample(srcDir, '说明.txt', '云深本地加密测试\n第二行');
    const emptyPath = writeSample(srcDir, 'empty.txt', '');
    const imgPath = writeSample(srcDir, '照片.png', png1x1());
    vault.addFileFromPath(root, masterKey, index, textPath, 'uncategorized');
    vault.addFileFromPath(root, masterKey, index, emptyPath, 'uncategorized');
    vault.addFileFromPath(root, masterKey, index, imgPath, 'uncategorized');

    const objects = fs.readdirSync(path.join(root, 'data', 'objects'));
    assert.equal(objects.length, 3);
    for (const name of objects) {
      assert.equal(name.includes('说明'), false);
      assert.equal(name.includes('照片'), false);
      const blob = fs.readFileSync(path.join(root, 'data', 'objects', name));
      assert.equal(blob.includes(Buffer.from('云深本地加密测试')), false);
      assert.equal(blob.subarray(0, 4).toString(), 'YS01');
    }
    const indexBlob = fs.readFileSync(path.join(root, 'data', 'index.enc'));
    assert.equal(indexBlob.includes(Buffer.from('说明.txt')), false);
    assert.equal(indexBlob.includes(Buffer.from('未分类')), false);

    const textFile = index.files.find((f) => f.name === '说明.txt');
    const restored = vault.readObject(root, masterKey, textFile);
    assert.equal(restored.toString('utf8'), '云深本地加密测试\n第二行');
    const emptyFile = index.files.find((f) => f.name === 'empty.txt');
    assert.equal(emptyFile.size, 0);
    assert.equal(vault.readObject(root, masterKey, emptyFile).length, 0);
    fs.rmSync(srcDir, { recursive: true, force: true });
  });

  it('keeps both files when uploading a duplicate name', () => {
    const srcDir = makeRoot();
    const again = writeSample(srcDir, '说明.txt', '另一份内容');
    assert.throws(
      () => vault.addFileFromPath(root, masterKey, index, again, 'uncategorized'),
      (err) => err.code === 'DUPLICATE'
    );
    vault.addFileFromPath(root, masterKey, index, again, 'uncategorized', 'keep');
    const names = index.files.filter((f) => f.originalName === '说明.txt').map((f) => f.name);
    assert.equal(names.includes('说明.txt'), true);
    assert.equal(names.includes('说明 (2).txt'), true);
    fs.rmSync(srcDir, { recursive: true, force: true });
  });

  it('creates categories, moves files, searches by name and category', () => {
    const cat = vault.createCategory(index, '合同');
    const file = index.files.find((f) => f.name === '照片.png');
    vault.moveFiles(index, [file.id], cat.id);
    vault.saveIndex(root, masterKey, index);
    const byName = vault.searchFiles(index, '照片');
    assert.equal(byName.length, 1);
    const byCat = vault.searchFiles(index, '合同');
    assert.equal(byCat.some((f) => f.name === '照片.png'), true);
    const miss = vault.searchFiles(index, '不存在的关键字xyz');
    assert.equal(miss.length, 0);
    const byAll = vault.searchFiles(index, '全部文件');
    assert.equal(byAll.length, index.files.length);
    assert.equal(byAll.some((f) => f.name === '照片.png'), true);
    const byAllPart = vault.searchFiles(index, '全部');
    assert.equal(byAllPart.length, index.files.length);
    const byUncat = vault.searchFiles(index, '未分类');
    assert.equal(byUncat.some((f) => f.name === '照片.png'), false);
    assert.equal(byUncat.some((f) => f.name === '说明.txt'), true);
    assert.equal(byUncat.every((f) => f.categoryId === 'uncategorized'), true);
    vault.renameCategory(index, cat.id, '合同材料');
    assert.equal(vault.publicState(index).files.find((f) => f.id === file.id).categoryName, '合同材料');
  });

  it('deletes a category without deleting files', () => {
    const cat = index.categories.find((c) => c.name === '合同材料');
    const before = index.files.length;
    vault.deleteCategory(index, cat.id);
    vault.saveIndex(root, masterKey, index);
    assert.equal(index.files.length, before);
    const moved = index.files.find((f) => f.name === '照片.png');
    assert.equal(moved.categoryId, 'uncategorized');
  });

  it('changes password so the old one fails and files still decrypt', () => {
    vault.changePassword(root, masterKey, PASSWORD, 'NewPass#2026', 'NewPass#2026');
    assert.throws(() => vault.unlockVault(root, PASSWORD), /密码错误/);
    const opened = vault.unlockVault(root, 'NewPass#2026');
    const file = opened.index.files.find((f) => f.name === '说明.txt');
    const plain = vault.readObject(root, opened.masterKey, file);
    assert.equal(plain.toString('utf8'), '云深本地加密测试\n第二行');
  });

  it('deletes files from index and objects', () => {
    const opened = vault.unlockVault(root, 'NewPass#2026');
    const target = opened.index.files.find((f) => f.name === 'empty.txt');
    const objectFile = path.join(root, 'data', 'objects', target.objectId);
    vault.deleteFiles(root, opened.masterKey, opened.index, [target.id]);
    assert.equal(opened.index.files.some((f) => f.id === target.id), false);
    assert.equal(fs.existsSync(objectFile), false);
    const again = vault.unlockVault(root, 'NewPass#2026');
    assert.equal(again.index.files.some((f) => f.name === 'empty.txt'), false);
  });

  it('downloads restore original bytes to a chosen folder', () => {
    const opened = vault.unlockVault(root, 'NewPass#2026');
    const file = opened.index.files.find((f) => f.name === '说明.txt');
    const destDir = makeRoot();
    const dest = path.join(destDir, vault.safeDownloadName(file.name));
    vault.writeDownload(dest, vault.readObject(root, opened.masterKey, file));
    assert.equal(fs.readFileSync(dest, 'utf8'), '云深本地加密测试\n第二行');
    fs.rmSync(destDir, { recursive: true, force: true });
  });

  it('opens a copied vault directory with the same password', () => {
    const copyRoot = makeRoot();
    fs.cpSync(path.join(root, 'data'), path.join(copyRoot, 'data'), { recursive: true });
    const opened = vault.unlockVault(copyRoot, 'NewPass#2026');
    assert.equal(opened.index.files.some((f) => f.name === '说明.txt'), true);
    fs.rmSync(copyRoot, { recursive: true, force: true });
  });

  it('detects tampered ciphertext', () => {
    const opened = vault.unlockVault(root, 'NewPass#2026');
    const file = opened.index.files.find((f) => f.name === '说明.txt');
    const objectFile = path.join(root, 'data', 'objects', file.objectId);
    const blob = fs.readFileSync(objectFile);
    blob[blob.length - 1] ^= 0xff;
    fs.writeFileSync(objectFile, blob);
    assert.throws(() => vault.readObject(root, opened.masterKey, file), /损坏|解密失败/);
  });

  it('recovers index from backup when primary is truncated', () => {
    const recRoot = makeRoot();
    const opened = vault.setupVault(recRoot, PASSWORD, PASSWORD);
    const src = makeRoot();
    vault.addFileFromPath(recRoot, opened.masterKey, opened.index, writeSample(src, 'a.txt', 'hello'), 'uncategorized');
    vault.addFileFromPath(recRoot, opened.masterKey, opened.index, writeSample(src, 'b.txt', 'world'), 'uncategorized');
    assert.equal(fs.existsSync(path.join(recRoot, 'data', 'index.enc.bak')), true);
    fs.writeFileSync(path.join(recRoot, 'data', 'index.enc'), Buffer.from('broken'));
    const recovered = vault.unlockVault(recRoot, PASSWORD);
    assert.equal(recovered.index.files.length >= 1, true);
    fs.rmSync(recRoot, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  });
});

describe('system category search', () => {
  it('matches 全部文件, 全部, 未分类 and user category names', () => {
    const root = makeRoot();
    const opened = vault.setupVault(root, PASSWORD, PASSWORD);
    const src = makeRoot();
    vault.addFileFromPath(root, opened.masterKey, opened.index, writeSample(src, '照片.png', png1x1()), 'uncategorized');
    vault.addFileFromPath(root, opened.masterKey, opened.index, writeSample(src, '说明.txt', '合同草稿'), 'uncategorized');
    const cat = vault.createCategory(opened.index, '合同');
    const photo = opened.index.files.find((f) => f.name === '照片.png');
    vault.moveFiles(opened.index, [photo.id], cat.id);

    const byUserCat = vault.searchFiles(opened.index, '合同');
    assert.equal(byUserCat.some((f) => f.name === '照片.png'), true);

    const byAllName = vault.searchFiles(opened.index, '全部文件');
    assert.equal(byAllName.length, 2);
    assert.equal(byAllName.some((f) => f.name === '照片.png'), true);

    const byAllPart = vault.searchFiles(opened.index, '全部');
    assert.equal(byAllPart.length, 2);
    assert.equal(byAllPart.some((f) => f.name === '照片.png'), true);

    const byUncat = vault.searchFiles(opened.index, '未分类');
    assert.equal(byUncat.some((f) => f.name === '说明.txt'), true);
    assert.equal(byUncat.some((f) => f.name === '照片.png'), false);

    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  });
});

describe('preview helpers', () => {
  it('classifies preview types', () => {
    assert.equal(previewKind('.png'), 'image');
    assert.equal(previewKind('.pdf'), 'pdf');
    assert.equal(previewKind('.txt'), 'text');
    assert.equal(previewKind('.docx'), 'word');
    assert.equal(previewKind('.doc'), 'word');
    assert.equal(previewKind('.xlsx'), 'spreadsheet');
    assert.equal(previewKind('.xls'), 'spreadsheet');
    assert.equal(previewKind('.pptx'), 'presentation');
    assert.equal(previewKind('.ppt'), 'presentation');
    assert.equal(previewKind('.sql'), 'text');
    assert.equal(previewKind('.js'), 'text');
    assert.equal(previewKind('.java'), 'text');
  });

  it('decodes utf8 and gb18030 Chinese text', () => {
    const utf = decodeText(Buffer.from('中文预览', 'utf8'));
    assert.equal(utf, '中文预览');
    const iconv = require('iconv-lite');
    const gbk = decodeText(iconv.encode('合同文本', 'gb18030'));
    assert.equal(gbk, '合同文本');
  });

  it('builds text and image previews and rejects oversized text', async () => {
    const text = await buildPreview({ ext: '.txt', name: 'a.txt' }, Buffer.from('你好云深', 'utf8'));
    assert.equal(text.kind, 'text');
    assert.equal(text.text, '你好云深');
    const image = await buildPreview({ ext: '.png', name: 'a.png' }, png1x1());
    assert.equal(image.kind, 'image');
    const big = await buildPreview({ ext: '.txt', name: 'big.txt' }, Buffer.alloc(9 * 1024 * 1024, 65));
    assert.equal(big.kind, 'too-large');
  });
});
