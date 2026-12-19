const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('yunshen', {
  status: () => ipcRenderer.invoke('vault:status'),
  setup: (password, confirm) => ipcRenderer.invoke('vault:setup', { password, confirm }),
  unlock: (password) => ipcRenderer.invoke('vault:unlock', { password }),
  lock: () => ipcRenderer.invoke('vault:lock'),
  changePassword: (payload) => ipcRenderer.invoke('vault:changePassword', payload),
  setAutoLock: (enabled) => ipcRenderer.invoke('vault:setAutoLock', { enabled }),
  getState: () => ipcRenderer.invoke('vault:getState'),
  pickUpload: (categoryId) => ipcRenderer.invoke('files:pickUpload', { categoryId }),
  uploadPaths: (paths, categoryId, decisions) =>
    ipcRenderer.invoke('files:uploadPaths', { paths, categoryId, decisions }),
  inspectPaths: (paths) => ipcRenderer.invoke('files:inspectPaths', { paths }),
  download: (ids) => ipcRenderer.invoke('files:download', { ids }),
  resolveDownloadConflicts: (payload) => ipcRenderer.invoke('files:resolveDownload', payload),
  remove: (ids) => ipcRenderer.invoke('files:delete', { ids }),
  move: (ids, categoryId) => ipcRenderer.invoke('files:move', { ids, categoryId }),
  preview: (id) => ipcRenderer.invoke('files:preview', { id }),
  closePreview: () => ipcRenderer.invoke('files:closePreview'),
  createCategory: (name) => ipcRenderer.invoke('cats:create', { name }),
  renameCategory: (id, name) => ipcRenderer.invoke('cats:rename', { id, name }),
  deleteCategory: (id) => ipcRenderer.invoke('cats:delete', { id }),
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
