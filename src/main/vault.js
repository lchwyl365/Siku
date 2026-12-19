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

const ROOT_FOLDER_ID = 'root';
const ALL_ID = 'all';
const RECENT_ID = 'recent';
const FOLDER_NAME_MAX = 80;
const INDEX_AAD = Buffer.from('yunshen-index');
const OBJECT_AAD_PREFIX = 'yunshen-object:';
const ILLEGAL_NAME = /[<>:"/\\|?*\u0000-\u001f]/;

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
    version: 2,
    folders: [],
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
  if (!index || !Array.isArray(index.files)) {
    throw new Error('CORRUPT');
  }
  if (!Array.isArray(index.folders) && !Array.isArray(index.categories)) {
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

function isoTime(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

function migrateIndex(index) {
  let changed = false;
  if (!Array.isArray(index.folders)) index.folders = [];
  const categoryList = Array.isArray(index.categories) ? index.categories : [];
  const needsCategoryMigration = categoryList.length > 0 || index.files.some((file) => file.categoryId);
  if (needsCategoryMigration) {
    const mapped = new Map();
    for (const cat of categoryList) {
      if (!cat || cat.system || cat.id === 'uncategorized' || cat.name === '未分类') continue;
      const name = sanitizeEntryName(cat.name) || '文件夹';
      let folder = index.folders.find((item) => item.id === cat.id);
      if (!folder) {
        folder = {
          id: cat.id || crypto.randomUUID(),
          name: uniqueFolderName(index, ROOT_FOLDER_ID, name),
          parentId: ROOT_FOLDER_ID,
          mtime: new Date().toISOString()
        };
        index.folders.push(folder);
      }
      mapped.set(cat.id, folder.id);
    }
    for (const file of index.files) {
      const nextFolder = mapped.get(file.categoryId) || ROOT_FOLDER_ID;
      if (file.folderId !== nextFolder) changed = true;
      file.folderId = nextFolder;
      delete file.categoryId;
    }
    delete index.categories;
    index.version = 2;
    changed = true;
  }
  if (index.version !== 2) {
    index.version = 2;
    changed = true;
  }
  if (index.categories) {
    delete index.categories;
    changed = true;
  }
  const folderIds = new Set(index.folders.map((folder) => folder.id));
  for (const folder of index.folders) {
    if (!folder.parentId || (folder.parentId !== ROOT_FOLDER_ID && !folderIds.has(folder.parentId))) {
      folder.parentId = ROOT_FOLDER_ID;
      changed = true;
    }
    if (!folder.mtime) {
      folder.mtime = new Date().toISOString();
      changed = true;
    }
  }
  for (const file of index.files) {
    if (!file.folderId || (file.folderId !== ROOT_FOLDER_ID && !folderIds.has(file.folderId))) {
      file.folderId = ROOT_FOLDER_ID;
      changed = true;
    }
    if (!file.mtime) {
      file.mtime = isoTime(file.addedAt) || new Date().toISOString();
      changed = true;
    }
    if (file.categoryId) {
      delete file.categoryId;
      changed = true;
    }
  }
  return changed;
}

function loadIndex(root, masterKey) {
  const found = readIndexBlob(root);
  if (!found) {
    const index = emptyIndex();
    saveIndex(root, masterKey, index);
    return index;
  }
  let index;
  try {
    index = decryptIndex(masterKey, found.blob);
  } catch (primaryErr) {
    if (exists(indexBakPath(root))) {
      try {
        const bakBlob = fs.readFileSync(indexBakPath(root));
        index = decryptIndex(masterKey, bakBlob);
        writeFileAtomic(indexPath(root), bakBlob);
      } catch {
        index = null;
      }
    }
    if (!index) {
      const err = new Error('加密索引损坏，无法打开仓库。可能是数据损坏，而不是密码错误。');
      err.code = 'INDEX_CORRUPT';
      err.cause = primaryErr;
      throw err;
    }
  }
  if (migrateIndex(index)) {
    saveIndex(root, masterKey, index);
  }
  return index;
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

function folderById(index, id) {
  if (!id || id === ROOT_FOLDER_ID) return null;
  return index.folders.find((folder) => folder.id === id) || null;
}

function resolveFolderId(index, folderId) {
  if (!folderId || folderId === ROOT_FOLDER_ID || folderId === ALL_ID || folderId === RECENT_ID) {
    return ROOT_FOLDER_ID;
  }
  return folderById(index, folderId) ? folderId : ROOT_FOLDER_ID;
}

function folderPath(index, folderId) {
  const names = [];
  let current = folderId;
  const seen = new Set();
  while (current && current !== ROOT_FOLDER_ID && !seen.has(current)) {
    seen.add(current);
    const folder = folderById(index, current);
    if (!folder) break;
    names.unshift(folder.name);
    current = folder.parentId;
  }
  return names.join('/');
}

function childFolders(index, parentId) {
  const parent = resolveFolderId(index, parentId);
  return index.folders.filter((folder) => folder.parentId === parent);
}

function descendantFolderIds(index, folderId) {
  const ids = new Set([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of index.folders) {
      if (ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return ids;
}

function sanitizeEntryName(name) {
  const base = path.basename(String(name || '')).replace(ILLEGAL_NAME, '_').trim();
  if (!base || base === '.' || base === '..') return '';
  return base.slice(0, FOLDER_NAME_MAX);
}

function normalizeFolderName(name) {
  return String(name || '').trim();
}

function siblingNameTaken(index, parentId, name, exceptFolderId, exceptFileId) {
  const parent = resolveFolderId(index, parentId);
  const folderHit = index.folders.some(
    (folder) => folder.parentId === parent && folder.name === name && folder.id !== exceptFolderId
  );
  const fileHit = index.files.some(
    (file) => file.folderId === parent && (file.name === name || file.originalName === name) && file.id !== exceptFileId
  );
  return folderHit || fileHit;
}

function assertFolderName(index, parentId, name, exceptId) {
  const trimmed = normalizeFolderName(name);
  if (!trimmed) {
    const err = new Error('文件夹名称不能为空。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  if (trimmed.length > FOLDER_NAME_MAX) {
    const err = new Error('文件夹名称不能超过 80 个字符。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  if (ILLEGAL_NAME.test(trimmed) || trimmed === '.' || trimmed === '..') {
    const err = new Error('文件夹名称包含不能使用的字符。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  if (trimmed === '全部文件' || trimmed === '最近') {
    const err = new Error('不能使用这个文件夹名称。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  if (siblingNameTaken(index, parentId, trimmed, exceptId, null)) {
    const err = new Error('同一位置已有同名文件或文件夹。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  return trimmed;
}

function uniqueFolderName(index, parentId, name) {
  const base = sanitizeEntryName(name) || '文件夹';
  if (!siblingNameTaken(index, parentId, base, null, null)) return base;
  let i = 2;
  while (siblingNameTaken(index, parentId, `${base} (${i})`, null, null)) i += 1;
  return `${base} (${i})`;
}

function uniqueDisplayName(index, folderId, originalName) {
  const parent = resolveFolderId(index, folderId);
  if (!siblingNameTaken(index, parent, originalName, null, null)) return originalName;
  const ext = path.extname(originalName);
  const base = originalName.slice(0, originalName.length - ext.length) || originalName;
  let i = 2;
  while (siblingNameTaken(index, parent, `${base} (${i})${ext}`, null, null)) i += 1;
  return `${base} (${i})${ext}`;
}

function createFolder(index, parentId, name) {
  const parent = resolveFolderId(index, parentId);
  if (parentId && parentId !== ROOT_FOLDER_ID && parentId !== ALL_ID && parentId !== RECENT_ID && !folderById(index, parentId)) {
    const err = new Error('目标文件夹不存在。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  const trimmed = assertFolderName(index, parent, name);
  const folder = {
    id: crypto.randomUUID(),
    name: trimmed,
    parentId: parent,
    mtime: new Date().toISOString()
  };
  index.folders.push(folder);
  return folder;
}

function ensureFolder(index, parentId, name) {
  const parent = resolveFolderId(index, parentId);
  const safe = sanitizeEntryName(name) || '文件夹';
  const existing = index.folders.find((folder) => folder.parentId === parent && folder.name === safe);
  if (existing) return existing;
  const folder = {
    id: crypto.randomUUID(),
    name: siblingNameTaken(index, parent, safe, null, null) ? uniqueFolderName(index, parent, safe) : safe,
    parentId: parent,
    mtime: new Date().toISOString()
  };
  index.folders.push(folder);
  return folder;
}

function renameFolder(index, id, name) {
  const folder = folderById(index, id);
  if (!folder) {
    const err = new Error('文件夹不存在。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  folder.name = assertFolderName(index, folder.parentId, name, id);
  folder.mtime = new Date().toISOString();
  return folder;
}

function renameFile(index, id, name) {
  const file = findFile(index, id);
  if (!file) {
    const err = new Error('文件不存在。');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const trimmed = String(name || '').trim();
  if (!trimmed) {
    const err = new Error('文件名称不能为空。');
    err.code = 'INVALID_NAME';
    throw err;
  }
  if (trimmed.length > 180) {
    const err = new Error('文件名称不能超过 180 个字符。');
    err.code = 'INVALID_NAME';
    throw err;
  }
  if (ILLEGAL_NAME.test(trimmed) || trimmed === '.' || trimmed === '..') {
    const err = new Error('文件名称包含不能使用的字符。');
    err.code = 'INVALID_NAME';
    throw err;
  }
  const parent = file.folderId || ROOT_FOLDER_ID;
  if (siblingNameTaken(index, parent, trimmed, null, id)) {
    const err = new Error('同一位置已有同名文件或文件夹。');
    err.code = 'INVALID_NAME';
    throw err;
  }
  file.name = trimmed;
  file.ext = fileExt(trimmed);
  file.mtime = new Date().toISOString();
  return file;
}

function fileExt(name) {
  const ext = path.extname(name || '').toLowerCase();
  return ext || '';
}

function typeLabel(ext) {
  if (!ext) return '文件';
  return ext.replace(/^\./, '').toUpperCase();
}

function fileKind(ext) {
  const value = String(ext || '').toLowerCase();
  if (value === '.doc' || value === '.docx') return 'word';
  if (value === '.xls' || value === '.xlsx') return 'excel';
  if (value === '.ppt' || value === '.pptx') return 'ppt';
  if (value === '.pdf') return 'pdf';
  if (value === '.csv') return 'csv';
  if (['.txt', '.md', '.sql', '.js', '.java', '.json', '.log', '.xml'].includes(value)) return 'text';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(value)) return 'image';
  return 'file';
}

function publicFile(index, file) {
  const folderId = file.folderId || ROOT_FOLDER_ID;
  return {
    id: file.id,
    name: file.name,
    folderId,
    folderPath: folderPath(index, folderId),
    ext: file.ext,
    type: typeLabel(file.ext),
    kind: fileKind(file.ext),
    size: file.size,
    mtime: file.mtime || file.addedAt || '',
    lastUsedAt: file.lastUsedAt || '',
    addedAt: file.addedAt || ''
  };
}

function publicFolder(index, folder) {
  const nested = descendantFolderIds(index, folder.id);
  const count = index.files.filter((file) => nested.has(file.folderId)).length;
  return {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId || ROOT_FOLDER_ID,
    path: folderPath(index, folder.id),
    mtime: folder.mtime || '',
    count
  };
}

function publicState(index) {
  migrateIndex(index);
  return {
    folders: index.folders.map((folder) => publicFolder(index, folder)),
    files: index.files.map((file) => publicFile(index, file)),
    settings: {
      autoLock: index.settings.autoLock !== false,
      autoLockMinutes: index.settings.autoLockMinutes || 15
    },
    total: index.files.length,
    rootId: ROOT_FOLDER_ID
  };
}

function findFile(index, id) {
  return index.files.find((file) => file.id === id) || null;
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
    const e = new Error('仓库目录不可写，请将四库放到有写入权限的位置。');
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

function fileDuplicate(index, folderId, originalName) {
  const parent = resolveFolderId(index, folderId);
  return index.files.some(
    (file) => file.folderId === parent && (file.name === originalName || file.originalName === originalName)
  ) || index.folders.some((folder) => folder.parentId === parent && folder.name === originalName);
}

function addFileFromPath(root, masterKey, index, filePath, folderId, duplicateMode) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    const err = new Error('无法读取文件：' + path.basename(filePath));
    err.code = 'UNREADABLE';
    throw err;
  }
  if (stat.isSymbolicLink()) {
    const err = new Error('不支持符号链接。');
    err.code = 'UNREADABLE';
    throw err;
  }
  if (stat.isDirectory()) {
    const err = new Error('这是文件夹，请使用文件夹上传。');
    err.code = 'IS_DIRECTORY';
    throw err;
  }
  if (!stat.isFile()) {
    const err = new Error('无法读取该路径。');
    err.code = 'UNREADABLE';
    throw err;
  }
  const parent = resolveFolderId(index, folderId);
  const originalName = sanitizeEntryName(path.basename(filePath)) || path.basename(filePath);
  const existsSame = fileDuplicate(index, parent, originalName);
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
    displayName = uniqueDisplayName(index, parent, originalName);
  }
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
  const now = new Date().toISOString();
  const record = {
    id,
    name: displayName,
    originalName,
    folderId: parent,
    ext: fileExt(displayName),
    size: plain.length,
    addedAt: now,
    mtime: isoTime(stat.mtime) || now,
    lastUsedAt: '',
    objectId,
    compression: ALG_DEFLATE,
    sha256: crypto.createHash('sha256').update(plain).digest('hex')
  };
  index.files.push(record);
  try {
    saveIndex(root, masterKey, index);
  } catch (err) {
    index.files = index.files.filter((file) => file.id !== id);
    try { fs.unlinkSync(objectPath(root, objectId)); } catch {}
    throw mapWriteError(err);
  }
  return publicFile(index, record);
}

function listImportEntries(srcPath) {
  const entries = [];
  const stack = [srcPath];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      entries.push({ path: current, kind: 'missing', name: path.basename(current) });
      continue;
    }
    if (stat.isSymbolicLink()) {
      entries.push({ path: current, kind: 'symlink', name: path.basename(current) });
      continue;
    }
    if (stat.isFile()) {
      entries.push({ path: current, kind: 'file', name: path.basename(current) });
      continue;
    }
    if (!stat.isDirectory()) {
      entries.push({ path: current, kind: 'other', name: path.basename(current) });
      continue;
    }
    entries.push({ path: current, kind: 'directory', name: path.basename(current) });
    let children = [];
    try {
      children = fs.readdirSync(current);
    } catch {
      entries.push({ path: current, kind: 'unreadable', name: path.basename(current) });
      continue;
    }
    for (const child of children) stack.push(path.join(current, child));
  }
  return entries;
}

function importPath(root, masterKey, index, srcPath, folderId, options) {
  const opts = options || {};
  const decisions = opts.decisions || {};
  const results = [];
  const duplicates = [];
  const parent = resolveFolderId(index, folderId);
  let stat;
  try {
    stat = fs.lstatSync(srcPath);
  } catch {
    return {
      results: [{ path: srcPath, ok: false, message: '无法读取文件。' }],
      duplicates
    };
  }
  if (stat.isSymbolicLink()) {
    return {
      results: [{ path: srcPath, ok: false, message: '不支持符号链接。' }],
      duplicates
    };
  }
  if (stat.isFile()) {
    const base = sanitizeEntryName(path.basename(srcPath)) || path.basename(srcPath);
    const same = fileDuplicate(index, parent, base);
    const decision = decisions[srcPath] || decisions[base];
    if (same && !decision && opts.deferDuplicates) {
      duplicates.push({ path: srcPath, name: base, folderId: parent });
      return { results, duplicates };
    }
    if (same && decision === 'cancel') {
      results.push({ path: srcPath, ok: false, code: 'DUPLICATE_CANCEL', message: '已取消本次上传。' });
      return { results, duplicates };
    }
    try {
      const added = addFileFromPath(root, masterKey, index, srcPath, parent, same ? 'keep' : undefined);
      results.push({ path: srcPath, ok: true, file: added });
    } catch (err) {
      results.push({ path: srcPath, ok: false, code: err.code, message: err.message || '上传失败。' });
    }
    return { results, duplicates };
  }
  if (!stat.isDirectory()) {
    return {
      results: [{ path: srcPath, ok: false, message: '无法读取该路径。' }],
      duplicates
    };
  }

  const folderMap = new Map();
  const top = ensureFolder(index, parent, path.basename(srcPath));
  folderMap.set(path.resolve(srcPath), top.id);
  const createdFolders = [top];
  const entries = listImportEntries(srcPath).filter((entry) => entry.path !== srcPath);
  entries.sort((a, b) => a.path.length - b.path.length);
  for (const entry of entries) {
    if (entry.kind === 'symlink') {
      results.push({ path: entry.path, ok: false, message: '已跳过符号链接：' + entry.name });
      continue;
    }
    if (entry.kind !== 'directory' && entry.kind !== 'file') {
      if (entry.kind === 'missing' || entry.kind === 'unreadable' || entry.kind === 'other') {
        results.push({ path: entry.path, ok: false, message: '无法读取：' + entry.name });
      }
      continue;
    }
    const parentPath = path.resolve(path.dirname(entry.path));
    const parentFolderId = folderMap.get(parentPath);
    if (!parentFolderId) continue;
    if (entry.kind === 'directory') {
      const folder = ensureFolder(index, parentFolderId, entry.name);
      folderMap.set(path.resolve(entry.path), folder.id);
      createdFolders.push(folder);
      continue;
    }
    const destFolder = parentFolderId;
    const base = sanitizeEntryName(entry.name) || entry.name;
    const same = fileDuplicate(index, destFolder, base);
    const decision = decisions[entry.path] || decisions[base];
    if (opts.onlyPaths && !opts.onlyPaths.has(entry.path)) continue;
    if (same && !decision && opts.deferDuplicates) {
      duplicates.push({ path: entry.path, name: base, folderId: destFolder });
      continue;
    }
    if (same && decision === 'cancel') {
      results.push({ path: entry.path, ok: false, code: 'DUPLICATE_CANCEL', message: '已取消本次上传。' });
      continue;
    }
    if (typeof opts.onFile === 'function') opts.onFile(entry);
    try {
      const added = addFileFromPath(
        root,
        masterKey,
        index,
        entry.path,
        destFolder,
        same ? 'keep' : undefined
      );
      results.push({ path: entry.path, ok: true, file: added });
    } catch (err) {
      results.push({ path: entry.path, ok: false, code: err.code, message: err.message || '上传失败。' });
    }
  }
  if (!results.some((item) => item.ok) && !duplicates.length && !entries.some((entry) => entry.kind === 'file')) {
    results.push({ path: srcPath, ok: true, folder: publicFolder(index, top), empty: true });
  } else {
    results.push({ path: srcPath, ok: true, folder: publicFolder(index, top) });
  }
  try {
    saveIndex(root, masterKey, index);
  } catch (err) {
    throw mapWriteError(err);
  }
  return { results, duplicates, folders: createdFolders.map((folder) => publicFolder(index, folder)) };
}

function moveItems(index, fileIds, folderIds, targetFolderId) {
  const target = resolveFolderId(index, targetFolderId);
  if (targetFolderId && targetFolderId !== ROOT_FOLDER_ID && targetFolderId !== ALL_ID && !folderById(index, targetFolderId)) {
    const err = new Error('目标文件夹不存在。');
    err.code = 'INVALID_FOLDER';
    throw err;
  }
  const movingFolders = new Set(folderIds || []);
  for (const folderId of movingFolders) {
    const folder = folderById(index, folderId);
    if (!folder) {
      const err = new Error('文件夹不存在。');
      err.code = 'INVALID_FOLDER';
      throw err;
    }
    if (folderId === target || descendantFolderIds(index, folderId).has(target)) {
      const err = new Error('不能把文件夹移动到它自己或它的子文件夹中。');
      err.code = 'INVALID_FOLDER';
      throw err;
    }
  }
  for (const folderId of movingFolders) {
    const folder = folderById(index, folderId);
    if (folder.parentId === target) continue;
    if (siblingNameTaken(index, target, folder.name, folder.id, null)) {
      folder.name = uniqueFolderName(index, target, folder.name);
    }
    folder.parentId = target;
    folder.mtime = new Date().toISOString();
  }
  const movingFiles = new Set(fileIds || []);
  for (const file of index.files) {
    if (!movingFiles.has(file.id)) continue;
    if (file.folderId === target) continue;
    if (siblingNameTaken(index, target, file.name, null, file.id)) {
      file.name = uniqueDisplayName(index, target, file.name);
    }
    file.folderId = target;
  }
}

function deleteFiles(root, masterKey, index, ids) {
  const set = new Set(ids);
  const removing = index.files.filter((file) => set.has(file.id));
  index.files = index.files.filter((file) => !set.has(file.id));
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

function deleteFolders(root, masterKey, index, folderIds) {
  const removeFolders = new Set();
  for (const id of folderIds || []) {
    if (!folderById(index, id)) continue;
    for (const nested of descendantFolderIds(index, id)) removeFolders.add(nested);
  }
  const fileIds = index.files.filter((file) => removeFolders.has(file.folderId)).map((file) => file.id);
  const removedFiles = deleteFiles(root, masterKey, index, fileIds);
  index.folders = index.folders.filter((folder) => !removeFolders.has(folder.id));
  saveIndex(root, masterKey, index);
  return { folders: removeFolders.size, files: removedFiles };
}

function markUsed(index, ids) {
  const set = new Set(ids || []);
  const now = new Date().toISOString();
  let changed = false;
  for (const file of index.files) {
    if (!set.has(file.id)) continue;
    file.lastUsedAt = now;
    changed = true;
  }
  return changed;
}

function collectDownloadItems(index, fileIds, folderIds) {
  const items = [];
  const seen = new Set();
  for (const id of fileIds || []) {
    const file = findFile(index, id);
    if (!file || seen.has(file.id)) continue;
    seen.add(file.id);
    items.push({ file, relativeDir: '' });
  }
  for (const folderId of folderIds || []) {
    const folder = folderById(index, folderId);
    if (!folder) continue;
    const nested = descendantFolderIds(index, folderId);
    for (const file of index.files) {
      if (!nested.has(file.folderId) || seen.has(file.id)) continue;
      seen.add(file.id);
      const full = folderPath(index, file.folderId);
      const prefix = folderPath(index, folder.parentId);
      let relative = full;
      if (prefix && full.startsWith(prefix + '/')) relative = full.slice(prefix.length + 1);
      items.push({ file, relativeDir: relative });
    }
    if (!index.files.some((file) => nested.has(file.folderId))) {
      items.push({ file: null, relativeDir: folder.name, emptyFolder: true, name: folder.name });
    }
  }
  return items;
}

function safeDownloadName(name) {
  return path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
}

function safeRelativeDir(relativeDir) {
  return String(relativeDir || '')
    .split('/')
    .filter(Boolean)
    .map((part) => safeDownloadName(part))
    .join(path.sep);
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
    ensureDir(path.dirname(destPath));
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

function nameMatches(name, keyword, lowerKeyword) {
  const text = String(name || '');
  return text.toLowerCase().includes(lowerKeyword) || text.includes(keyword);
}

function searchFiles(index, keyword) {
  const q = String(keyword || '').trim();
  if (!q) return index.files.map((file) => publicFile(index, file));
  const lower = q.toLowerCase();
  if (nameMatches(ALL_FILES_NAME, q, lower)) {
    return index.files.map((file) => publicFile(index, file));
  }
  const matchedFolders = new Set();
  for (const folder of index.folders) {
    if (!nameMatches(folder.name, q, lower)) continue;
    for (const id of descendantFolderIds(index, folder.id)) matchedFolders.add(id);
  }
  return index.files
    .filter((file) => {
      const nameHit = file.name.toLowerCase().includes(lower) || file.name.includes(q);
      return nameHit || matchedFolders.has(file.folderId);
    })
    .map((file) => publicFile(index, file));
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
  ROOT_FOLDER_ID,
  ALL_ID,
  RECENT_ID,
  FOLDER_NAME_MAX,
  emptyIndex,
  isInitialized,
  setupVault,
  unlockVault,
  changePassword,
  saveIndex,
  loadIndex,
  migrateIndex,
  publicState,
  publicFile,
  publicFolder,
  findFile,
  folderById,
  resolveFolderId,
  addFileFromPath,
  importPath,
  listImportEntries,
  readObject,
  moveItems,
  deleteFiles,
  deleteFolders,
  createFolder,
  renameFolder,
  renameFile,
  markUsed,
  collectDownloadItems,
  searchFiles,
  safeDownloadName,
  safeRelativeDir,
  uniquePath,
  writeDownload,
  wipeTemp,
  prepareTemp,
  validatePassword,
  objectPath,
  fileKind
};
