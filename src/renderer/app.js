(() => {
  const api = window.yunshen;
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');
  const setupFields = document.getElementById('setup-fields');
  const unlockFields = document.getElementById('unlock-fields');
  const authError = document.getElementById('auth-error');
  const ROOT_ID = 'root';
  const TYPE_TABS = {
    word: { title: 'Word', exts: ['.doc', '.docx'] },
    excel: { title: 'Excel', exts: ['.xls', '.xlsx'] },
    ppt: { title: 'PPT', exts: ['.ppt', '.pptx'] },
    sql: { title: 'SQL', exts: ['.sql'] },
    md: { title: 'MD', exts: ['.md', '.markdown'] },
    image: { title: '图片', exts: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'] }
  };
  const state = {
    unlocked: false,
    files: [],
    folders: [],
    settings: { autoLock: true },
    view: 'all',
    folderId: ROOT_ID,
    search: '',
    searchActive: false,
    searchResults: null,
    sortKey: 'mtime',
    sortDir: 'desc',
    selected: new Set(),
    selectedFolders: new Set(),
    lastClicked: null,
    previewFile: null,
    previewViewer: null,
    pdfDoc: null,
    zoom: 1,
    limits: null,
    previewToken: 0,
    previewWidth: 720,
    previewMaximized: false
  };
  const PREVIEW_WIDTH_KEY = 'siku-preview-width';
  const PREVIEW_DEFAULT_WIDTH = 720;
  const PREVIEW_MIN_WIDTH = 360;
  const LIST_MIN_RATIO = 0.4;

  function $(id) { return document.getElementById(id); }

  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 3200);
  }

  function setBusy(on, text) {
    $('busy').hidden = !on;
    if (text) $('busy-text').textContent = text;
  }

  function showAuthError(message) {
    authError.hidden = !message;
    authError.textContent = message || '';
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function formatTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso || '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function iconHtml(kind, label) {
    return `<span class="file-ico ${escapeHtml(kind || 'file')}">${escapeHtml(label)}</span>`;
  }

  function rowActionHtml(action, title, path) {
    return `<button type="button" class="row-action${action === 'delete' ? ' danger' : ''}" data-action="${action}" title="${title}" aria-label="${title}"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg></button>`;
  }

  function rowActionsHtml() {
    return `<span class="row-actions">
      ${rowActionHtml('download', '下载', '<path d="M12 4v10"/><path d="M8 10l4 4 4-4"/><path d="M5 19h14"/>')}
      ${rowActionHtml('rename', '重命名', '<path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M13 7l4 4"/>')}
      ${rowActionHtml('move', '移动到', '<path d="M4 7h7l2 2h7v10H4z"/><path d="M12 12h5"/><path d="M15 10l2 2-2 2"/>')}
      ${rowActionHtml('delete', '删除', '<path d="M5 7h14"/><path d="M9 7V5h6v2"/><path d="M8 7l1 12h6l1-12"/>')}
    </span>`;
  }

  function iconLabel(kind) {
    if (kind === 'folder') return '夹';
    if (kind === 'word') return 'W';
    if (kind === 'excel') return 'X';
    if (kind === 'csv') return 'CSV';
    if (kind === 'ppt') return 'P';
    if (kind === 'pdf') return 'PDF';
    if (kind === 'text') return 'TXT';
    if (kind === 'image') return '图';
    return '文';
  }

  function applyState(next) {
    state.files = next.files || [];
    state.folders = next.folders || [];
    state.settings = next.settings || { autoLock: true };
    $('chk-autolock').checked = state.settings.autoLock !== false;
    if (state.folderId !== ROOT_ID && !state.folders.some((folder) => folder.id === state.folderId)) {
      state.folderId = ROOT_ID;
      state.view = 'all';
    }
    renderList();
    refreshUsage();
  }

  function folderById(id) {
    return state.folders.find((folder) => folder.id === id) || null;
  }

  function childFolders(parentId) {
    return state.folders.filter((folder) => folder.parentId === parentId);
  }

  function breadcrumbFolders() {
    const chain = [];
    let current = folderById(state.folderId);
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      chain.unshift(current);
      current = folderById(current.parentId);
    }
    return chain;
  }

  function compareRows(a, b) {
    const key = state.sortKey;
    const dir = state.sortDir === 'asc' ? 1 : -1;
    if (a.rowKind !== b.rowKind) return a.rowKind === 'folder' ? -1 : 1;
    if (key === 'size') return ((a.size || 0) - (b.size || 0)) * dir;
    if (key === 'mtime') return (new Date(a.mtime || 0) - new Date(b.mtime || 0)) * dir;
    const av = key === 'type' ? (a.type || '') : (a.name || '');
    const bv = key === 'type' ? (b.type || '') : (b.name || '');
    return String(av).localeCompare(String(bv), 'zh') * dir;
  }

  function currentRows() {
    if (state.searchActive) {
      return (state.searchResults || []).map((file) => ({ ...file, rowKind: 'file' })).sort(compareRows);
    }
    if (state.view === 'recent') {
      return state.files
        .filter((file) => file.lastUsedAt)
        .map((file) => ({ ...file, rowKind: 'file' }))
        .sort((a, b) => new Date(b.lastUsedAt) - new Date(a.lastUsedAt));
    }
    if (TYPE_TABS[state.view]) {
      const exts = TYPE_TABS[state.view].exts;
      return state.files
        .filter((file) => exts.includes(String(file.ext || '').toLowerCase()))
        .map((file) => ({ ...file, rowKind: 'file' }))
        .sort(compareRows);
    }
    const parentId = state.view === 'folder' ? state.folderId : ROOT_ID;
    const folders = childFolders(parentId).map((folder) => ({
      ...folder,
      rowKind: 'folder',
      type: '文件夹',
      kind: 'folder',
      size: 0
    }));
    const files = state.files
      .filter((file) => file.folderId === parentId)
      .map((file) => ({ ...file, rowKind: 'file' }));
    return folders.concat(files).sort(compareRows);
  }

  function renderBreadcrumb() {
    const box = $('breadcrumb');
    box.innerHTML = '';
    const insideFolder = !state.searchActive && state.view === 'folder' && state.folderId !== ROOT_ID;
    document.querySelectorAll('#list-tabs .list-tab').forEach((tab) => {
      const key = tab.dataset.tab;
      const active = !state.searchActive && (
        key === 'all'
          ? state.view === 'all' || state.view === 'folder'
          : state.view === key
      );
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (!insideFolder) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.textContent = '全部文件';
    rootBtn.addEventListener('click', () => showAll());
    box.append(rootBtn);
    breadcrumbFolders().forEach((folder, index, list) => {
      const sep = document.createElement('span');
      sep.textContent = '/';
      box.append(sep);
      if (index === list.length - 1) {
        const current = document.createElement('span');
        current.textContent = folder.name;
        box.append(current);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = folder.name;
        btn.addEventListener('click', () => openFolder(folder.id));
        box.append(btn);
      }
    });
  }

  function renderList() {
    const rows = currentRows();
    const body = $('file-body');
    body.innerHTML = '';
    let title = '全部文件';
    if (state.searchActive) title = '搜索结果';
    else if (state.view === 'recent') title = '最近';
    else if (TYPE_TABS[state.view]) title = TYPE_TABS[state.view].title;
    else if (state.view === 'folder') title = (folderById(state.folderId) || {}).name || '文件夹';
    $('scope-title').textContent = title;
    const actions = document.querySelector('.actions');
    if (actions) actions.hidden = state.searchActive || !(state.view === 'all' || state.view === 'folder');
    const fileCount = rows.filter((row) => row.rowKind === 'file').length;
    const folderCount = rows.filter((row) => row.rowKind === 'folder').length;
    $('scope-count').textContent = folderCount
      ? `共 ${folderCount} 个文件夹，${fileCount} 个文件`
      : `共 ${fileCount} 个文件`;
    renderBreadcrumb();
    const empty = $('empty');
    if (!rows.length) {
      empty.hidden = false;
      if (state.searchActive) $('empty-text').textContent = '没有找到匹配的文件';
      else if (state.view === 'recent') $('empty-text').textContent = '还没有最近打开或使用的文件';
      else if (TYPE_TABS[state.view]) $('empty-text').textContent = '没有这类文件';
      else $('empty-text').textContent = '这里还没有文件，可以上传文件或文件夹';
      $('btn-empty-upload').hidden = state.searchActive || state.view === 'recent' || !!TYPE_TABS[state.view];
    } else {
      empty.hidden = true;
    }
    rows.forEach((row) => {
      const tr = document.createElement('tr');
      tr.dataset.id = row.id;
      tr.dataset.kind = row.rowKind;
      const selected = row.rowKind === 'folder' ? state.selectedFolders.has(row.id) : state.selected.has(row.id);
      if (selected) tr.classList.add('selected');
      if (row.rowKind === 'folder') tr.classList.add('folder-row');
      const directCount = row.rowKind === 'folder'
        ? state.files.filter((file) => file.folderId === row.id).length
        : 0;
      const sizeText = row.rowKind === 'folder' ? `${directCount} 个文件` : formatSize(row.size);
      const timeText = formatTime(row.mtime);
      const nameHtml = row.rowKind === 'folder'
        ? `<span class="file-name">${escapeHtml(row.name)}</span><span class="folder-count">共 ${directCount} 个文件</span>`
        : `<span class="file-name">${escapeHtml(row.name)}</span>`;
      tr.innerHTML = `
        <td class="col-check"><input type="checkbox" ${selected ? 'checked' : ''} /></td>
        <td class="col-name"><div class="name-cell">${iconHtml(row.kind, iconLabel(row.kind))}${nameHtml}${rowActionsHtml()}</div></td>
        <td>${escapeHtml(row.type || '')}</td>
        <td>${escapeHtml(sizeText)}</td>
        <td>${escapeHtml(timeText)}</td>`;
      tr.addEventListener('click', (e) => onRowClick(e, row, rows));
      tr.addEventListener('dblclick', (e) => {
        if (e.target.closest && e.target.closest('.row-actions')) return;
        if (row.rowKind === 'folder') openFolder(row.id);
        else openPreview(row);
      });
      tr.querySelectorAll('.row-action').forEach((button) => {
        button.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          runRowAction(button.dataset.action, row);
        });
      });
      body.append(tr);
    });
    const selectable = rows.length > 0 && rows.every((row) => (
      row.rowKind === 'folder' ? state.selectedFolders.has(row.id) : state.selected.has(row.id)
    ));
    $('chk-all').checked = selectable;
  }

  function onRowClick(e, row, rows) {
    const key = row.rowKind === 'folder' ? 'selectedFolders' : 'selected';
    if (e.target.closest && e.target.closest('.row-actions')) return;
    if (e.target && e.target.type === 'checkbox') {
      if (e.target.checked) state[key].add(row.id);
      else state[key].delete(row.id);
      state.lastClicked = row.rowKind + ':' + row.id;
      renderList();
      return;
    }
    if (e.shiftKey && state.lastClicked) {
      const ids = rows.map((item) => item.rowKind + ':' + item.id);
      const a = ids.indexOf(state.lastClicked);
      const b = ids.indexOf(row.rowKind + ':' + row.id);
      const [from, to] = a < b ? [a, b] : [b, a];
      if (!e.ctrlKey && !e.metaKey) {
        state.selected.clear();
        state.selectedFolders.clear();
      }
      for (let i = from; i <= to; i += 1) {
        const item = rows[i];
        if (item.rowKind === 'folder') state.selectedFolders.add(item.id);
        else state.selected.add(item.id);
      }
      state.lastClicked = row.rowKind + ':' + row.id;
      renderList();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (state[key].has(row.id)) state[key].delete(row.id);
      else state[key].add(row.id);
      state.lastClicked = row.rowKind + ':' + row.id;
      renderList();
      return;
    }
    if (row.rowKind === 'folder') {
      openFolder(row.id);
      return;
    }
    state.selected.clear();
    state.selectedFolders.clear();
    state.selected.add(row.id);
    state.lastClicked = row.rowKind + ':' + row.id;
    renderList();
    if (e.target.closest && e.target.closest('.name-cell')) openPreview(row);
  }

  function selectedFileIds() {
    return Array.from(state.selected);
  }

  function selectedFolderIds() {
    return Array.from(state.selectedFolders);
  }

  function uploadFolderId() {
    if (state.searchActive || state.view === 'recent' || TYPE_TABS[state.view]) {
      return state.folderId && state.folderId !== ROOT_ID ? state.folderId : ROOT_ID;
    }
    if (state.view === 'folder') return state.folderId;
    return ROOT_ID;
  }

  function showCurrentFolder() {
    state.searchActive = false;
    state.search = '';
    $('search').value = '';
    state.selected.clear();
    state.selectedFolders.clear();
    if (state.folderId && state.folderId !== ROOT_ID && folderById(state.folderId)) state.view = 'folder';
    else {
      state.view = 'all';
      state.folderId = ROOT_ID;
    }
    renderList();
  }

  function showTypeTab(tab) {
    state.view = tab;
    state.searchActive = false;
    state.search = '';
    $('search').value = '';
    state.selected.clear();
    state.selectedFolders.clear();
    state.sortKey = 'mtime';
    state.sortDir = 'desc';
    closePreview(false);
    renderList();
  }

  function showAll() {
    state.view = 'all';
    state.folderId = ROOT_ID;
    state.searchActive = false;
    state.search = '';
    $('search').value = '';
    state.selected.clear();
    state.selectedFolders.clear();
    renderList();
  }

  function showRecent() {
    state.view = 'recent';
    state.searchActive = false;
    state.search = '';
    $('search').value = '';
    state.selected.clear();
    state.selectedFolders.clear();
    closePreview(false);
    renderList();
  }

  function openFolder(id) {
    state.view = 'folder';
    state.folderId = id;
    state.searchActive = false;
    state.search = '';
    $('search').value = '';
    state.selected.clear();
    state.selectedFolders.clear();
    closePreview(false);
    renderList();
  }

  function showAuth(initialized) {
    state.unlocked = false;
    state.files = [];
    state.folders = [];
    state.selected.clear();
    state.selectedFolders.clear();
    authView.hidden = false;
    appView.hidden = true;
    setupFields.hidden = initialized;
    unlockFields.hidden = !initialized;
    showAuthError('');
    $('setup-password').value = '';
    $('setup-confirm').value = '';
    $('unlock-password').value = '';
    closePreview(false);
  }

  function showApp() {
    state.unlocked = true;
    authView.hidden = true;
    appView.hidden = false;
    applyPreviewWidth(state.previewWidth || PREVIEW_DEFAULT_WIDTH);
  }

  const FONT_ZOOM = { small: 0.92, medium: 1, large: 1.14 };

  function applyFontSize(fontSize) {
    const next = FONT_ZOOM[fontSize] ? fontSize : 'medium';
    document.documentElement.dataset.font = next;
    document.documentElement.style.zoom = String(FONT_ZOOM[next]);
    const select = $('auth-font-size');
    if (select) select.value = next;
    document.querySelectorAll('[data-font-choice]').forEach((button) => {
      button.classList.toggle('active', button.dataset.fontChoice === next);
    });
  }

  async function setFontSize(fontSize) {
    applyFontSize(fontSize);
    const res = await api.setFontSize(fontSize);
    if (!res.ok) toast(res.message || '字体大小未能保存。');
  }

  async function boot() {
    const ui = await api.getUiSettings();
    applyFontSize(ui && ui.ok ? ui.fontSize : 'medium');
    const status = await api.status();
    state.limits = status.limits;
    if (status.unlocked) {
      const res = await api.getState();
      if (res.ok) {
        showApp();
        applyState(res.state);
        return;
      }
    }
    showAuth(status.initialized);
  }

  async function doSetup() {
    showAuthError('');
    const password = $('setup-password').value;
    const confirm = $('setup-confirm').value;
    const res = await api.setup(password, confirm);
    if (!res.ok) {
      showAuthError(res.message || '设置失败。');
      return;
    }
    showApp();
    applyState(res.state);
  }

  async function doUnlock() {
    showAuthError('');
    const password = $('unlock-password').value;
    const res = await api.unlock(password);
    if (!res.ok) {
      showAuthError(res.message || '解锁失败。');
      return;
    }
    showApp();
    state.view = 'all';
    state.folderId = ROOT_ID;
    applyState(res.state);
  }

  async function doLock() {
    await closePreview(true);
    await api.lock();
    const status = await api.status();
    showAuth(status.initialized);
  }

  function openModal({ title, bodyHtml, okText, onOk, hideCancel }) {
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = bodyHtml;
    $('modal-ok').textContent = okText || '确定';
    $('modal-cancel').hidden = !!hideCancel;
    $('modal').hidden = false;
    const close = () => { $('modal').hidden = true; };
    $('modal-cancel').onclick = close;
    $('modal-ok').onclick = async () => {
      const keep = await onOk();
      if (keep !== false) close();
    };
  }

  function promptText(title, value) {
    return new Promise((resolve) => {
      openModal({
        title,
        bodyHtml: `<input id="modal-input" value="${escapeHtml(value || '')}" maxlength="80" />`,
        onOk: () => {
          resolve($('modal-input').value);
        }
      });
      $('modal-cancel').onclick = () => { $('modal').hidden = true; resolve(null); };
      setTimeout(() => $('modal-input') && $('modal-input').focus(), 0);
    });
  }

  async function promptRename(folder) {
    const name = await promptText('重命名文件夹', folder.name);
    if (name == null) return;
    const res = await api.renameFolder(folder.id, name);
    if (!res.ok) return toast(res.message);
    applyState(res.state);
  }

  async function promptRenameFile(file) {
    const name = await promptText('重命名文件', file.name);
    if (name == null) return;
    const res = await api.renameFile(file.id, name);
    if (!res.ok) return toast(res.message);
    applyState(res.state);
    if (state.previewFile && state.previewFile.id === file.id) {
      state.previewFile = { ...state.previewFile, name };
      $('preview-title').textContent = name;
    }
    if (state.searchActive) await runSearch($('search').value);
  }

  async function runRowAction(action, row) {
    if (action === 'download') {
      if (row.rowKind === 'folder') await downloadSelected([], [row.id]);
      else await downloadSelected([row.id], []);
      return;
    }
    if (action === 'rename') {
      if (row.rowKind === 'folder') await promptRename(row);
      else await promptRenameFile(row);
      return;
    }
    if (action === 'move') {
      state.selected.clear();
      state.selectedFolders.clear();
      if (row.rowKind === 'folder') state.selectedFolders.add(row.id);
      else state.selected.add(row.id);
      await moveSelected();
      return;
    }
    if (action === 'delete') {
      state.selected.clear();
      state.selectedFolders.clear();
      if (row.rowKind === 'folder') state.selectedFolders.add(row.id);
      else state.selected.add(row.id);
      if (row.rowKind === 'folder') await confirmDeleteFolder(row);
      else await deleteSelected();
    }
  }

  async function confirmDeleteFolder(folder) {
    const count = folder.count || 0;
    const msg = count
      ? `确定删除文件夹「${folder.name}」？其中的 ${count} 个文件会一起删除，且不能在四库内恢复。`
      : `确定删除文件夹「${folder.name}」？`;
    openModal({
      title: '删除文件夹',
      bodyHtml: `<p>${escapeHtml(msg)}</p>`,
      okText: '删除',
      onOk: async () => {
        const res = await api.deleteFolder(folder.id);
        if (!res.ok) { toast(res.message); return false; }
        if (state.folderId === folder.id) {
          if (folder.parentId && folder.parentId !== ROOT_ID) openFolder(folder.parentId);
          else showAll();
        }
        applyState(res.state);
      }
    });
  }

  async function createFolderFlow() {
    const name = await promptText('新建文件夹', '');
    if (name == null) return;
    const res = await api.createFolder(uploadFolderId(), name);
    if (!res.ok) return toast(res.message);
    applyState(res.state);
  }

  async function handleUploadResult(res, originalPaths) {
    if (!res || res.canceled) return;
    if (!res.ok) return toast(res.message || '上传失败。');
    if (res.duplicates && res.duplicates.length) {
      await resolveDuplicates(res, originalPaths);
      return;
    }
    applyState(res.state);
    const failed = (res.results || []).filter((item) => !item.ok);
    const okFiles = (res.results || []).filter((item) => item.ok && item.file).length;
    const okFolders = (res.results || []).filter((item) => item.ok && item.folder).length;
    if (failed.length) {
      toast(`成功 ${okFiles} 个文件，失败 ${failed.length} 个：${failed[0].message}`);
    } else if (okFiles || okFolders) {
      toast(okFolders ? `已上传 ${okFolders} 个文件夹，${okFiles} 个文件` : `已上传 ${okFiles} 个文件`);
    }
  }

  function resolveDuplicates(res, originalPaths) {
    return new Promise((resolve) => {
      const names = res.duplicates.map((item) => item.name).join('、');
      openModal({
        title: '同名文件已存在',
        bodyHtml: `<p>以下文件已存在：${escapeHtml(names)}</p><p>请选择保留两者，或取消本次这些文件的上传。已成功的其他文件会保留。</p>`,
        okText: '保留两者',
        onOk: async () => {
          const decisions = {};
          const hints = {};
          res.duplicates.forEach((item) => {
            decisions[item.path] = 'keep';
            hints[item.path] = item.folderId;
          });
          const again = await api.uploadPaths(res.duplicates.map((item) => item.path), uploadFolderId(), decisions, hints);
          if (again.ok) applyState(again.state);
          const failed = (res.results || []).concat(again.results || []).filter((item) => !item.ok);
          if (failed.length) toast(failed[0].message);
          else toast('已保留同名文件');
          resolve();
        }
      });
      $('modal-cancel').onclick = async () => {
        $('modal').hidden = true;
        if (res.state) applyState(res.state);
        toast('已取消同名文件的本次上传');
        resolve();
      };
    });
  }

  async function uploadPicked() {
    setBusy(true, '正在处理…');
    try {
      const res = await api.pickUpload(uploadFolderId());
      await handleUploadResult(res);
    } finally {
      setBusy(false);
    }
  }

  async function uploadPickedFolder() {
    setBusy(true, '正在处理…');
    try {
      const res = await api.pickUploadFolder(uploadFolderId());
      await handleUploadResult(res);
    } finally {
      setBusy(false);
    }
  }

  async function uploadDropped(paths) {
    const inspect = await api.inspectPaths(paths);
    if (!inspect.ok) return toast(inspect.message);
    const usable = (inspect.items || []).filter((item) => item.kind === 'file' || item.kind === 'directory').map((item) => item.path);
    if (!usable.length) return toast('没有可上传的文件或文件夹。');
    setBusy(true, '正在处理…');
    try {
      const res = await api.uploadPaths(usable, uploadFolderId(), {});
      await handleUploadResult(res, usable);
    } finally {
      setBusy(false);
    }
  }

  async function downloadSelected(ids, folderIds) {
    const useIds = ids && ids.length ? ids : selectedFileIds();
    const useFolders = folderIds || (ids && ids.length ? [] : selectedFolderIds());
    if (!useIds.length && !useFolders.length) return toast('请先选择要下载的文件或文件夹。');
    setBusy(true, '正在下载…');
    try {
      const res = await api.download(useIds, useFolders);
      if (res.canceled) return;
      if (!res.ok) return toast(res.message);
      if (res.needDecision) {
        setBusy(false);
        await decideConflicts(res);
        return;
      }
      finishDownloadToast(res);
      const latest = await api.getState();
      if (latest.ok) applyState(latest.state);
    } finally {
      setBusy(false);
    }
  }

  function decideConflicts(res) {
    return new Promise((resolve) => {
      const rows = res.conflicts.map((item) => `
        <div class="conflict-row">
          <span>${escapeHtml(item.name)}</span>
          <select data-id="${item.id}">
            <option value="overwrite">覆盖</option>
            <option value="rename">重命名</option>
            <option value="skip">跳过</option>
          </select>
        </div>`).join('');
      openModal({
        title: '目标位置已有同名文件',
        bodyHtml: `<p>请选择覆盖、重命名或跳过。</p>${rows}`,
        onOk: async () => {
          const decisions = {};
          $('modal-body').querySelectorAll('select').forEach((sel) => {
            decisions[sel.dataset.id] = sel.value;
          });
          setBusy(true, '正在下载…');
          const done = await api.resolveDownloadConflicts({ decisions });
          setBusy(false);
          finishDownloadToast(done);
          const latest = await api.getState();
          if (latest.ok) applyState(latest.state);
          resolve();
        }
      });
      $('modal-cancel').onclick = () => { $('modal').hidden = true; resolve(); };
    });
  }

  function finishDownloadToast(res) {
    if (!res || !res.ok) return toast((res && res.message) || '下载失败。');
    const okCount = (res.results || []).filter((item) => item.ok).length;
    const fail = (res.results || []).filter((item) => !item.ok && !item.skipped);
    if (fail.length) toast(`下载完成 ${okCount} 个，失败 ${fail.length} 个：${fail[0].message}`);
    else toast(`已下载 ${okCount} 个文件。下载结果不受四库密码保护，请自行保管。`);
    if (okCount) {
      openModal({
        title: '下载完成',
        bodyHtml: '<p>下载到本地的文件是普通明文，不再受四库密码保护，请自行保管。</p>',
        hideCancel: true,
        onOk: () => true
      });
    }
  }

  async function deleteSelected() {
    const fileIds = selectedFileIds();
    const folderIds = selectedFolderIds();
    if (!fileIds.length && !folderIds.length) return toast('请先选择要删除的文件或文件夹。');
    const text = folderIds.length
      ? `确定删除选中的内容？文件夹里的文件会一起删除，且不能在四库内恢复。`
      : (fileIds.length === 1
        ? '确定删除这个文件？删除后不能在四库内恢复。'
        : `确定删除选中的 ${fileIds.length} 个文件？删除后不能在四库内恢复。`);
    openModal({
      title: '确认删除',
      bodyHtml: `<p>${escapeHtml(text)}</p>`,
      okText: '删除',
      onOk: async () => {
        const res = await api.remove(fileIds, folderIds);
        if (!res.ok) { toast(res.message); return false; }
        if (state.previewFile && fileIds.includes(state.previewFile.id)) await closePreview(true);
        state.selected.clear();
        state.selectedFolders.clear();
        applyState(res.state);
        if (state.searchActive) await runSearch($('search').value);
      }
    });
  }

  function folderOptions(exceptIds) {
    const blocked = new Set();
    (exceptIds || []).forEach((id) => {
      blocked.add(id);
      state.folders.forEach((folder) => {
        if ((folder.path || '').startsWith(((folderById(id) || {}).path || id) + '/')) blocked.add(folder.id);
      });
    });
    const options = [`<option value="${ROOT_ID}">全部文件</option>`];
    state.folders
      .slice()
      .sort((a, b) => String(a.path || a.name).localeCompare(String(b.path || b.name), 'zh'))
      .forEach((folder) => {
        if (blocked.has(folder.id)) return;
        options.push(`<option value="${folder.id}">${escapeHtml(folder.path || folder.name)}</option>`);
      });
    return options.join('');
  }

  async function moveSelected() {
    const fileIds = selectedFileIds();
    const folderIds = selectedFolderIds();
    if (!fileIds.length && !folderIds.length) return toast('请先选择要移动的文件或文件夹。');
    openModal({
      title: '移动到文件夹',
      bodyHtml: `<select id="move-target">${folderOptions(folderIds)}</select>`,
      onOk: async () => {
        const res = await api.move(fileIds, folderIds, $('move-target').value);
        if (!res.ok) { toast(res.message); return false; }
        state.selected.clear();
        state.selectedFolders.clear();
        applyState(res.state);
        if (state.searchActive) await runSearch($('search').value);
      }
    });
  }

  async function runSearch(keyword) {
    const q = String(keyword || '').trim();
    if (!q) {
      state.searchActive = false;
      state.searchResults = null;
      renderList();
      return;
    }
    const res = await api.search(q);
    if (!res.ok) return toast(res.message);
    state.searchActive = true;
    state.searchResults = res.files || [];
    state.selected.clear();
    state.selectedFolders.clear();
    renderList();
  }

  function destroyPreviewResources() {
    if (state.previewViewer && typeof state.previewViewer.destroy === 'function') {
      try { state.previewViewer.destroy(); } catch {}
    }
    if (state.pdfDoc && typeof state.pdfDoc.destroy === 'function') {
      try { state.pdfDoc.destroy(); } catch {}
    }
    state.previewViewer = null;
    state.pdfDoc = null;
    state.previewFile = null;
  }

  async function closePreview(notifyMain) {
    state.previewToken += 1;
    destroyPreviewResources();
    $('preview-pane').hidden = true;
    setPreviewMaximized(false);
    $('preview-body').innerHTML = '';
    $('preview-body').classList.remove('office', 'pdf-scroll');
    if (notifyMain) await api.closePreview();
  }

  function base64ToBytes(dataBase64) {
    const raw = atob(dataBase64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function resetPreviewTools() {
    $('btn-zoom-in').hidden = true;
    $('btn-zoom-out').hidden = true;
    $('page-label').hidden = true;
  }

  async function renderOffice(preview) {
    const body = $('preview-body');
    body.classList.add('office');
    body.innerHTML = '';
    const host = document.createElement('div');
    host.className = 'office-host';
    body.append(host);
    if (!window.YunShenOfficeViewer || !window.YunShenOfficeViewer.mountViewer) {
      throw new Error('表格或演示预览组件未能加载。');
    }
    const bytes = base64ToBytes(preview.dataBase64);
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('预览超时，可下载后打开。'));
        }
      }, 15000);
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      state.previewViewer = window.YunShenOfficeViewer.mountViewer(host, {
        buffer: bytes.buffer,
        filename: preview.filename || (state.previewFile && state.previewFile.name) || 'file',
        options: {
          renderers: window.YunShenOfficeViewer.renderers,
          rendererMode: 'replace',
          locale: 'zh-CN',
          toolbar: false,
          spreadsheet: { worker: false },
          presentation: {
            workerUrl: new URL('./vendor/file-viewer/vendor/pptx/pptx.worker.js', location.href).href,
            pptModuleUrl: new URL('./vendor/file-viewer/vendor/ppt/dist/pptjs.mjs', location.href).href,
            pptWorkerUrl: new URL('./vendor/file-viewer/vendor/ppt/dist/pptjs.worker.js', location.href).href,
            pptWorker: false
          }
        },
        onStateChange(viewState) {
          if (viewState && viewState.error) finish(viewState.error);
          else if (viewState && viewState.ready) finish();
        }
      });
    });
  }

  async function renderPreview(preview) {
    const body = $('preview-body');
    body.classList.remove('office', 'pdf-scroll');
    body.innerHTML = '';
    resetPreviewTools();
    if (preview.kind === 'image') {
      $('btn-zoom-in').hidden = false;
      $('btn-zoom-out').hidden = false;
      state.zoom = 1;
      const img = document.createElement('img');
      img.src = `data:${preview.mime};base64,${preview.dataBase64}`;
      img.alt = state.previewFile ? state.previewFile.name : '';
      img.className = 'preview-image';
      body.append(img);
    } else if (preview.kind === 'text') {
      const pre = document.createElement('pre');
      pre.textContent = preview.text;
      body.append(pre);
    } else if (preview.kind === 'word') {
      const view = document.createElement('div');
      view.className = 'word-view';
      view.innerHTML = preview.html;
      body.append(view);
    } else if (preview.kind === 'csv') {
      const view = document.createElement('div');
      view.className = 'csv-view';
      view.innerHTML = preview.html;
      body.append(view);
    } else if (preview.kind === 'pdf') {
      await renderPdf(preview.dataBase64);
    } else if (preview.kind === 'spreadsheet' || preview.kind === 'presentation') {
      await renderOffice(preview);
    }
  }

  async function openPreview(file) {
    if (!file || file.rowKind === 'folder') return;
    if (state.previewFile && state.previewFile.id === file.id && !$('preview-pane').hidden) return;
    const token = ++state.previewToken;
    destroyPreviewResources();
    setBusy(true, '正在解密并打开预览…');
    try {
      const res = await api.preview(file.id);
      if (token !== state.previewToken) return;
      if (!res.ok) {
        openModal({
          title: '无法预览',
          bodyHtml: `<p>${escapeHtml(res.message || '无法预览该文件。')}</p><p>仍可尝试下载后用其他程序打开。</p>`,
          okText: '下载',
          onOk: async () => { await downloadSelected([file.id], []); }
        });
        return;
      }
      const preview = res.preview;
      if (preview.kind === 'unsupported' || preview.kind === 'too-large') {
        openModal({
          title: preview.kind === 'too-large' ? '文件过大' : '暂不支持预览',
          bodyHtml: `<p>${escapeHtml(preview.message)}</p>`,
          okText: '下载',
          onOk: async () => { await downloadSelected([file.id], []); }
        });
        return;
      }
      state.previewFile = res.file || file;
      $('preview-title').textContent = state.previewFile.name;
      $('preview-pane').hidden = false;
      setPreviewMaximized(false);
      applyPreviewWidth(state.previewWidth);
      try {
        await renderPreview(preview);
      } catch (err) {
        await closePreview(true);
        openModal({
          title: '无法预览',
          bodyHtml: `<p>${escapeHtml((err && err.message) || '无法预览该文件。')}</p><p>仍可尝试下载后用其他程序打开。</p>`,
          okText: '下载',
          onOk: async () => { await downloadSelected([file.id], []); }
        });
        return;
      }
      if (res.state) {
        state.files = res.state.files || state.files;
        state.folders = res.state.folders || state.folders;
        if (state.view === 'recent') renderList();
      }
    } finally {
      if (token === state.previewToken) setBusy(false);
    }
  }

  async function renderPdf(dataBase64) {
    if (!window.pdfjsLib) {
      throw new Error('PDF 预览组件未能加载。');
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = '../../node_modules/pdfjs-dist/build/pdf.worker.min.js';
    const token = state.previewToken;
    const doc = await pdfjsLib.getDocument({ data: base64ToBytes(dataBase64) }).promise;
    if (token !== state.previewToken) {
      if (typeof doc.destroy === 'function') doc.destroy();
      return;
    }
    state.pdfDoc = doc;
    const body = $('preview-body');
    body.classList.add('pdf-scroll');
    body.innerHTML = '';
    const list = document.createElement('div');
    list.className = 'pdf-pages';
    body.append(list);
    $('page-label').hidden = false;
    $('page-label').textContent = `共 ${doc.numPages} 页`;
    const first = await doc.getPage(1);
    const sample = first.getViewport({ scale: 1.15 });
    const placeholderHeight = Math.max(240, Math.round(sample.height));
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const wrap = document.createElement('div');
      wrap.className = 'pdf-page';
      wrap.dataset.page = String(pageNumber);
      wrap.style.minHeight = placeholderHeight + 'px';
      list.append(wrap);
    }
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      if (token !== state.previewToken || state.pdfDoc !== doc) return;
      await drawPdfPage(doc, pageNumber);
    }
    if (token === state.previewToken) body.scrollTop = 0;
  }

  async function drawPdfPage(doc, pageNumber) {
    const wrap = $('preview-body').querySelector(`.pdf-page[data-page="${pageNumber}"]`);
    if (!wrap) return;
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1.15 });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: ctx, viewport }).promise;
    wrap.innerHTML = '';
    wrap.style.minHeight = '';
    wrap.append(canvas);
  }

  async function refreshUsage() {
    const res = await api.usage();
    if (!res.ok || !res.usage) return;
    $('usage-vault').textContent = formatSize(res.usage.vaultBytes || 0);
  }

  function setMaximizedButton(maximized) {
    const btn = $('btn-win-max');
    btn.classList.toggle('restored', !!maximized);
    btn.title = maximized ? '还原' : '最大化';
    btn.setAttribute('aria-label', maximized ? '还原' : '最大化');
  }

  async function exportBackup() {
    if (!state.unlocked) return toast('请先解锁后再导出备份。');
    setBusy(true, '正在导出加密备份…');
    try {
      const res = await api.exportBackup();
      if (res.canceled) return;
      if (!res.ok) return toast(res.message || '导出备份失败。');
      openModal({
        title: '备份已导出',
        bodyHtml: `<p>${escapeHtml(res.notice || '备份仍是加密数据。')}</p><p>备份文件可以拷到另一台电脑。还原时需要原密码，忘记密码不能靠备份找回文件。</p>`,
        hideCancel: true,
        onOk: () => true
      });
    } finally {
      setBusy(false);
    }
  }

  function askPassword(title) {
    return new Promise((resolve) => {
      openModal({
        title,
        bodyHtml: '<label>原仓库密码</label><input id="restore-password" type="password" autocomplete="current-password" /><p class="hint">忘记密码无法靠备份还原出文件内容。</p>',
        okText: '还原',
        onOk: () => {
          resolve($('restore-password').value);
        }
      });
      $('modal-cancel').onclick = () => { $('modal').hidden = true; resolve(null); };
    });
  }

  async function restoreBackupFlow() {
    const picked = await api.pickBackup();
    if (!picked || picked.canceled) return;
    if (!picked.ok) return toast(picked.message || '无法选择备份。');
    if (picked.initialized) {
      const confirmed = await new Promise((resolve) => {
        openModal({
          title: '确认替换当前仓库',
          bodyHtml: '<p>还原会替换当前正在使用的仓库。当前仓库中的文件和文件夹将被备份内容取代，且不能从本机找回。</p><p>请确认已经导出需要保留的备份。</p>',
          okText: '确认替换',
          onOk: () => { resolve(true); }
        });
        $('modal-cancel').onclick = () => { $('modal').hidden = true; resolve(false); };
      });
      if (!confirmed) return;
    }
    const password = await askPassword('输入原仓库密码');
    if (password == null) return;
    setBusy(true, '正在还原备份…');
    try {
      const res = await api.restoreBackup({
        path: picked.path,
        password,
        confirmed: !!picked.initialized
      });
      if (!res.ok) {
        toast(res.message || '还原失败。');
        return;
      }
      await closePreview(false);
      const status = await api.status();
      showAuth(status.initialized);
      toast(res.notice || '仓库已还原，请使用原密码解锁。');
    } finally {
      setBusy(false);
    }
  }

  function changePassword() {
    openModal({
      title: '修改密码',
      bodyHtml: `
        <label>当前密码</label><input id="pw-cur" type="password" />
        <label>新密码</label><input id="pw-new" type="password" />
        <label>确认新密码</label><input id="pw-cfm" type="password" />
        <p class="hint">忘记密码无法找回。修改成功后只能使用新密码解锁。</p>`,
      onOk: async () => {
        setBusy(true, '正在修改密码…');
        const res = await api.changePassword({
          currentPassword: $('pw-cur').value,
          newPassword: $('pw-new').value,
          confirm: $('pw-cfm').value
        });
        setBusy(false);
        if (!res.ok) { toast(res.message); return false; }
        toast('密码已修改。');
      }
    });
  }

  function showHelp() {
    const limits = state.limits || { imageMb: 80, pdfMb: 40, textMb: 8, wordMb: 30, sheetMb: 30, slideMb: 40 };
    openModal({
      title: '使用说明',
      bodyHtml: `
        <p>忘记密码无法找回。四库不保存密码，也不提供重置后查看旧文件的途径。</p>
        <p>下载到本地的文件是明文，不再受四库密码保护。</p>
        <p>导出的备份仍是加密数据，拷到另一台电脑后需要原密码才能还原。忘记密码时，备份也不能还原出明文。</p>
        <p>可以新建文件夹，也可以把文件夹直接拖进窗口。文件夹里的文件会加密保存，并保留原来的文件夹结构。</p>
        <p>文件夹和文件在同一个列表里。点击或双击文件夹进入。进入子文件夹后，用路径回到上级，例如「全部文件 / 资料夹」。文件夹不会打开预览。</p>
        <p>文件夹名后面会显示「共 N 个文件」，只统计该文件夹里的文件，不统计子文件夹里的文件。</p>
        <p>勾选复选框只用于多选、下载、删除和移动，不会打开预览。只有点击文件名，才会在右侧预览。</p>
        <p>鼠标移到某一行时，文件名右侧会出现下载、重命名、移动到、删除图标，图标为黑色加粗。图标出现时文件名宽度不变。顶部搜索框右侧依次是下载、删除、锁定、更多。上传、上传文件夹、新建文件夹、重命名、移动到只在「全部」页签下面显示。最近、Word、Excel、PPT、SQL、MD、图片页签不显示这个工具栏。</p>
        <p>列表顶部可切换全部、最近、Word、Excel、PPT、SQL、MD、图片。类型页签按修改时间从新到旧排列。</p>
        <p>搜索只匹配文件名和文件夹名，不搜索正文。</p>
        <p>点击文件后，右侧显示预览。列表仍留在主区域。预览默认较宽，拖动预览左侧边缘可以调整宽度。拖动时文件列表最少占主区域宽度的 40%。预览可以最大化，占满主区域，再还原回原来的宽度。CSV 会按表格显示。PDF 会列出全部页面，用右侧预览的滚动条往下看完全文。</p>
        <p>预览上限：图片 ${limits.imageMb} MB，PDF ${limits.pdfMb} MB，文本 ${limits.textMb} MB，Word ${limits.wordMb} MB，表格 ${limits.sheetMb} MB，演示 ${limits.slideMb} MB。超出后请下载打开。</p>
        <p>仓库占用只统计加密后的仓库数据。</p>
        <p>没有回收站。删除后不能在四库内恢复。</p>`,
      hideCancel: true,
      onOk: () => true
    });
  }

  function previewWidthBounds() {
    const workspace = document.querySelector('.workspace');
    const measured = workspace ? workspace.getBoundingClientRect().width : 0;
    const total = measured >= PREVIEW_MIN_WIDTH + 1 ? measured : window.innerWidth;
    const listMin = Math.ceil(total * LIST_MIN_RATIO);
    const max = Math.max(PREVIEW_MIN_WIDTH, Math.floor(total - listMin));
    return { min: PREVIEW_MIN_WIDTH, max };
  }

  function applyPreviewWidth(width) {
    const bounds = previewWidthBounds();
    const next = Math.min(bounds.max, Math.max(bounds.min, Math.round(Number(width) || PREVIEW_DEFAULT_WIDTH)));
    state.previewWidth = next;
    document.documentElement.style.setProperty('--preview-width', next + 'px');
    return next;
  }

  function loadPreviewWidth() {
    const saved = Number(localStorage.getItem(PREVIEW_WIDTH_KEY));
    applyPreviewWidth(Number.isFinite(saved) && saved > 0 ? saved : PREVIEW_DEFAULT_WIDTH);
  }

  function bindPreviewResize() {
    const handle = $('preview-resizer');
    let dragging = false;
    loadPreviewWidth();
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      document.body.classList.add('preview-resizing');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const workspace = document.querySelector('.workspace').getBoundingClientRect();
      applyPreviewWidth(workspace.right - e.clientX);
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('preview-resizing');
      localStorage.setItem(PREVIEW_WIDTH_KEY, String(state.previewWidth));
    });
    window.addEventListener('resize', () => {
      if (!state.previewMaximized) applyPreviewWidth(state.previewWidth);
    });
  }

  function setPreviewMaximized(on) {
    state.previewMaximized = !!on;
    const workspace = document.querySelector('.workspace');
    if (workspace) workspace.classList.toggle('preview-max', state.previewMaximized);
    const button = $('btn-preview-max');
    if (button) button.textContent = state.previewMaximized ? '还原' : '最大化';
    if (!state.previewMaximized) applyPreviewWidth(state.previewWidth);
  }

  function bind() {
    $('btn-setup').addEventListener('click', doSetup);
    $('btn-unlock').addEventListener('click', doUnlock);
    $('setup-confirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSetup(); });
    $('unlock-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doUnlock(); });
    $('btn-lock').addEventListener('click', doLock);
    $('btn-upload').addEventListener('click', uploadPicked);
    $('btn-upload-folder').addEventListener('click', uploadPickedFolder);
    $('btn-empty-upload').addEventListener('click', uploadPicked);
    $('btn-download').addEventListener('click', () => downloadSelected());
    $('btn-delete').addEventListener('click', deleteSelected);
    $('btn-move').addEventListener('click', moveSelected);
    $('btn-new-folder-main').addEventListener('click', createFolderFlow);
    $('btn-rename').addEventListener('click', () => {
      const folderIds = selectedFolderIds();
      const fileIds = selectedFileIds();
      if (folderIds.length === 1 && !fileIds.length) {
        const folder = folderById(folderIds[0]);
        if (folder) promptRename(folder);
        return;
      }
      if (fileIds.length === 1 && !folderIds.length) {
        const file = state.files.find((item) => item.id === fileIds[0]);
        if (file) promptRenameFile(file);
        return;
      }
      toast('请选择一个文件或文件夹再重命名。');
    });
    document.querySelectorAll('#list-tabs .list-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const key = tab.dataset.tab;
        if (key === 'all') showCurrentFolder();
        else if (key === 'recent') showRecent();
        else showTypeTab(key);
      });
    });
    $('btn-restore-auth').addEventListener('click', restoreBackupFlow);
    $('btn-win-min').addEventListener('click', () => api.windowMinimize());
    $('btn-win-max').addEventListener('click', async () => {
      const res = await api.windowToggleMaximize();
      setMaximizedButton(res && res.maximized);
    });
    $('btn-win-close').addEventListener('click', () => api.windowClose());
    $('titlebar-drag').addEventListener('dblclick', async () => {
      const res = await api.windowToggleMaximize();
      setMaximizedButton(res && res.maximized);
    });
    $('titlebar-brand').addEventListener('dblclick', async () => {
      const res = await api.windowToggleMaximize();
      setMaximizedButton(res && res.maximized);
    });
    api.windowIsMaximized().then((res) => setMaximizedButton(res && res.maximized));
    api.onWindowState((payload) => setMaximizedButton(payload && payload.maximized));
    $('btn-more').addEventListener('click', () => { $('more-menu').hidden = !$('more-menu').hidden; });
    $('btn-export').addEventListener('click', () => { $('more-menu').hidden = true; exportBackup(); });
    $('btn-restore').addEventListener('click', () => { $('more-menu').hidden = true; restoreBackupFlow(); });
    $('btn-refresh-usage').addEventListener('click', () => { $('more-menu').hidden = true; refreshUsage(); });
    $('btn-change-pw').addEventListener('click', () => { $('more-menu').hidden = true; changePassword(); });
    $('btn-help').addEventListener('click', () => { $('more-menu').hidden = true; showHelp(); });
    $('auth-font-size').addEventListener('change', () => setFontSize($('auth-font-size').value));
    document.querySelectorAll('[data-font-choice]').forEach((button) => {
      button.addEventListener('click', () => setFontSize(button.dataset.fontChoice));
    });
    $('chk-autolock').addEventListener('change', async () => {
      const res = await api.setAutoLock($('chk-autolock').checked);
      if (res.ok) applyState(res.state);
    });
    bindPreviewResize();
    $('btn-preview-max').addEventListener('click', () => setPreviewMaximized(!state.previewMaximized));
    $('btn-preview-close').addEventListener('click', () => closePreview(true));
    $('btn-preview-download').addEventListener('click', () => {
      if (state.previewFile) downloadSelected([state.previewFile.id], []);
    });
    $('btn-zoom-in').addEventListener('click', () => {
      state.zoom = Math.min(4, (state.zoom || 1) + 0.2);
      const img = $('preview-body').querySelector('.preview-image');
      if (img) img.style.width = (state.zoom * 100) + '%';
    });
    $('btn-zoom-out').addEventListener('click', () => {
      state.zoom = Math.max(0.2, (state.zoom || 1) - 0.2);
      const img = $('preview-body').querySelector('.preview-image');
      if (img) img.style.width = (state.zoom * 100) + '%';
    });
    let searchTimer = null;
    $('search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch($('search').value), 120);
    });
    $('btn-clear-search').addEventListener('click', () => {
      $('search').value = '';
      runSearch('');
    });
    $('chk-all').addEventListener('change', () => {
      const rows = currentRows();
      if ($('chk-all').checked) {
        rows.forEach((row) => {
          if (row.rowKind === 'folder') state.selectedFolders.add(row.id);
          else state.selected.add(row.id);
        });
      } else {
        rows.forEach((row) => {
          if (row.rowKind === 'folder') state.selectedFolders.delete(row.id);
          else state.selected.delete(row.id);
        });
      }
      renderList();
    });
    document.querySelectorAll('th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        else {
          state.sortKey = key;
          state.sortDir = key === 'mtime' ? 'desc' : 'asc';
        }
        renderList();
      });
    });
    ['dragenter', 'dragover'].forEach((ev) => {
      window.addEventListener(ev, (e) => {
        e.preventDefault();
        if (state.unlocked) $('drop-mask').hidden = false;
      });
    });
    window.addEventListener('dragleave', (e) => {
      if (e.target === document.documentElement || e.relatedTarget === null) $('drop-mask').hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      $('drop-mask').hidden = true;
      if (!state.unlocked) return;
      const paths = Array.from(e.dataTransfer.files || []).map((file) => api.pathForFile(file)).filter(Boolean);
      await uploadDropped(paths);
    });

    const bump = () => api.activity();
    window.addEventListener('mousemove', bump);
    window.addEventListener('keydown', bump);
    window.addEventListener('click', bump);

    api.onProgress((payload) => {
      if (!payload) return;
      if (payload.done) setBusy(false);
      else setBusy(true, payload.text || '正在处理…');
    });
    api.onAutoLock(() => {
      closePreview(false);
      api.status().then((status) => showAuth(status.initialized));
      toast('长时间无操作，已自动锁定。');
    });
    document.addEventListener('click', (e) => {
      if (!$('btn-more').contains(e.target) && !$('more-menu').contains(e.target)) {
        $('more-menu').hidden = true;
      }
    });
  }

  bind();
  boot();
})();
