const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');
const PELibrary = require('pe-library');

const root = path.join(__dirname, '..');
const exePath = path.join(root, 'release', 'win-unpacked', '四库.exe');
const iconPath = path.join(root, 'build', 'icon.ico');

if (!fs.existsSync(exePath)) {
  throw new Error('未找到打包后的 四库.exe');
}

const exe = PELibrary.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = PELibrary.NtExecutableResource.from(exe);
const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
if (!groups.length) throw new Error('四库.exe 中没有可替换的图标组');

for (const group of groups) {
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    group.id,
    group.lang,
    iconFile.icons.map((item) => item.data)
  );
}

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('已写入四库图标：' + exePath);
