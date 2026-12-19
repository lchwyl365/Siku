const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeRoot, writeSample } = require('./helpers');
const vault = require('../src/main/vault');
const backup = require('../src/main/backup');

const PASSWORD = 'YunShen#2026';

describe('encrypted backup and restore', () => {
  it('exports ciphertext and restores files and categories with the original password', () => {
    const source = makeRoot();
    const other = makeRoot();
    const srcDir = makeRoot();
    const opened = vault.setupVault(source, PASSWORD, PASSWORD);
    const cat = vault.createCategory(opened.index, '合同');
    const textPath = writeSample(srcDir, '说明.txt', '云深备份还原正文');
    const binPath = path.join(srcDir, '附件.bin');
    const originalText = fs.readFileSync(textPath);
    const originalBin = Buffer.from([0, 1, 2, 250, 251, 252, 13, 10, 0, 9]);
    fs.writeFileSync(binPath, originalBin);
    vault.addFileFromPath(source, opened.masterKey, opened.index, textPath, cat.id);
    vault.addFileFromPath(source, opened.masterKey, opened.index, binPath, cat.id);
    vault.saveIndex(source, opened.masterKey, opened.index);

    const backupPath = path.join(srcDir, '云深备份.ysbak');
    backup.exportBackup(source, backupPath);
    const blob = fs.readFileSync(backupPath);
    assert.equal(blob.includes(Buffer.from('云深备份还原正文')), false);
    assert.equal(blob.includes(Buffer.from('说明.txt')), false);
    assert.equal(blob.includes(Buffer.from('合同')), false);
    assert.equal(blob.includes(Buffer.from(PASSWORD)), false);

    assert.throws(
      () => backup.restoreBackup(source, backupPath, PASSWORD, { replace: false }),
      (err) => err.code === 'NEED_CONFIRM'
    );

    backup.restoreBackup(other, backupPath, PASSWORD, { replace: false });
    const restored = vault.unlockVault(other, PASSWORD);
    const file = restored.index.files.find((item) => item.name === '说明.txt');
    assert.ok(file);
    assert.equal(vault.categoryById(restored.index, file.categoryId).name, '合同');
    const restoredText = vault.readObject(other, restored.masterKey, file);
    assert.equal(Buffer.compare(restoredText, originalText), 0);
    const bin = restored.index.files.find((item) => item.name === '附件.bin');
    assert.ok(bin);
    assert.equal(Buffer.compare(vault.readObject(other, restored.masterKey, bin), originalBin), 0);

    const usage = backup.measureUsage(other);
    assert.equal(usage.vaultBytes > 0, true);
    assert.equal(typeof usage.programBytes, 'number');

    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  });

  it('rejects a wrong password and leaves the current vault unchanged', () => {
    const source = makeRoot();
    const current = makeRoot();
    const srcDir = makeRoot();
    const opened = vault.setupVault(source, PASSWORD, PASSWORD);
    vault.addFileFromPath(source, opened.masterKey, opened.index, writeSample(srcDir, 'a.txt', '备份内容'), 'uncategorized');
    vault.saveIndex(source, opened.masterKey, opened.index);
    const backupPath = path.join(srcDir, 'backup.ysbak');
    backup.exportBackup(source, backupPath);

    const currentOpened = vault.setupVault(current, PASSWORD, PASSWORD);
    vault.addFileFromPath(current, currentOpened.masterKey, currentOpened.index, writeSample(srcDir, 'keep.txt', '当前仓库'), 'uncategorized');
    vault.saveIndex(current, currentOpened.masterKey, currentOpened.index);

    assert.throws(
      () => backup.restoreBackup(current, backupPath, 'wrong-password', { replace: true }),
      /密码错误/
    );
    const again = vault.unlockVault(current, PASSWORD);
    assert.equal(again.index.files.some((file) => file.name === 'keep.txt'), true);
    assert.equal(again.index.files.some((file) => file.name === 'a.txt'), false);

    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(current, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
});
