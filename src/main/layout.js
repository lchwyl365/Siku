const path = require('path');

function getDataDir(root) {
  return path.join(root, 'data');
}

function getTempDir(root) {
  return path.join(root, 'temp');
}

function getObjectsDir(root) {
  return path.join(getDataDir(root), 'objects');
}

module.exports = {
  getDataDir,
  getTempDir,
  getObjectsDir
};
