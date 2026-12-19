const fs = require('fs');
const path = require('path');
const { ensureDir, exists, rmrf } = require('./fsutil');
const { getDataDir, getObjectsDir, getTempDir } = require('./layout');
const vault = require('./vault');
const { zero } = require('./crypto');

const BACKUP_FORMAT = 'yunshen-backup';
const ALLOWED_PREFIXES = ['data/vault.meta', 'data/vault.meta.bak', 'data/index.enc', 'data/index.enc.bak', 'data/objects/'];

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return ~c >>> 0;
}

function zipStore(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    if (data.length > 0xffffffff) {
      const err = new Error('备份中有单个文件超过 4 GB，当前备份格式无法保存。');
      err.code = 'BACKUP_TOO_LARGE';
      throw err;
    }
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localFull = Buffer.concat([local, name, data]);
    locals.push(localFull);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }
  const centralDir = Buffer.concat(centrals);
  if (offset > 0xffffffff || centralDir.length > 0xffffffff || files.length > 0xffff) {
    const err = new Error('仓库过大，当前备份格式无法保存。');
    err.code = 'BACKUP_TOO_LARGE';
    throw err;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, end]);
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function readZip(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) {
    const err = new Error('备份文件不是有效的四库备份。');
    err.code = 'BAD_BACKUP';
    throw err;
  }
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      const err = new Error('备份文件目录损坏。');
      err.code = 'BAD_BACKUP';
      throw err;
    }
    const method = buf.readUInt16LE(offset + 10);
    const crc = buf.readUInt32LE(offset + 16);
    const size = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if (method !== 0) {
      const err = new Error('备份文件压缩方式不受支持。');
      err.code = 'BAD_BACKUP';
      throw err;
    }
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
      const err = new Error('备份文件内容损坏。');
      err.code = 'BAD_BACKUP';
      throw err;
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buf.subarray(dataStart, dataStart + size);
    if (data.length !== size || crc32(data) !== crc) {
      const err = new Error('备份文件校验失败，文件可能已损坏。');
      err.code = 'BAD_BACKUP';
      throw err;
    }
    entries.push({ name, data: Buffer.from(data) });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function assertSafeEntry(name) {
  const normalized = String(name || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
    const err = new Error('备份文件包含不安全路径，已拒绝还原。');
    err.code = 'BAD_BACKUP';
    throw err;
  }
  const allowed = normalized === 'yunshen-backup.json' || ALLOWED_PREFIXES.some((prefix) => (
    prefix.endsWith('/') ? normalized.startsWith(prefix) && !normalized.slice(prefix.length).includes('/') : normalized === prefix
  ));
  if (!allowed) {
    const err = new Error('备份文件包含无法识别的内容，已拒绝还原。');
    err.code = 'BAD_BACKUP';
    throw err;
  }
  return normalized;
}

function collectBackupFiles(root) {
  const files = [{
    name: 'yunshen-backup.json',
    data: Buffer.from(JSON.stringify({
      format: BACKUP_FORMAT,
      version: 1,
      encrypted: true
    }), 'utf8')
  }];
  const dataDir = getDataDir(root);
  const names = ['vault.meta', 'vault.meta.bak', 'index.enc', 'index.enc.bak'];
  for (const name of names) {
    const file = path.join(dataDir, name);
    if (exists(file)) files.push({ name: 'data/' + name, data: fs.readFileSync(file) });
  }
  const objectsDir = getObjectsDir(root);
  if (exists(objectsDir)) {
    for (const name of fs.readdirSync(objectsDir)) {
      const file = path.join(objectsDir, name);
      if (fs.statSync(file).isFile()) {
        files.push({ name: 'data/objects/' + name, data: fs.readFileSync(file) });
      }
    }
  }
  if (!files.some((f) => f.name === 'data/vault.meta') || !files.some((f) => f.name === 'data/index.enc')) {
    const err = new Error('仓库数据不完整，无法导出备份。');
    err.code = 'VAULT_INCOMPLETE';
    throw err;
  }
  return files;
}

function exportBackup(root, destPath) {
  if (!vault.isInitialized(root)) {
    const err = new Error('仓库尚未初始化，无法导出备份。');
    err.code = 'NOT_INIT';
    throw err;
  }
  const blob = zipStore(collectBackupFiles(root));
  fs.writeFileSync(destPath, blob);
  return { path: destPath, bytes: blob.length };
}

function directorySize(dir) {
  if (!exists(dir)) return 0;
  let total = 0;
  const walk = (current) => {
    let st;
    try {
      st = fs.lstatSync(current);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) {
      total += st.size;
      return;
    }
    if (!st.isDirectory()) return;
    let names = [];
    try {
      names = fs.readdirSync(current);
    } catch {
      return;
    }
    for (const name of names) walk(path.join(current, name));
  };
  walk(dir);
  return total;
}

function measureUsage(root, programRoot) {
  const skip = new Set(['data', 'temp', 'electron-data', '.git', 'release']);
  const programDir = programRoot || root;
  let programBytes = 0;
  if (exists(programDir)) {
    for (const name of fs.readdirSync(programDir)) {
      if (skip.has(name)) continue;
      programBytes += directorySize(path.join(programDir, name));
    }
  }
  return {
    programBytes,
    vaultBytes: directorySize(getDataDir(root))
  };
}

function restoreBackup(root, backupPath, password, options = {}) {
  if (!password) {
    const err = new Error('请输入原仓库密码。');
    err.code = 'NEED_PASSWORD';
    throw err;
  }
  if (vault.isInitialized(root) && !options.replace) {
    const err = new Error('当前已有仓库。还原会替换现有仓库，需要确认。');
    err.code = 'NEED_CONFIRM';
    throw err;
  }
  const entries = readZip(fs.readFileSync(backupPath));
  const manifestEntry = entries.find((item) => item.name === 'yunshen-backup.json');
  if (!manifestEntry) {
    const err = new Error('备份文件缺少格式说明，无法还原。');
    err.code = 'BAD_BACKUP';
    throw err;
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch {
    const err = new Error('备份文件格式说明损坏，无法还原。');
    err.code = 'BAD_BACKUP';
    throw err;
  }
  if (!manifest || manifest.format !== BACKUP_FORMAT || manifest.encrypted !== true) {
    const err = new Error('这不是四库加密备份。');
    err.code = 'BAD_BACKUP';
    throw err;
  }

  const tempDir = getTempDir(root);
  ensureDir(tempDir);
  const staging = fs.mkdtempSync(path.join(tempDir, 'restore-'));
  let opened = null;
  const dataDir = getDataDir(root);
  const oldDir = dataDir + '.restore-old';
  try {
    for (const entry of entries) {
      const name = assertSafeEntry(entry.name);
      if (name === 'yunshen-backup.json') continue;
      const dest = path.join(staging, name);
      ensureDir(path.dirname(dest));
      fs.writeFileSync(dest, entry.data);
    }
    opened = vault.unlockVault(staging, password);
    for (const file of opened.index.files) {
      vault.readObject(staging, opened.masterKey, file);
    }
    zero(opened.masterKey);
    opened = null;

    ensureDir(root);
    if (exists(oldDir)) rmrf(oldDir);
    if (exists(dataDir)) fs.renameSync(dataDir, oldDir);
    try {
      fs.renameSync(path.join(staging, 'data'), dataDir);
    } catch (err) {
      if (!exists(dataDir) && exists(oldDir)) fs.renameSync(oldDir, dataDir);
      throw err;
    }
    if (exists(oldDir)) rmrf(oldDir);
    vault.prepareTemp(root);
    vault.wipeTemp(root);
    return { ok: true };
  } catch (err) {
    if (opened && opened.masterKey) zero(opened.masterKey);
    if (err && err.code === 'BAD_PASSWORD') {
      const fail = new Error('密码错误，无法用这份备份还原。');
      fail.code = 'BAD_PASSWORD';
      throw fail;
    }
    throw err;
  } finally {
    rmrf(staging);
  }
}

module.exports = {
  exportBackup,
  restoreBackup,
  measureUsage,
  readZip
};
