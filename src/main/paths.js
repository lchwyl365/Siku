const path = require('path');
const { app } = require('electron');
const layout = require('./layout');

function getProgramRoot() {
  if (app.isPackaged) {
    return path.dirname(process.execPath);
  }
  return path.resolve(__dirname, '..', '..');
}

function getPortableRoot() {
  if (process.env.YUNSHEN_ROOT) {
    return path.resolve(process.env.YUNSHEN_ROOT);
  }
  return getProgramRoot();
}

module.exports = {
  getPortableRoot,
  getProgramRoot,
  getDataDir: layout.getDataDir,
  getTempDir: layout.getTempDir,
  getObjectsDir: layout.getObjectsDir
};
