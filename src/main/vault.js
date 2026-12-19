const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  createVaultMeta,
  unwrapMasterKey,
  rewrapMeta,
  encryptBuffer,
  decryptBuffer,
  zero
} = require('./crypto');
const { compress, decompress, ALG_DEFLATE } = require('./compress');
const {
  ensureDir,
  exists,
  writeFileAtomic,
  copyIfExists,
  rmrf,
  freeBytes,
  isDiskFullError,
  isPermissionError
} = require('./fsutil');
const { getDataDir, getObjectsDir, getTempDir } = require('./layout');

const UNCATEGORIZED_ID = 'uncategorized';
const ALL_ID = 'all';
const CATEGORY_NAME_MAX = 32;
const INDEX_AAD = Buffer.from('yunshen-index');
const OBJECT_AAD_PREFIX = 'yunshen-object:';

function metaPath(root) {
  return path.join(getDataDir(root), 'vault.meta');
}
function metaBakPath(root) {
  return path.join(getDataDir(root), 'vault.meta.bak');
}
function indexPath(root) {
  return path.join(getDataDir(root), 'index.enc');
}
function indexBakPath(root) {
  return path.join(getDataDir(root), 'index.enc.bak');
}
function objectPath(root, objectId) {
  return path.join(getObjectsDir(root), objectId);
}

function emptyIndex() {
  return {
    version: 1,
    categories: [
      { id: UNCATEGORIZED_ID, name: '未分类', system: true }
    ],
    files: [],
    settings: {
      autoLock: true,
      autoLockMinutes: 15
    }
  };
}

function isInitialized(root) {
  return exists(metaPath(root)) || exists(metaBakPath(root));
}

function readJsonSafe(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return JSON.parse(raw);
}

function loadMeta(root) {
  const candidates = [metaPath(root), metaBakPath(root)];
  let lastErr = null;
  for (const file of candidates) {
    if (!exists(file)) continue;
    try {
      const meta = readJsonSafe(file);
      if (!meta || !meta.salt || !meta.wrappedKey || !meta.iterations) {
        throw new Error('CORRUPT');
      }
      return meta;
    } catch (err) {
      lastErr = err;
    }
  }
  const err = new Error('仓库校验信息损坏，无法打开。');
  err.code = 'META_CORRUPT';
  err.cause = lastErr;
  throw err;
}

function saveMeta(root, meta) {
  ensureDir(getDataDir(root));
  const dest = metaPath(root);
  const bak = metaBakPath(root);
  if (exists(dest)) {
    copyIfExists(dest, bak);
  }
  writeFileAtomic(dest, Buffer.from(JSON.stringify(meta, null, 2), 'utf8'));
}

function encryptIndex(masterKey, index) {
  const json = Buffer.from(JSON.stringify(index), 'utf8');
  return encryptBuffer(masterKey, json, INDEX_AAD);
}

function decryptIndex(masterKey, blob) {
  const json = decryptBuffer(masterKey, blob, INDEX_AAD);
  const index = JSON.parse(json.toString('utf8'));
  if (!index || !Array.isArray(index.files) || !Array.isArray(index.categories)) {
    throw new Error('CORRUPT');
  }
  if (!index.settings) {
    index.settings = { autoLock: true, autoLockMinutes: 15 };
  }
  return index;
}

function readIndexBlob(root) {
  const primary = indexPath(root);
  const bak = indexBakPath(root);
  if (exists(primary)) {
    return { blob: fs.readFileSync(primary), source: 'primary' };
  }
  if (exists(bak)) {
    return { blob: fs.readFileSync(bak), source: 'bak' };
  }
  return null;
}

function saveIndex(root, masterKey, index) {
  ensureDir(getDataDir(root));
  const dest = indexPath(root);
  const bak = indexBakPath(root);
  const blob = encryptIndex(masterKey, index);
  if (exists(dest)) {
    copyIfExists(dest, bak);
  }
  writeFileAtomic(dest, blob);
}

function loadIndex(root, masterKey) {
  const found = readIndexBlob(root);
  if (!found) {
    const index = emptyIndex();
    saveIndex(root, masterKey, index);
    return index;
  }
  try {
    return decryptIndex(masterKey, found.blob);
  } catch (primaryErr) {
    if (exists(indexBakPath(root))) {
      try {
        const bakBlob = fs.readFileSync(indexBakPath(root));
        const index = decryptIndex(masterKey, bakBlob);
        writeFileAtomic(indexPath(root), bakBlob);
        return index;
      } catch {
        // fall through
      }
    }
    const err = new Error('加密索引损坏，无法打开仓库。可能是数据损坏，而不是密码错误。');
    err.code = 'INDEX_CORRUPT';
    err.cause = primaryErr;
    throw err;
  }
}

function validatePassword(password) {
  if (typeof password !== 'string') return '请输入密码。';
  if (password.length < 8) return '密码最短 8 位。';
  if (password.length > 128) return '密码过长。';
  return null;
}

function setupVault(root, password, confirm) {
  const pwErr = validatePassword(password);
  if (pwErr) {
    const err = new Error(pwErr);
    err.code = 'INVALID_PASSWORD';
    throw err;
  }
  if (password !== confirm) {
    const err = new Error('两次输入的密码不一致，未创建仓库。');
    err.code = 'PASSWORD_MISMATCH';
    throw err;
  }
  if (isInitialized(root)) {
    const err = new Error('仓库已经初始化。');
    err.code = 'ALREADY_INIT';
    throw err;
  }
  ensureDir(getDataDir(root));
  ensureDir(getObjectsDir(root));
  ensureDir(getTempDir(root));
  const { meta, masterKey } = createVaultMeta(password);
  try {
    saveMeta(root, meta);
    const index = emptyIndex();
    saveIndex(root, masterKey, index);
    return { masterKey, index, meta };
  } catch (err) {
    zero(masterKey);
    throw err;
  }
}

function unlockVault(root, password) {
  if (!isInitialized(root)) {
    const err = new Error('仓库尚未初始化。');
    err.code = 'NOT_INIT';
    throw err;
  }
  let meta;
  try {
    meta = loadMeta(root);
  } catch (err) {
    throw err;
  }
  let masterKey;
  try {
    masterKey = unwrapMasterKey(password, meta);
  } catch (err) {
    if (err.code === 'BAD_PASSWORD' || err.message === 'BAD_PASSWORD') {
      const fail = new Error('密码错误，无法解锁。');
      fail.code = 'BAD_PASSWORD';
      throw fail;
    }
    const corrupt = new Error('仓库校验信息损坏，无法打开。');
    corrupt.code = 'META_CORRUPT';
    throw corrupt;
  }
  try {
    const index = loadIndex(root, masterKey);
    return { masterKey, index, meta };
  } catch (err) {
    zero(masterKey);
    throw err;
  }
}

function changePassword(root, masterKey, currentPassword, newPassword, confirm) {
  const meta = loadMeta(root);
  try {
    const check = unwrapMasterKey(currentPassword, meta);
    const same = check.length === masterKey.length && crypto.timingSafeEqual(check, masterKey);
    zero(check);
    if (!same) {
      const err = new Error('当前密码不正确。');
      err.code = 'BAD_PASSWORD';
      throw err;
    }
  } catch (err) {
    if (err.code === 'BAD_PASSWORD') throw err;
    const fail = new Error('当前密码不正确。');
    fail.code = 'BAD_PASSWORD';
    throw fail;
  }
  const pwErr = validatePassword(newPassword);
  if (pwErr) {
    const err = new Error(pwErr);
    err.code = 'INVALID_PASSWORD';
    throw err;
  }
  if (newPassword !== confirm) {
    const err = new Error('两次输入的新密码不一致。');
    err.code = 'PASSWORD_MISMATCH';
    throw err;
  }
  const next = rewrapMeta(meta, masterKey, newPassword);
  saveMeta(root, next);
  return next;
}

function categoryById(index, id) {
  return index.categories.find((c) => c.id === id) || null;
}

function categoryName(index, id) {
  const cat = categoryById(index, id);
  return cat ? cat.name : '未分类';
}

function normalizeCategoryName(name) {
  return String(name || '').trim();
}

function assertCategoryName(index, name, exceptId) {
  const trimmed = normalizeCategoryName(name);
  if (!trimmed) {
    const err = new Error('分类名称不能为空。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  if (trimmed.length > CATEGORY_NAME_MAX) {
    const err = new Error('分类名称不能超过 32 个字符。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  if (trimmed === '全部文件' || trimmed === '未分类') {
    const err = new Error('不能使用系统分类名称。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  const dup = index.categories.find(
    (c) => c.name === trimmed && c.id !== exceptId
  );
  if (dup) {
    const err = new Error('分类名称已存在。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  return trimmed;
}

function createCategory(index, name) {
  const trimmed = assertCategoryName(index, name);
  const cat = { id: crypto.randomUUID(), name: trimmed, system: false };
  index.categories.push(cat);
  return cat;
}

function renameCategory(index, id, name) {
  const cat = categoryById(index, id);
  if (!cat || cat.system) {
    const err = new Error('不能重命名该分类。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  cat.name = assertCategoryName(index, name, id);
  return cat;
}

function deleteCategory(index, id) {
  const cat = categoryById(index, id);
  if (!cat || cat.system || cat.id === UNCATEGORIZED_ID) {
    const err = new Error('系统分类不能删除。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  let moved = 0;
  for (const file of index.files) {
    if (file.categoryId === id) {
      file.categoryId = UNCATEGORIZED_ID;
      moved += 1;
    }
  }
  index.categories = index.categories.filter((c) => c.id !== id);
  return { moved };
}

function uniqueDisplayName(index, originalName) {
  const names = new Set(index.files.map((f) => f.name));
  if (!names.has(originalName)) return originalName;
  const ext = path.extname(originalName);
  const base = originalName.slice(0, originalName.length - ext.length);
  let i = 2;
  while (names.has(`${base} (${i})${ext}`)) i += 1;
  return `${base} (${i})${ext}`;
}

function fileExt(name) {
  const ext = path.extname(name || '').toLowerCase();
  return ext || '';
}

function typeLabel(ext) {
  if (!ext) return '文件';
  return ext.replace(/^\./, '').toUpperCase();
}

function publicFile(index, file) {
  return {
    id: file.id,
    name: file.name,
    categoryId: file.categoryId,
    categoryName: categoryName(index, file.categoryId),
    ext: file.ext,
    type: typeLabel(file.ext),
    size: file.size,
    addedAt: file.addedAt
  };
}

function publicState(index) {
  const counts = {};
  for (const cat of index.categories) counts[cat.id] = 0;
  for (const file of index.files) {
    counts[file.categoryId] = (counts[file.categoryId] || 0) + 1;
  }
  return {
    categories: index.categories.map((c) => ({
      id: c.id,
      name: c.name,
      system: !!c.system,
      count: counts[c.id] || 0
    })),
    files: index.files.map((f) => publicFile(index, f)),
    settings: {
      autoLock: index.settings.autoLock !== false,
      autoLockMinutes: index.settings.autoLockMinutes || 15
    },
    total: index.files.length
  };
}

function findFile(index, id) {
  return index.files.find((f) => f.id === id) || null;
}

function ensureSpace(root, needed) {
  const free = freeBytes(getDataDir(root));
  if (free != null && free < needed + 1024 * 1024) {
    const err = new Error('磁盘空间不足，无法完成本次写入。');
    err.code = 'ENOSPC';
    throw err;
  }
}

function mapWriteError(err) {
  if (isDiskFullError(err)) {
    const e = new Error('磁盘空间不足，无法完成本次写入。');
    e.code = 'ENOSPC';
    return e;
  }
  if (isPermissionError(err)) {
    const e = new Error('仓库目录不可写，请将云深放到有写入权限的位置。');
    e.code = 'EACCES';
    return e;
  }
  return err;
}

function storeObject(root, masterKey, objectId, plain) {
  const packed = compress(plain);
  const aad = Buffer.from(OBJECT_AAD_PREFIX + objectId);
  const blob = encryptBuffer(masterKey, packed.data, aad);
  ensureSpace(root, blob.length);
  const dest = objectPath(root, objectId);
  const tmp = dest + '.part';
  try {
    writeFileAtomic(tmp, blob);
    if (exists(dest)) fs.unlinkSync(dest);
    fs.renameSync(tmp, dest);
  } catch (err) {
    try { if (exists(tmp)) fs.unlinkSync(tmp); } catch {}
    throw mapWriteError(err);
  }
  return { compression: packed.algorithm, blobSize: blob.length };
}

function readObject(root, masterKey, file) {
  const dest = objectPath(root, file.objectId);
  if (!exists(dest)) {
    const err = new Error('密文文件缺失，无法读取。');
    err.code = 'OBJECT_MISSING';
    throw err;
  }
  try {
    const blob = fs.readFileSync(dest);
    const aad = Buffer.from(OBJECT_AAD_PREFIX + file.objectId);
    const packed = decryptBuffer(masterKey, blob, aad);
    const plain = decompress(packed);
    if (plain.length !== file.size) {
      const err = new Error('文件校验失败，内容可能已损坏。');
      err.code = 'OBJECT_CORRUPT';
      throw err;
    }
    return plain;
  } catch (err) {
    if (err.code === 'OBJECT_MISSING' || err.code === 'OBJECT_CORRUPT') throw err;
    const fail = new Error('文件解密失败或已损坏。');
    fail.code = 'OBJECT_CORRUPT';
    throw fail;
  }
}

function addFileFromPath(root, masterKey, index, filePath, categoryId, duplicateMode) {
  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) {
    const err = new Error('首版不支持文件夹上传，请改为选择文件。');
    err.code = 'IS_DIRECTORY';
    throw err;
  }
  if (!stat.isFile()) {
    const err = new Error('无法读取该路径。');
    err.code = 'UNREADABLE';
    throw err;
  }
  const originalName = path.basename(filePath);
  const existsSame = index.files.some((f) => f.name === originalName || f.originalName === originalName);
  let displayName = originalName;
  if (existsSame) {
    if (duplicateMode === 'cancel') {
      const err = new Error('已取消本次上传。');
      err.code = 'DUPLICATE_CANCEL';
      throw err;
    }
    if (duplicateMode !== 'keep') {
      const err = new Error('同名文件已存在。');
      err.code = 'DUPLICATE';
      err.fileName = originalName;
      throw err;
    }
    displayName = uniqueDisplayName(index, originalName);
  }
  let catId = categoryId && categoryById(index, categoryId) ? categoryId : UNCATEGORIZED_ID;
  if (catId === ALL_ID) catId = UNCATEGORIZED_ID;
  let plain;
  try {
    plain = fs.readFileSync(filePath);
  } catch {
    const err = new Error('无法读取文件：' + originalName);
    err.code = 'UNREADABLE';
    throw err;
  }
  const id = crypto.randomUUID();
  const objectId = crypto.randomUUID();
  storeObject(root, masterKey, objectId, plain);
  const record = {
    id,
    name: displayName,
    originalName,
    categoryId: catId,
    ext: fileExt(displayName),
    size: plain.length,
    addedAt: new Date().toISOString(),
    objectId,
    compression: ALG_DEFLATE,
    sha256: crypto.createHash('sha256').update(plain).digest('hex')
  };
  index.files.push(record);
  try {
    saveIndex(root, masterKey, index);
  } catch (err) {
    index.files = index.files.filter((f) => f.id !== id);
    try { fs.unlinkSync(objectPath(root, objectId)); } catch {}
    throw mapWriteError(err);
  }
  return publicFile(index, record);
}

function moveFiles(index, ids, categoryId) {
  if (categoryId !== UNCATEGORIZED_ID && !categoryById(index, categoryId)) {
    const err = new Error('目标分类不存在。');
    err.code = 'INVALID_CATEGORY';
    throw err;
  }
  const set = new Set(ids);
  for (const file of index.files) {
    if (set.has(file.id)) file.categoryId = categoryId;
  }
}

function deleteFiles(root, masterKey, index, ids) {
  const set = new Set(ids);
  const removing = index.files.filter((f) => set.has(f.id));
  index.files = index.files.filter((f) => !set.has(f.id));
  saveIndex(root, masterKey, index);
  for (const file of removing) {
    try {
      const p = objectPath(root, file.objectId);
      if (exists(p)) fs.unlinkSync(p);
    } catch {
      // index already updated; leftover ciphertext is unreferenced
    }
  }
  return removing.length;
}

function safeDownloadName(name) {
  return path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  let i = 2;
  while (exists(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return candidate;
}

function writeDownload(destPath, plain) {
  const tmp = destPath + '.yunshen-part';
  try {
    writeFileAtomic(tmp, plain);
    if (exists(destPath)) fs.unlinkSync(destPath);
    fs.renameSync(tmp, destPath);
  } catch (err) {
    try { if (exists(tmp)) fs.unlinkSync(tmp); } catch {}
    try { if (exists(destPath) && destPath.endsWith('.yunshen-part')) fs.unlinkSync(destPath); } catch {}
    throw mapWriteError(err);
  }
}

const ALL_FILES_NAME = '全部文件';

function categoryNameMatches(name, keyword, lowerKeyword) {
  const text = String(name || '');
  return text.toLowerCase().includes(lowerKeyword) || text.includes(keyword);
}

function searchFiles(index, keyword) {
  const q = String(keyword || '').trim();
  if (!q) return index.files.map((f) => publicFile(index, f));
  const lower = q.toLowerCase();
  // 「全部文件」是系统分类，不写入索引分类表，但名称匹配时覆盖仓库内全部已入库文件。
  if (categoryNameMatches(ALL_FILES_NAME, q, lower)) {
    return index.files.map((f) => publicFile(index, f));
  }
  const matchedCats = new Set(
    index.categories
      .filter((c) => categoryNameMatches(c.name, q, lower))
      .map((c) => c.id)
  );
  return index.files
    .filter((f) => {
      const nameHit = f.name.toLowerCase().includes(lower) || f.name.includes(q);
      return nameHit || matchedCats.has(f.categoryId);
    })
    .map((f) => publicFile(index, f));
}

function wipeTemp(root) {
  const dir = getTempDir(root);
  rmrf(dir);
  ensureDir(dir);
}

function prepareTemp(root) {
  const dir = getTempDir(root);
  ensureDir(dir);
  return dir;
}

module.exports = {
  UNCATEGORIZED_ID,
  ALL_ID,
  CATEGORY_NAME_MAX,
  emptyIndex,
  isInitialized,
  setupVault,
  unlockVault,
  changePassword,
  saveIndex,
  loadIndex,
  publicState,
  publicFile,
  findFile,
  addFileFromPath,
  readObject,
  moveFiles,
  deleteFiles,
  createCategory,
  renameCategory,
  deleteCategory,
  categoryById,
  searchFiles,
  safeDownloadName,
  uniquePath,
  writeDownload,
  wipeTemp,
  prepareTemp,
  validatePassword,
  objectPath
};
