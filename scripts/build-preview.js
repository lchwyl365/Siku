const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendorDir = path.join(root, 'src', 'renderer', 'vendor');
const assetDir = path.join(vendorDir, 'file-viewer');
const outfile = path.join(vendorDir, 'office-viewer.js');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

fs.mkdirSync(vendorDir, { recursive: true });

run(process.platform === 'win32' ? 'npx.cmd' : 'npx', [
  '--no-install',
  'esbuild',
  'src/renderer/office-viewer-entry.js',
  '--bundle',
  '--format=iife',
  '--platform=browser',
  '--target=chrome120',
  `--outfile=${outfile}`
]);

run(process.platform === 'win32' ? 'npx.cmd' : 'npx', [
  '--no-install',
  'file-viewer-copy-assets',
  assetDir,
  '--renderers',
  'spreadsheet-openxml,office-presentation,office-presentation-binary',
  '--clean',
  '--confirm'
]);
