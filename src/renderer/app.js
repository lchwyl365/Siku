(() => {
  const api = window.yunshen;
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');
  const setupFields = document.getElementById('setup-fields');
  const unlockFields = document.getElementById('unlock-fields');
  const authError = document.getElementById('auth-error');
  const state = {
    unlocked: false,
    files: [],
    categories: [],
    settings: { autoLock: true },
    currentCat: 'all',
    search: '',
    searchActive: false,
    sortKey: 'addedAt',
    sortDir: 'desc',
    selected: new Set(),
    lastClicked: null,
    previewFile: null,
    zoom: 1,
    pdfDoc: null,
    pdfPage: 1,
    limits: null
  };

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

  function applyState(next) {
    state.files = next.files || [];
    state.categories = next.categories || [];
    state.settings = next.settings || { autoLock: true };
    $('chk-autolock').checked = state.settings.autoLock !== false;
    renderSidebar();
    renderList();
  }

  function currentFiles() {
    let list = state.files.slice();
    if (state.searchActive) {
      // already replaced by search results in state.searchResults
      list = (state.searchResults || []).slice();
    } else if (state.currentCat !== 'all') {
      list = list.filter((f) => f.categoryId === state.currentCat);
    }
    const key = state.sortKey;
    const dir = state.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      let av = a[key];
      let bv = b[key];
      if (key === 'category') {
        av = a.categoryName;
        bv = b.categoryName;
      }
      if (key === 'size') return (a.size - b.size) * dir;
      if (key === 'addedAt') return (new Date(a.addedAt) - new Date(b.addedAt)) * dir;
      return String(av || '').localeCompare(String(bv || ''), 'zh') * dir;
    });
    return list;
  }

  function renderSidebar() {
    const allCount = state.files.length;
    const uncat = state.categories.find((c) => c.id === 'uncategorized');
    $('count-all').textContent = String(allCount);
    $('count-uncat').textContent = String(uncat ? uncat.count : 0);
    $('nav-all').classList.toggle('active', !state.searchActive && state.currentCat === 'all');
    $('nav-uncat').classList.toggle('active', !state.searchActive && state.currentCat === 'uncategorized');
    const box = $('cat-list');
    box.innerHTML = '';
    state.categories.filter((c) => !c.system).forEach((cat) => {
      const row = document.createElement('div');
      row.className = 'cat-row';
      const btn = document.createElement('button');
      btn.className = 'cat-item' + (!state.searchActive && state.currentCat === cat.id ? ' active' : '');
      btn.innerHTML = `<span>${escapeHtml(cat.name)}</span><span class="count">${cat.count}</span>`;
      btn.addEventListener('click', () => selectCategory(cat.id));
      const ops = document.createElement('div');
      ops.className = 'cat-ops';
      const rename = document.createElement('button');
      rename.textContent = '改';
      rename.title = '重命名';
      rename.addEventListener('click', (e) => { e.stopPropagation(); promptRename(cat); });
      const del = document.createElement('button');
      del.textContent = '删';
      del.title = '删除分类';
      del.addEventListener('click', (e) => { e.stopPropagation(); confirmDeleteCategory(cat); });
      ops.append(rename, del);
      row.append(btn, ops);
      box.append(row);
    });
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderList() {
    const files = currentFiles();
    const body = $('file-body');
    body.innerHTML = '';
    const title = state.searchActive
      ? '搜索结果'
      : (state.currentCat === 'all'
        ? '全部文件'
        : ((state.categories.find((c) => c.id === state.currentCat) || {}).name || '文件'));
    $('scope-title').textContent = title;
    $('scope-count').textContent = `共 ${files.length} 个文件`;
    const empty = $('empty');
    if (!files.length) {
      empty.hidden = false;
      $('empty-text').textContent = state.searchActive ? '没有找到匹配的文件' : '还没有文件，点击上传开始使用';
      $('btn-empty-upload').hidden = state.searchActive;
    } else {
      empty.hidden = true;
    }
    files.forEach((file) => {
      const tr = document.createElement('tr');
      tr.dataset.id = file.id;
      if (state.selected.has(file.id)) tr.classList.add('selected');
      tr.innerHTML = `
        <td class="col-check"><input type="checkbox" ${state.selected.has(file.id) ? 'checked' : ''} /></td>
        <td><div class="name-cell"><span class="file-ico">${escapeHtml((file.type || 'FILE').slice(0, 3))}</span><span>${escapeHtml(file.name)}</span></div></td>
        <td>${escapeHtml(file.categoryName)}</td>
        <td>${escapeHtml(file.type)}</td>
        <td title="${file.size} 字节">${formatSize(file.size)}</td>
        <td>${formatTime(file.addedAt)}</td>`;
      tr.addEventListener('click', (e) => onRowClick(e, file, files));
      tr.addEventListener('dblclick', () => openPreview(file));
      body.append(tr);
    });
    $('chk-all').checked = files.length > 0 && files.every((f) => state.selected.has(f.id));
  }

  function onRowClick(e, file, files) {
    if (e.target && e.target.type === 'checkbox') {
      if (e.target.checked) state.selected.add(file.id);
      else state.selected.delete(file.id);
      state.lastClicked = file.id;
      renderList();
      return;
    }
    if (e.shiftKey && state.lastClicked) {
      const ids = files.map((f) => f.id);
      const a = ids.indexOf(state.lastClicked);
      const b = ids.indexOf(file.id);
      const [from, to] = a < b ? [a, b] : [b, a];
      if (!e.ctrlKey && !e.metaKey) state.selected.clear();
      for (let i = from; i <= to; i += 1) state.selected.add(ids[i]);
    } else if (e.ctrlKey || e.metaKey) {
      if (state.selected.has(file.id)) state.selected.delete(file.id);
      else state.selected.add(file.id);
    } else {
      state.selected.clear();
      state.selected.add(file.id);
    }
    state.lastClicked = file.id;
    renderList();
  }

  function selectedIds() {
    return Array.from(state.selected);
  }

  function selectedFiles() {
    const ids = state.selected;
    const source = state.searchActive ? (state.searchResults || []) : state.files;
    return source.filter((f) => ids.has(f.id));
  }

  function uploadCategoryId() {
    if (state.searchActive) return 'uncategorized';
    if (state.currentCat && state.currentCat !== 'all') return state.currentCat;
    return 'uncategorized';
  }

  function selectCategory(id) {
    state.currentCat = id;
    state.searchActive = false;
    state.search = '';
    $('search').value = '';
    state.selected.clear();
    closePreview(false);
    renderSidebar();
    renderList();
  }

  function showAuth(initialized) {
    state.unlocked = false;
    state.files = [];
    state.categories = [];
    state.selected.clear();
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
  }

  async function boot() {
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
    state.currentCat = 'all';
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
        bodyHtml: `<input id="modal-input" value="${escapeHtml(value || '')}" maxlength="32" />`,
        onOk: () => {
          resolve($('modal-input').value);
        }
      });
      $('modal-cancel').onclick = () => { $('modal').hidden = true; resolve(null); };
      setTimeout(() => $('modal-input') && $('modal-input').focus(), 0);
    });
  }

  async function promptRename(cat) {
    const name = await promptText('重命名分类', cat.name);
    if (name == null) return;
    const res = await api.renameCategory(cat.id, name);
    if (!res.ok) return toast(res.message);
    applyState(res.state);
  }

  async function confirmDeleteCategory(cat) {
    const count = cat.count || 0;
    const msg = count
      ? `分类「${cat.name}」下还有 ${count} 个文件。删除分类后，这些文件将移入「未分类」，文件本身不会被删除。`
      : `确定删除分类「${cat.name}」？`;
    openModal({
      title: '删除分类',
      bodyHtml: `<p>${escapeHtml(msg)}</p>`,
      okText: '删除分类',
      onOk: async () => {
        const res = await api.deleteCategory(cat.id);
        if (!res.ok) { toast(res.message); return false; }
        if (state.currentCat === cat.id) state.currentCat = 'uncategorized';
        applyState(res.state);
      }
    });
  }

  async function handleUploadResult(res) {
    if (!res || res.canceled) return;
    if (!res.ok) return toast(res.message || '上传失败。');
    if (res.duplicates && res.duplicates.length) {
      await resolveDuplicates(res);
      return;
    }
    applyState(res.state);
    const failed = (res.results || []).filter((r) => !r.ok);
    const okCount = (res.results || []).filter((r) => r.ok).length;
    if (failed.length) {
      toast(`成功 ${okCount} 个，失败 ${failed.length} 个：${failed[0].message}`);
    } else if (okCount) {
      toast(`已上传 ${okCount} 个文件`);
    }
  }

  function resolveDuplicates(res) {
    return new Promise((resolve) => {
      const names = res.duplicates.map((d) => d.name).join('、');
      openModal({
        title: '同名文件已存在',
        bodyHtml: `<p>以下文件已存在：${escapeHtml(names)}</p><p>请选择保留两者，或取消本次这些文件的上传。已成功的其他文件会保留。</p>`,
        okText: '保留两者',
        onOk: async () => {
          const decisions = {};
          res.duplicates.forEach((d) => { decisions[d.path] = 'keep'; });
          const again = await api.uploadPaths(res.duplicates.map((d) => d.path), uploadCategoryId(), decisions);
          if (again.ok) applyState(again.state);
          const failed = (res.results || []).concat(again.results || []).filter((r) => !r.ok);
          if (failed.length) toast(failed[0].message);
          else toast('已保留同名文件');
          resolve();
        }
      });
      const originalCancel = $('modal-cancel').onclick;
      $('modal-cancel').onclick = async () => {
        $('modal').hidden = true;
        if (res.state) applyState(res.state);
        toast('已取消同名文件的本次上传');
        resolve();
        return originalCancel;
      };
    });
  }

  async function uploadPicked() {
    setBusy(true, '正在处理…');
    try {
      const res = await api.pickUpload(uploadCategoryId());
      await handleUploadResult(res);
    } finally {
      setBusy(false);
    }
  }

  async function uploadDropped(paths) {
    const inspect = await api.inspectPaths(paths);
    if (!inspect.ok) return toast(inspect.message);
    if ((inspect.items || []).some((i) => i.kind === 'directory')) {
      toast('首版不支持文件夹上传，请改为选择文件。');
    }
    const files = (inspect.items || []).filter((i) => i.kind === 'file').map((i) => i.path);
    if (!files.length) return;
    setBusy(true, '正在处理…');
    try {
      const res = await api.uploadPaths(files, uploadCategoryId(), {});
      await handleUploadResult(res);
    } finally {
      setBusy(false);
    }
  }

  async function downloadSelected(ids) {
    const useIds = ids && ids.length ? ids : selectedIds();
    if (!useIds.length) return toast('请先选择要下载的文件。');
    setBusy(true, '正在下载…');
    try {
      const res = await api.download(useIds);
      if (res.canceled) return;
      if (!res.ok) return toast(res.message);
      if (res.needDecision) {
        setBusy(false);
        await decideConflicts(res);
        return;
      }
      finishDownloadToast(res);
    } finally {
      setBusy(false);
    }
  }

  function decideConflicts(res) {
    return new Promise((resolve) => {
      const rows = res.conflicts.map((c) => `
        <div class="conflict-row">
          <span>${escapeHtml(c.name)}</span>
          <select data-id="${c.id}">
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
          resolve();
        }
      });
      $('modal-cancel').onclick = () => { $('modal').hidden = true; resolve(); };
    });
  }

  function finishDownloadToast(res) {
    if (!res || !res.ok) return toast((res && res.message) || '下载失败。');
    const okCount = (res.results || []).filter((r) => r.ok).length;
    const fail = (res.results || []).filter((r) => !r.ok && !r.skipped);
    if (fail.length) toast(`下载完成 ${okCount} 个，失败 ${fail.length} 个：${fail[0].message}`);
    else toast(`已下载 ${okCount} 个文件。下载结果不受云深密码保护，请自行保管。`);
    if (okCount) {
      openModal({
        title: '下载完成',
        bodyHtml: '<p>下载到本地的文件是普通明文，不再受云深密码保护，请自行保管。</p>',
        hideCancel: true,
        onOk: () => true
      });
    }
  }

  async function deleteSelected() {
    const files = selectedFiles();
    if (!files.length) return toast('请先选择要删除的文件。');
    const text = files.length === 1
      ? `确定删除文件「${files[0].name}」？删除后不能在云深内恢复。`
      : `确定删除选中的 ${files.length} 个文件？删除后不能在云深内恢复。`;
    openModal({
      title: '确认删除',
      bodyHtml: `<p>${escapeHtml(text)}</p>`,
      okText: '删除',
      onOk: async () => {
        const res = await api.remove(files.map((f) => f.id));
        if (!res.ok) { toast(res.message); return false; }
        state.selected.clear();
        applyState(res.state);
        if (state.searchActive) await runSearch($('search').value);
      }
    });
  }

  async function moveSelected() {
    const ids = selectedIds();
    if (!ids.length) return toast('请先选择要移动的文件。');
    const options = state.categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    openModal({
      title: '移动到分类',
      bodyHtml: `<select id="move-target">${options}</select>`,
      onOk: async () => {
        const res = await api.move(ids, $('move-target').value);
        if (!res.ok) { toast(res.message); return false; }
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
      renderSidebar();
      renderList();
      return;
    }
    const res = await api.search(q);
    if (!res.ok) return toast(res.message);
    state.searchActive = true;
    state.searchResults = res.files || [];
    state.selected.clear();
    renderSidebar();
    renderList();
  }

  function hidePreviewTools() {
    ['btn-zoom-in', 'btn-zoom-out', 'btn-prev-page', 'btn-next-page', 'page-label'].forEach((id) => {
      $(id).hidden = true;
    });
  }

  async function closePreview(notifyMain) {
    $('preview-pane').hidden = true;
    $('list-pane').hidden = false;
    $('preview-body').innerHTML = '';
    state.previewFile = null;
    state.pdfDoc = null;
    hidePreviewTools();
    if (notifyMain) await api.closePreview();
  }

  async function openPreview(file) {
    setBusy(true, '正在解密并打开预览…');
    try {
      const res = await api.preview(file.id);
      if (!res.ok) {
        openModal({
          title: '无法预览',
          bodyHtml: `<p>${escapeHtml(res.message || '无法预览该文件。')}</p><p>仍可尝试下载后用其他程序打开。</p>`,
          okText: '下载',
          onOk: async () => { await downloadSelected([file.id]); }
        });
        return;
      }
      const preview = res.preview;
      if (preview.kind === 'unsupported' || preview.kind === 'too-large') {
        openModal({
          title: preview.kind === 'too-large' ? '文件过大' : '暂不支持预览',
          bodyHtml: `<p>${escapeHtml(preview.message)}</p>`,
          okText: '下载',
          onOk: async () => { await downloadSelected([file.id]); }
        });
        return;
      }
      state.previewFile = file;
      $('list-pane').hidden = true;
      $('preview-pane').hidden = false;
      $('preview-title').textContent = file.name;
      hidePreviewTools();
      const body = $('preview-body');
      body.innerHTML = '';
      if (preview.kind === 'image') {
        $('btn-zoom-in').hidden = false;
        $('btn-zoom-out').hidden = false;
        state.zoom = 1;
        const img = document.createElement('img');
        img.src = `data:${preview.mime};base64,${preview.dataBase64}`;
        img.alt = file.name;
        img.id = 'preview-image';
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
      } else if (preview.kind === 'pdf') {
        await renderPdf(preview.dataBase64);
      }
    } finally {
      setBusy(false);
    }
  }

  async function renderPdf(dataBase64) {
    if (!window.pdfjsLib) {
      toast('PDF 预览组件未能加载。');
      return;
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = '../../node_modules/pdfjs-dist/build/pdf.worker.min.js';
    const raw = atob(dataBase64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
    state.pdfDoc = doc;
    state.pdfPage = 1;
    $('btn-prev-page').hidden = false;
    $('btn-next-page').hidden = false;
    $('page-label').hidden = false;
    await drawPdfPage();
  }

  async function drawPdfPage() {
    if (!state.pdfDoc) return;
    const page = await state.pdfDoc.getPage(state.pdfPage);
    const viewport = page.getViewport({ scale: 1.25 });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: ctx, viewport }).promise;
    const wrap = document.createElement('div');
    wrap.className = 'pdf-page';
    wrap.append(canvas);
    $('preview-body').innerHTML = '';
    $('preview-body').append(wrap);
    $('page-label').textContent = `${state.pdfPage} / ${state.pdfDoc.numPages}`;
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
    const limits = state.limits || { imageMb: 80, pdfMb: 40, textMb: 8, wordMb: 30 };
    openModal({
      title: '使用说明',
      bodyHtml: `
        <p>忘记密码无法找回。云深不保存密码，也不提供重置后查看旧文件的途径。</p>
        <p>下载到本地的文件是明文，不再受云深密码保护。</p>
        <p>搜索只匹配文件名和分类名，不搜索正文。</p>
        <p>预览上限：图片 ${limits.imageMb} MB，PDF ${limits.pdfMb} MB，文本 ${limits.textMb} MB，Word ${limits.wordMb} MB。超出后请下载打开。</p>
        <p>首版不支持文件夹上传，也没有回收站。</p>`,
      hideCancel: true,
      onOk: () => true
    });
  }

  function bind() {
    $('btn-setup').addEventListener('click', doSetup);
    $('btn-unlock').addEventListener('click', doUnlock);
    $('setup-confirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSetup(); });
    $('unlock-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doUnlock(); });
    $('btn-lock').addEventListener('click', doLock);
    $('btn-upload').addEventListener('click', uploadPicked);
    $('btn-empty-upload').addEventListener('click', uploadPicked);
    $('btn-download').addEventListener('click', () => downloadSelected());
    $('btn-preview-download').addEventListener('click', () => {
      if (state.previewFile) downloadSelected([state.previewFile.id]);
    });
    $('btn-delete').addEventListener('click', deleteSelected);
    $('btn-move').addEventListener('click', moveSelected);
    $('btn-new-cat').addEventListener('click', async () => {
      const name = await promptText('新建分类', '');
      if (name == null) return;
      const res = await api.createCategory(name);
      if (!res.ok) return toast(res.message);
      applyState(res.state);
    });
    $('nav-all').addEventListener('click', () => selectCategory('all'));
    $('nav-uncat').addEventListener('click', () => selectCategory('uncategorized'));
    $('btn-back').addEventListener('click', () => closePreview(true));
    $('btn-more').addEventListener('click', () => { $('more-menu').hidden = !$('more-menu').hidden; });
    $('btn-change-pw').addEventListener('click', () => { $('more-menu').hidden = true; changePassword(); });
    $('btn-help').addEventListener('click', () => { $('more-menu').hidden = true; showHelp(); });
    $('chk-autolock').addEventListener('change', async () => {
      const res = await api.setAutoLock($('chk-autolock').checked);
      if (res.ok) applyState(res.state);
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
      const files = currentFiles();
      if ($('chk-all').checked) files.forEach((f) => state.selected.add(f.id));
      else files.forEach((f) => state.selected.delete(f.id));
      renderList();
    });
    document.querySelectorAll('th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        else {
          state.sortKey = key;
          state.sortDir = key === 'addedAt' ? 'desc' : 'asc';
        }
        renderList();
      });
    });
    $('btn-zoom-in').addEventListener('click', () => {
      state.zoom = Math.min(4, state.zoom + 0.2);
      const img = $('preview-image');
      if (img) img.style.width = (state.zoom * 100) + '%';
    });
    $('btn-zoom-out').addEventListener('click', () => {
      state.zoom = Math.max(0.2, state.zoom - 0.2);
      const img = $('preview-image');
      if (img) img.style.width = (state.zoom * 100) + '%';
    });
    $('btn-prev-page').addEventListener('click', async () => {
      if (state.pdfPage > 1) { state.pdfPage -= 1; await drawPdfPage(); }
    });
    $('btn-next-page').addEventListener('click', async () => {
      if (state.pdfDoc && state.pdfPage < state.pdfDoc.numPages) {
        state.pdfPage += 1;
        await drawPdfPage();
      }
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
      const paths = Array.from(e.dataTransfer.files || []).map((f) => api.pathForFile(f)).filter(Boolean);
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
