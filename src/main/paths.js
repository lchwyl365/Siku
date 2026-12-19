const path = require('path');
const { app } = require('electron');
const layout = require('./layout');

function getPortableRoot() {
  if (process.env.YUNSHEN_ROOT) {
    return path.resolve(process.env.YUNSHEN_ROOT);
  }
  if (app.isPackaged) {
    return path.dirname(process.execPath);
  }
  return path.resolve(__dirname, '..', '..');
}

module.exports = {
  getPortableRoot,
  getDataDir: layout.getDataDir,
  getTempDir: layout.getTempDir,
  getObjectsDir: layout.getObjectsDir
};
