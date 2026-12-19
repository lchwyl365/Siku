const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { getPortableRoot, getProgramRoot } = require('./paths');
const { zero } = require('./crypto');
const vault = require('./vault');
const { buildPreview, limitsSummary } = require('./preview');
const { exists } = require('./fsutil');
const backup = require('./backup');

const ROOT = getPortableRoot();
const FONT_SIZES = new Set(['small', 'medium', 'large']);
const UI_SETTINGS_PATH = path.join(ROOT, 'ui-settings.json');

function readFontSize() {
  try {
    const parsed = JSON.parse(fs.readFileSync(UI_SETTINGS_PATH, 'utf8'));
    if (parsed && FONT_SIZES.has(parsed.fontSize)) return parsed.fontSize;
  } catch {
    // first launch or unreadable settings fall back to the standard size
  }
  return 'medium';
}

function writeFontSize(fontSize) {
  fs.writeFileSync(UI_SETTINGS_PATH, JSON.stringify({ fontSize }, null, 2));
}

app.setPath('userData', path.join(ROOT, 'electron-data'));
try {
  app.setPath('sessionData', path.join(ROOT, 'electron-data'));
} catch {
  // older electron builds may not expose sessionData
}

let mainWindow = null;
let session = null;
let busyCount = 0;
let lastActivity = Date.now();
let autoLockTimer = null;
let pendingDownload = null;

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function requireUnlocked() {
  if (!session || !session.masterKey || !session.index) {
    const err = new Error('请先解锁仓库。');
    err.code = 'LOCKED';
    throw err;
  }
}

function publicError(err) {
  const message = (err && err.message) || '操作失败。';
  if (err && err.code === 'BAD_PASSWORD') {
    const text = message && message !== 'BAD_PASSWORD' ? message : '密码错误，无法解锁。';
    return { ok: false, code: 'BAD_PASSWORD', message: text };
  }
  return {
    ok: false,
    code: (err && err.code) || 'ERROR',
    message: message.includes('ENOENT') ? '找不到指定文件。' : message
  };
}

function clearSession() {
  if (session && session.masterKey) {
    zero(session.masterKey);
  }
  session = null;
  pendingDownload = null;
  vault.wipeTemp(ROOT);
}

function markBusy(delta) {
  busyCount = Math.max(0, busyCount + delta);
  lastActivity = Date.now();
}

function scheduleAutoLock() {
  if (autoLockTimer) clearInterval(autoLockTimer);
  autoLockTimer = setInterval(() => {
    if (!session || !session.index) return;
    const enabled = session.index.settings && session.index.settings.autoLock !== false;
    if (!enabled) return;
    if (busyCount > 0) return;
    const minutes = (session.index.settings && session.index.settings.autoLockMinutes) || 15;
    if (Date.now() - lastActivity >= minutes * 60 * 1000) {
      clearSession();
      send('session:autoLocked');
    }
  }, 5000);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 680,
    title: '四库',
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    backgroundColor: '#f4f6f8',
    autoHideMenuBar: true,
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  const syncWindowState = () => {
    send('window:state', { maximized: !!(mainWindow && mainWindow.isMaximized()) });
  };
  mainWindow.on('maximize', syncWindowState);
  mainWindow.on('unmaximize', syncWindowState);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function friendlyFsError(err, fallback) {
  if (!err) return fallback;
  if (err.code === 'ENOSPC' || err.code === 'EDQUOT') return '磁盘空间不足，无法完成本次写入。';
  if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') {
    return '目标位置不可写，请换一个有写入权限的文件夹。';
  }
  if (err.code === 'ENOENT') return '找不到指定文件。';
  return err.message || fallback;
}

async function handleUploadPaths(paths, folderId, decisions, folderHints) {
  requireUnlocked();
  const results = [];
  const duplicates = [];
  const decisionMap = decisions || {};
  const hints = folderHints || {};
  const targetFolder = vault.resolveFolderId(session.index, folderId);
  markBusy(1);
  try {
    for (let i = 0; i < paths.length; i += 1) {
      const filePath = paths[i];
      send('task:progress', {
        kind: 'upload',
        current: i + 1,
        total: paths.length,
        name: path.basename(filePath || ''),
        text: `正在处理 ${i + 1}/${paths.length}`
      });
      try {
        if (!filePath || !exists(filePath)) {
          results.push({ path: filePath, ok: false, message: '无法读取文件。' });
          continue;
        }
        const destFolder = hints[filePath] || targetFolder;
        const imported = vault.importPath(
          ROOT,
          session.masterKey,
          session.index,
          filePath,
          destFolder,
          {
            decisions: decisionMap,
            deferDuplicates: true,
            onFile: (entry) => {
              send('task:progress', {
                kind: 'upload',
                name: entry.name,
                text: '正在加密 ' + entry.name
              });
            }
          }
        );
        results.push(...imported.results);
        duplicates.push(...imported.duplicates);
      } catch (err) {
        results.push({
          path: filePath,
          ok: false,
          code: err.code,
          message: friendlyFsError(err, '上传失败。')
        });
      }
    }
  } finally {
    markBusy(-1);
    send('task:progress', { kind: 'upload', done: true });
  }
  return {
    ok: true,
    results,
    duplicates,
    state: vault.publicState(session.index)
  };
}

function registerIpc() {
  ipcMain.handle('window:minimize', async () => {
    if (mainWindow) mainWindow.minimize();
    return { ok: true };
  });
  ipcMain.handle('window:toggleMaximize', async () => {
    if (!mainWindow) return { ok: false, maximized: false };
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return { ok: true, maximized: mainWindow.isMaximized() };
  });
  ipcMain.handle('window:close', async () => {
    if (mainWindow) mainWindow.close();
    return { ok: true };
  });
  ipcMain.handle('window:isMaximized', async () => ({
    ok: true,
    maximized: !!(mainWindow && mainWindow.isMaximized())
  }));

  ipcMain.handle('vault:status', async () => {
    vault.prepareTemp(ROOT);
    return {
      ok: true,
      initialized: vault.isInitialized(ROOT),
      unlocked: !!(session && session.masterKey),
      limits: limitsSummary()
    };
  });

  ipcMain.handle('vault:setup', async (_e, { password, confirm }) => {
    try {
      if (vault.isInitialized(ROOT)) {
        return { ok: false, message: '仓库已经初始化。' };
      }
      const opened = vault.setupVault(ROOT, password, confirm);
      session = { masterKey: opened.masterKey, index: opened.index };
      lastActivity = Date.now();
      vault.prepareTemp(ROOT);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('vault:unlock', async (_e, { password }) => {
    try {
      if (session) clearSession();
      const opened = vault.unlockVault(ROOT, password);
      session = { masterKey: opened.masterKey, index: opened.index };
      lastActivity = Date.now();
      vault.prepareTemp(ROOT);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      if (err.code === 'BAD_PASSWORD') {
        return { ok: false, code: 'BAD_PASSWORD', message: '密码错误，无法解锁。' };
      }
      if (err.code === 'INDEX_CORRUPT' || err.code === 'META_CORRUPT') {
        return { ok: false, code: err.code, message: err.message };
      }
      return publicError(err);
    }
  });

  ipcMain.handle('vault:lock', async () => {
    clearSession();
    return { ok: true };
  });

  ipcMain.handle('vault:getState', async () => {
    try {
      requireUnlocked();
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('vault:changePassword', async (_e, payload) => {
    try {
      requireUnlocked();
      markBusy(1);
      vault.changePassword(
        ROOT,
        session.masterKey,
        payload.currentPassword,
        payload.newPassword,
        payload.confirm
      );
      return { ok: true };
    } catch (err) {
      return publicError(err);
    } finally {
      markBusy(-1);
    }
  });

  ipcMain.handle('vault:setAutoLock', async (_e, { enabled }) => {
    try {
      requireUnlocked();
      session.index.settings.autoLock = !!enabled;
      vault.saveIndex(ROOT, session.masterKey, session.index);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:inspectPaths', async (_e, { paths }) => {
    try {
      requireUnlocked();
      const items = [];
      for (const p of paths || []) {
        if (!p || !exists(p)) {
          items.push({ path: p, kind: 'missing' });
          continue;
        }
        const st = fs.statSync(p);
        items.push({ path: p, kind: st.isDirectory() ? 'directory' : 'file', name: path.basename(p) });
      }
      return { ok: true, items };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:pickUpload', async (_e, { folderId }) => {
    try {
      requireUnlocked();
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: '选择要上传的文件',
        properties: ['openFile', 'multiSelections']
      });
      if (picked.canceled || !picked.filePaths.length) {
        return { ok: true, canceled: true };
      }
      return handleUploadPaths(picked.filePaths, folderId, {});
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:pickUploadFolder', async (_e, { folderId }) => {
    try {
      requireUnlocked();
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: '选择要上传的文件夹',
        properties: ['openDirectory', 'multiSelections']
      });
      if (picked.canceled || !picked.filePaths.length) {
        return { ok: true, canceled: true };
      }
      return handleUploadPaths(picked.filePaths, folderId, {});
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:uploadPaths', async (_e, payload) => {
    try {
      const body = payload || {};
      return await handleUploadPaths(body.paths || [], body.folderId, body.decisions || {}, body.folderHints || {});
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:search', async (_e, { keyword }) => {
    try {
      requireUnlocked();
      return { ok: true, files: vault.searchFiles(session.index, keyword) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:move', async (_e, { fileIds, folderIds, targetFolderId }) => {
    try {
      requireUnlocked();
      vault.moveItems(session.index, fileIds || [], folderIds || [], targetFolderId);
      vault.saveIndex(ROOT, session.masterKey, session.index);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:delete', async (_e, { ids, folderIds }) => {
    try {
      requireUnlocked();
      if (folderIds && folderIds.length) {
        vault.deleteFolders(ROOT, session.masterKey, session.index, folderIds);
      }
      if (ids && ids.length) {
        vault.deleteFiles(ROOT, session.masterKey, session.index, ids);
      }
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('folders:create', async (_e, { parentId, name }) => {
    try {
      requireUnlocked();
      vault.createFolder(session.index, parentId, name);
      vault.saveIndex(ROOT, session.masterKey, session.index);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:rename', async (_e, { id, name }) => {
    try {
      requireUnlocked();
      vault.renameFile(session.index, id, name);
      vault.saveIndex(ROOT, session.masterKey, session.index);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('folders:rename', async (_e, { id, name }) => {
    try {
      requireUnlocked();
      vault.renameFolder(session.index, id, name);
      vault.saveIndex(ROOT, session.masterKey, session.index);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('folders:delete', async (_e, { id }) => {
    try {
      requireUnlocked();
      if (!vault.folderById(session.index, id)) {
        return { ok: false, message: '文件夹不存在。' };
      }
      vault.deleteFolders(ROOT, session.masterKey, session.index, [id]);
      return { ok: true, state: vault.publicState(session.index) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:preview', async (_e, { id }) => {
    try {
      requireUnlocked();
      const file = vault.findFile(session.index, id);
      if (!file) return { ok: false, message: '文件不存在。' };
      markBusy(1);
      try {
        const plain = vault.readObject(ROOT, session.masterKey, file);
        const preview = await buildPreview(file, plain);
        vault.markUsed(session.index, [file.id]);
        vault.saveIndex(ROOT, session.masterKey, session.index);
        return {
          ok: true,
          file: vault.publicFile(session.index, file),
          preview,
          state: vault.publicState(session.index)
        };
      } finally {
        markBusy(-1);
      }
    } catch (err) {
      return {
        ok: false,
        code: err.code || 'PREVIEW_FAILED',
        message: err.message || '无法预览该文件，可尝试下载。',
        canDownload: true
      };
    }
  });

  ipcMain.handle('files:closePreview', async () => {
    vault.wipeTemp(ROOT);
    return { ok: true };
  });

  ipcMain.handle('files:download', async (_e, { ids, folderIds }) => {
    try {
      requireUnlocked();
      const items = vault.collectDownloadItems(session.index, ids || [], folderIds || []);
      const files = items.filter((item) => item.file);
      if (!files.length && !items.some((item) => item.emptyFolder)) {
        return { ok: false, message: '请先选择要下载的文件或文件夹。' };
      }
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: '选择下载保存位置',
        properties: ['openDirectory', 'createDirectory']
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: true, canceled: true };
      }
      const destDir = picked.filePaths[0];
      const conflicts = [];
      for (const item of files) {
        const name = vault.safeDownloadName(item.file.name);
        const dest = path.join(destDir, vault.safeRelativeDir(item.relativeDir), name);
        if (exists(dest)) conflicts.push({ id: item.file.id, name: item.relativeDir ? item.relativeDir + '/' + name : name });
      }
      pendingDownload = { destDir, items, decisions: {} };
      if (conflicts.length) {
        return { ok: true, needDecision: true, destDir, conflicts, notice: true };
      }
      return finishDownload({});
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('files:resolveDownload', async (_e, payload) => {
    try {
      requireUnlocked();
      if (!pendingDownload) return { ok: false, message: '没有待完成的下载。' };
      return finishDownload(payload && payload.decisions ? payload.decisions : {});
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('ui:getSettings', async () => {
    try {
      return { ok: true, fontSize: readFontSize() };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('ui:setFontSize', async (_e, payload) => {
    try {
      const fontSize = payload && payload.fontSize;
      if (!FONT_SIZES.has(fontSize)) return { ok: false, message: '字体大小无效。' };
      writeFontSize(fontSize);
      return { ok: true, fontSize };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('vault:usage', async () => {
    try {
      return { ok: true, usage: backup.measureUsage(ROOT, getProgramRoot()) };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('vault:exportBackup', async () => {
    try {
      requireUnlocked();
      if (session.index) vault.saveIndex(ROOT, session.masterKey, session.index);
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: '导出加密备份',
        defaultPath: '四库备份.ysbak',
        filters: [{ name: '四库备份', extensions: ['ysbak'] }]
      });
      if (picked.canceled || !picked.filePath) return { ok: true, canceled: true };
      markBusy(1);
      try {
        const result = backup.exportBackup(ROOT, picked.filePath);
        return {
          ok: true,
          path: result.path,
          notice: '备份仍是加密数据，不含明文文件和明文索引。请连同原密码一起保管。忘记密码时，备份也不能还原出明文。'
        };
      } finally {
        markBusy(-1);
      }
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('vault:pickBackup', async () => {
    try {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: '选择四库备份',
        properties: ['openFile'],
        filters: [{ name: '四库备份', extensions: ['ysbak'] }]
      });
      if (picked.canceled || !picked.filePaths[0]) return { ok: true, canceled: true };
      return {
        ok: true,
        path: picked.filePaths[0],
        initialized: vault.isInitialized(ROOT)
      };
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.handle('vault:restoreBackup', async (_e, payload) => {
    try {
      const backupPath = payload && payload.path;
      const password = payload && payload.password;
      const confirmed = !!(payload && payload.confirmed);
      if (!backupPath) return { ok: false, message: '请先选择备份文件。' };
      if (vault.isInitialized(ROOT) && !confirmed) {
        return {
          ok: false,
          code: 'NEED_CONFIRM',
          needConfirm: true,
          message: '还原会替换当前正在使用的仓库。当前仓库中的文件和文件夹将被备份内容取代，且不能从本机找回。'
        };
      }
      if (!password) {
        return { ok: false, code: 'NEED_PASSWORD', needPassword: true, message: '请输入原仓库密码。' };
      }
      markBusy(1);
      try {
        backup.restoreBackup(ROOT, backupPath, password, { replace: confirmed || !vault.isInitialized(ROOT) });
        if (session) clearSession();
        return {
          ok: true,
          initialized: true,
          notice: '仓库已从备份还原。请使用原密码解锁。忘记密码仍然无法打开文件。'
        };
      } finally {
        markBusy(-1);
      }
    } catch (err) {
      return publicError(err);
    }
  });

  ipcMain.on('session:activity', () => {
    lastActivity = Date.now();
  });
}

async function finishDownload(decisions) {
  const job = pendingDownload;
  pendingDownload = null;
  markBusy(1);
  const results = [];
  try {
    const fileItems = job.items.filter((item) => item.file);
    for (const item of job.items) {
      if (!item.emptyFolder) continue;
      const dir = path.join(job.destDir, vault.safeRelativeDir(item.relativeDir));
      try {
        fs.mkdirSync(dir, { recursive: true });
        results.push({ name: item.name, ok: true, path: dir });
      } catch (err) {
        results.push({ name: item.name, ok: false, message: friendlyFsError(err, '下载失败。') });
      }
    }
    for (let i = 0; i < fileItems.length; i += 1) {
      const item = fileItems[i];
      const file = item.file;
      const original = vault.safeDownloadName(file.name);
      const folder = path.join(job.destDir, vault.safeRelativeDir(item.relativeDir));
      send('task:progress', {
        kind: 'download',
        current: i + 1,
        total: fileItems.length,
        name: original,
        text: `正在下载 ${i + 1}/${fileItems.length}`
      });
      let dest = path.join(folder, original);
      const decision = decisions[file.id] || decisions[original];
      if (exists(dest)) {
        if (decision === 'skip') {
          results.push({ id: file.id, name: original, ok: false, skipped: true, message: '已跳过。' });
          continue;
        }
        if (decision === 'rename') {
          dest = vault.uniquePath(folder, original);
        } else if (decision !== 'overwrite') {
          results.push({
            id: file.id,
            name: original,
            ok: false,
            message: '目标位置已有同名文件，未覆盖。'
          });
          continue;
        }
      }
      try {
        const plain = vault.readObject(ROOT, session.masterKey, file);
        vault.writeDownload(dest, plain);
        vault.markUsed(session.index, [file.id]);
        results.push({ id: file.id, name: path.basename(dest), ok: true, path: dest });
      } catch (err) {
        try {
          if (exists(dest)) fs.unlinkSync(dest);
        } catch {}
        results.push({
          id: file.id,
          name: original,
          ok: false,
          message: friendlyFsError(err, '下载失败。')
        });
      }
    }
    if (fileItems.length) {
      try { vault.saveIndex(ROOT, session.masterKey, session.index); } catch {}
    }
  } finally {
    markBusy(-1);
    send('task:progress', { kind: 'download', done: true });
  }
  return {
    ok: true,
    destDir: job.destDir,
    results,
    notice: '下载结果是普通明文文件，不再受四库密码保护，请自行保管。'
  };
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  vault.prepareTemp(ROOT);
  registerIpc();
  createWindow();
  scheduleAutoLock();
});

app.on('before-quit', () => {
  clearSession();
});

app.on('window-all-closed', () => {
  clearSession();
  app.quit();
});
