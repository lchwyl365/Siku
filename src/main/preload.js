const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('yunshen', {
  status: () => ipcRenderer.invoke('vault:status'),
  setup: (password, confirm) => ipcRenderer.invoke('vault:setup', { password, confirm }),
  unlock: (password) => ipcRenderer.invoke('vault:unlock', { password }),
  lock: () => ipcRenderer.invoke('vault:lock'),
  changePassword: (payload) => ipcRenderer.invoke('vault:changePassword', payload),
  setAutoLock: (enabled) => ipcRenderer.invoke('vault:setAutoLock', { enabled }),
  getState: () => ipcRenderer.invoke('vault:getState'),
  pickUpload: (folderId) => ipcRenderer.invoke('files:pickUpload', { folderId }),
  pickUploadFolder: (folderId) => ipcRenderer.invoke('files:pickUploadFolder', { folderId }),
  uploadPaths: (paths, folderId, decisions, folderHints) =>
    ipcRenderer.invoke('files:uploadPaths', { paths, folderId, decisions, folderHints }),
  inspectPaths: (paths) => ipcRenderer.invoke('files:inspectPaths', { paths }),
  download: (ids, folderIds) => ipcRenderer.invoke('files:download', { ids, folderIds }),
  resolveDownloadConflicts: (payload) => ipcRenderer.invoke('files:resolveDownload', payload),
  remove: (ids, folderIds) => ipcRenderer.invoke('files:delete', { ids, folderIds }),
  move: (fileIds, folderIds, targetFolderId) =>
    ipcRenderer.invoke('files:move', { fileIds, folderIds, targetFolderId }),
  preview: (id) => ipcRenderer.invoke('files:preview', { id }),
  closePreview: () => ipcRenderer.invoke('files:closePreview'),
  createFolder: (parentId, name) => ipcRenderer.invoke('folders:create', { parentId, name }),
  renameFolder: (id, name) => ipcRenderer.invoke('folders:rename', { id, name }),
  renameFile: (id, name) => ipcRenderer.invoke('files:rename', { id, name }),
  deleteFolder: (id) => ipcRenderer.invoke('folders:delete', { id }),
  search: (keyword) => ipcRenderer.invoke('files:search', { keyword }),
  activity: () => ipcRenderer.send('session:activity'),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  usage: () => ipcRenderer.invoke('vault:usage'),
  getUiSettings: () => ipcRenderer.invoke('ui:getSettings'),
  setFontSize: (fontSize) => ipcRenderer.invoke('ui:setFontSize', { fontSize }),
  exportBackup: () => ipcRenderer.invoke('vault:exportBackup'),
  pickBackup: () => ipcRenderer.invoke('vault:pickBackup'),
  restoreBackup: (payload) => ipcRenderer.invoke('vault:restoreBackup', payload),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowState: (handler) => {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('window:state', listener);
    return () => ipcRenderer.removeListener('window:state', listener);
  },
  onAutoLock: (handler) => {
    const listener = () => handler();
    ipcRenderer.on('session:autoLocked', listener);
    return () => ipcRenderer.removeListener('session:autoLocked', listener);
  },
  onProgress: (handler) => {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('task:progress', listener);
    return () => ipcRenderer.removeListener('task:progress', listener);
  }
});
