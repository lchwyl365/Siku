const fs = require('fs');
const path = require('path');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function writeFileAtomic(dest, data) {
  const dir = path.dirname(dest);
  ensureDir(dir);
  const tmp = dest + '.tmp-' + process.pid + '-' + Date.now();
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  replaceFile(tmp, dest);
}

function replaceFile(tmp, dest) {
  if (exists(dest)) {
    const bakSwap = dest + '.swap';
    if (exists(bakSwap)) fs.unlinkSync(bakSwap);
    fs.renameSync(dest, bakSwap);
    try {
      fs.renameSync(tmp, dest);
      fs.unlinkSync(bakSwap);
    } catch (err) {
      if (!exists(dest) && exists(bakSwap)) {
        fs.renameSync(bakSwap, dest);
      }
      throw err;
    }
  } else {
    fs.renameSync(tmp, dest);
  }
}

function copyIfExists(src, dest) {
  if (!exists(src)) return false;
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  return true;
}

function rmrf(target) {
  if (!exists(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
}

function freeBytes(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

function isDiskFullError(err) {
  return err && (err.code === 'ENOSPC' || err.code === 'EDQUOT' || err.code === 'EFBIG');
}

function isPermissionError(err) {
  return err && (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS');
}

module.exports = {
  ensureDir,
  exists,
  writeFileAtomic,
  replaceFile,
  copyIfExists,
  rmrf,
  freeBytes,
  isDiskFullError,
  isPermissionError
};
