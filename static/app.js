/**
 * SysML2Chatbot – app.js
 * All frontend logic: model library, upload, report rendering,
 * Mermaid diagram (ASIL colours + click-through + zoom/pan),
 * chat (SSE streaming, persistence), dark mode, search/filter,
 * export menu, version diff.
 */

/* ═══════════════════════════════════════════════════════════════
   STATE
═══════════════════════════════════════════════════════════════ */
const State = {
  models:        {},     // {id: {id,name,status,...}}
  currentId:     null,
  currentData:   null,
  chatHistory:   [],
  provider:      'openai',
  llmModel:      'gpt-4o',
  darkMode:      false,
  searchQ:       '',
  asilFilter:    '',
  chatOpen:      false,
  isSending:     false,
  diagramScale:  1,
  dragStart:     null,
  scrollStart:   null,
};

/* ═══════════════════════════════════════════════════════════════
   INIT
═══════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', async () => {
  // Splash screen – dismiss on click or after 2.5 s
  const splash = document.getElementById('splash-screen');
  if (splash) {
    const hideSplash = () => splash.classList.add('splash-hide');
    splash.addEventListener('click', hideSplash);
    setTimeout(hideSplash, 2500);
  }

  // Restore dark mode
  State.darkMode = localStorage.getItem('darkMode') === 'true';
  applyTheme();

  // Restore provider preference
  State.provider  = localStorage.getItem('provider')  || 'openai';
  State.llmModel  = localStorage.getItem('llmModel')  || 'gpt-4o';

  await refreshModelLibrary();
  await checkKeyStatus();
  initDiagramDrag();
  await fetchCsrfToken();

  // Welcome message in chat
  appendChatMsg('asst',
    '**Hello.** Upload a model using the left panel, then ask me anything about it.\n\n' +
    'Use **Settings** to configure your OpenAI or Anthropic API key (stored server-side only).');
  buildSuggestions([]);

  // Preload support for Playwright PDF
  if (window.__PRELOAD_MODEL_ID && window.__PRELOAD_MODEL_JSON) {
    const data = JSON.parse(window.__PRELOAD_MODEL_JSON);
    loadReportFromData(window.__PRELOAD_MODEL_ID, data);
  }
});

/* ═══════════════════════════════════════════════════════════════
   API HELPERS
═══════════════════════════════════════════════════════════════ */
let _csrfToken = '';
async function fetchCsrfToken() {
  try { const r = await fetch('/api/csrf-token'); _csrfToken = (await r.json()).token || ''; } catch(_) {}
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (_csrfToken && opts.method && opts.method !== 'GET') headers['X-CSRF-Token'] = _csrfToken;
  const r = await fetch(path, { ...opts, headers });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

/* ═══════════════════════════════════════════════════════════════
   MODEL LIBRARY
═══════════════════════════════════════════════════════════════ */
async function refreshModelLibrary() {
  try {
    const list = await api('/api/models');
    State.models = {};
    list.forEach(m => { State.models[m.id] = m; });
    renderLibrary();
    updateModelPicker();
  } catch (e) { console.error('refreshModelLibrary', e); }
}

function renderLibrary() {
  const el = document.getElementById('model-library');
  el.innerHTML = '';
  const models = Object.values(State.models);
  if (!models.length) {
    el.innerHTML = '<div class="empty-state" style="padding:10px 14px">No models yet</div>';
    return;
  }
  models.sort((a,b) => b.uploaded_at.localeCompare(a.uploaded_at)).forEach(m => {
    const item = document.createElement('div');
    item.className = 'lib-item' + (m.id === State.currentId ? ' active' : '');
    item.setAttribute('role', 'button');
    item.setAttribute('tabindex', '0');
    item.setAttribute('aria-label', `Select model ${m.name}`);
    item.onclick = () => loadModel(m.id);
    item.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') loadModel(m.id); };

    const statusCls = { ready:'status-ready', extracting:'status-extracting', error:'status-error' }[m.status] || 'status-ready';
    const statusTxt = { ready:'Ready', extracting:'Extracting', error:'Error' }[m.status] || m.status;
    const date = m.uploaded_at ? m.uploaded_at.slice(0,10) : '';

    item.innerHTML = `
      <div class="lib-item-info">
        <div class="lib-item-name" title="${esc(m.name)}">${esc(m.name)}</div>
        <div class="lib-item-meta">${esc(m.source || '')} · ${esc(date)}</div>
      </div>
      <span class="lib-item-status ${statusCls}">${statusTxt}</span>
      <button class="lib-item-del" onclick="deleteModel(event,'${m.id}')"
              aria-label="Delete ${esc(m.name)}">🗑</button>`;
    el.appendChild(item);
  });
}

function updateModelPicker() {
  const sel = document.getElementById('model-picker');
  sel.innerHTML = '<option value="">— select model —</option>';
  Object.values(State.models)
    .sort((a,b) => b.uploaded_at.localeCompare(a.uploaded_at))
    .forEach(m => {
      const opt = document.createElement('option');
      opt.value = m.id; opt.textContent = m.name;
      if (m.id === State.currentId) opt.selected = true;
      sel.appendChild(opt);
    });
}

function switchModel(id) {
  if (id) {
    loadModel(id);
  } else {
    // Deselect model – show upload zone
    State.currentId = null;
    State.currentData = null;
    document.getElementById('report').hidden = true;
    document.getElementById('upload-zone').hidden = false;
    document.getElementById('chat-panel').hidden = true;
    const compNav = document.getElementById('sidebar').querySelector('#comp-nav');
    if (compNav) compNav.parentElement.hidden = true;
    const reportNav = document.getElementById('sidebar').querySelector('#report-nav');
    if (reportNav) reportNav.hidden = true;
    document.getElementById('nav-title').hidden = true;
    document.getElementById('comp-nav-title').hidden = true;
  }
}

async function loadModel(id) {
  if (!id || State.models[id]?.status !== 'ready') return;
  showSkeleton();
  try {
    const data = await api(`/api/models/${id}`);
    loadReportFromData(id, data);
  } catch (e) { alert('Failed to load model: ' + e.message); hideSkeleton(); }
}

function loadReportFromData(id, data) {
  State.currentId   = id;
  State.currentData = data;
  State.chatHistory = loadChatHistory(id);

  hideSkeleton();

  // Restore chat
  document.getElementById('chat-messages').innerHTML = '';
  State.chatHistory.forEach(m => appendChatMsg(m.role, m.content, false));
  if (!State.chatHistory.length) {
    appendChatMsg('asst',
      `**${esc(data.model_name)}** loaded. Ask me anything about this model.`, false);
  }
  buildSuggestions(data);

  renderReport(data);
  renderLibrary();
  updateModelPicker();
  showReport();
}

function deleteModel(ev, id) {
  ev.stopPropagation();
  confirmDialog('Delete this model from the library? This cannot be undone.', async () => {
    try {
      await api(`/api/models/${id}`, { method: 'DELETE' });
      // Clean up persisted chat history
      try { localStorage.removeItem('chat_' + id); } catch(_) {}
      if (State.currentId === id) {
        State.currentId   = null;
        State.currentData = null;
        showUploadZone();
      }
      await refreshModelLibrary();
      toast('Model deleted.', 'success');
    } catch (e) { toast('Delete failed: ' + e.message, 'error'); }
  });
}

/* ═══════════════════════════════════════════════════════════════
   UPLOAD
═══════════════════════════════════════════════════════════════ */
function onDragOver(e) {
  e.preventDefault();
  document.getElementById('dropzone').classList.add('drag-over');
}
function onDragLeave(e) {
  document.getElementById('dropzone').classList.remove('drag-over');
}
function onDrop(e) {
  e.preventDefault();
  document.getElementById('dropzone').classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
}
function onFileSelected(e) {
  const file = e.target.files[0];
  if (file) handleFile(file);
  e.target.value = '';
}

function handleFile(file) {
  const MAX_MB = 500;
  if (file.size > MAX_MB * 1024 * 1024) {
    toast(`File is ${(file.size / 1024 / 1024).toFixed(0)} MB — maximum is ${MAX_MB} MB.`, 'error');
    return;
  }
  const name = file.name.toLowerCase();
  if (name.endsWith('.json'))                             uploadJson(file);
  else if (name.endsWith('.slx') || name.endsWith('.slxp')) uploadSlx(file);
  else toast('Unsupported file type. Use .slx, .slxp, or .json', 'error');
}

async function uploadJson(file) {
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await fetch('/api/upload/json', { method:'POST', body: fd });
    const j = await r.json();
    if (!r.ok) {
      const detail = j.details ? '\n' + j.details.join('\n') : '';
      alert(`Validation failed: ${j.error}${detail}`);
      return;
    }
    await refreshModelLibrary();
    loadModel(j.model_id);
  } catch (e) { toast('Upload failed: ' + e.message, 'error'); }
}

async function uploadSlx(file) {
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await fetch('/api/upload/slx', { method:'POST', body: fd });
    const j = await r.json();
    if (!r.ok) { alert(`Upload failed: ${j.error}`); return; }

    await refreshModelLibrary();
    showExtractionProgress(j.model_id, file.name, j.job_id);
  } catch (e) { toast('Upload failed: ' + e.message, 'error'); }
}

function showExtractionProgress(modelId, filename, jobId) {
  document.getElementById('ext-model-name').textContent = filename;
  document.getElementById('extraction-progress').hidden = false;
  setProgress(5, 'Uploading to server…');

  const es = new EventSource(`/api/jobs/${jobId}/progress`);
  es.onmessage = async (ev) => {
    const job = JSON.parse(ev.data);
    setProgress(job.progress || 0, job.message || '…');
    if (job.status === 'done') {
      es.close();
      document.getElementById('extraction-progress').hidden = true;
      await refreshModelLibrary();
      loadModel(job.model_id || modelId);
    } else if (job.status === 'error') {
      es.close();
      document.getElementById('extraction-progress').hidden = true;
      alert('Extraction failed:\n' + job.message);
      await refreshModelLibrary();
    }
  };
  es.onerror = () => {
    es.close();
    document.getElementById('extraction-progress').hidden = true;
    alert('Lost connection to server during extraction.');
  };
}

function setProgress(pct, msg) {
  const bar = document.getElementById('progress-bar');
  bar.style.width = pct + '%';
  bar.parentElement.setAttribute('aria-valuenow', pct);
  document.getElementById('ext-status-msg').textContent = msg;
}

/* ═══════════════════════════════════════════════════════════════
   REPORT RENDERING
═══════════════════════════════════════════════════════════════ */
function renderReport(data) {
  const arch = data.architecture || {};
  const comps = arch.components || [];
  const conns = arch.connections || [];

  // Summary
  document.getElementById('summary-heading').textContent = data.model_name || 'Model';
  document.getElementById('summary-desc').textContent =
    data.description || 'System Composer architecture model.';
  const totalC = countAll(arch, 'components');
  const totalN = countAll(arch, 'connections');
  document.getElementById('summary-stats').innerHTML =
    pill(totalC + ' Components') +
    pill(totalN + ' Connections') +
    pill(comps.length + ' Top-level') +
    (data.profiles?.length ? pill('Profiles: ' + data.profiles.join(', ')) : '');
  document.getElementById('footer-date').textContent = data.generated_at || '';

  // Component count label
  document.getElementById('comp-count-label').textContent =
    `${comps.length} top-level component${comps.length !== 1 ? 's' : ''}`;

  // Component cards
  const list = document.getElementById('components-list');
  list.innerHTML = '';
  comps.forEach(c => list.appendChild(buildCompCard(c, conns)));

  // Sidebar component nav
  const compNav  = document.getElementById('comp-nav');
  const navTitle = document.getElementById('comp-nav-title');
  compNav.innerHTML = ''; navTitle.hidden = false; compNav.hidden = false;
  document.getElementById('nav-title').hidden  = false;
  document.getElementById('report-nav').hidden = false;
  comps.forEach(c => {
    const a = document.createElement('a');
    a.className = 'nav-item' + (c.is_composite ? '' : ' sub-item');
    a.textContent = c.name;
    a.setAttribute('role', 'link'); a.tabIndex = 0;
    a.onclick = () => scrollToComp(c.name);
    a.onkeydown = e => { if (e.key === 'Enter') scrollToComp(c.name); };
    compNav.appendChild(a);
  });

  // Connection table
  buildConnectionsTable(conns);

  // Diagram
  renderDiagram(arch);
}

function pill(t) { return `<span class="stat-pill">${esc(t)}</span>`; }

function countAll(arch, key, depth = 0) {
  if (!arch || depth > 8) return 0;
  let n = (arch[key] || []).length;
  (arch.components || []).forEach(c => { n += countAll(c.sub_architecture, key, depth+1); });
  return n;
}

function buildCompCard(comp, connections) {
  const allConns = connections || State.currentData?.architecture?.connections || [];
  const div = document.createElement('div');
  div.className = 'comp-card';
  div.id = compId(comp.name);

  const asil    = getAsil(comp);
  const stereos = (comp.stereotypes || []).map(s =>
    `<span class="badge badge-stereotype">${esc(s)}</span>`).join('');
  const asilBadge = asil
    ? `<span class="badge badge-asil-${asil}" aria-label="ASIL-${asil}">ASIL-${asil}</span>` : '';

  const headerBtn = document.createElement('div');
  headerBtn.className = 'comp-card-header';
  headerBtn.setAttribute('role', 'button');
  headerBtn.setAttribute('tabindex', '0');
  headerBtn.setAttribute('aria-expanded', 'true');
  headerBtn.setAttribute('aria-controls', `body-${compId(comp.name)}`);
  headerBtn.onclick = toggleCard;
  headerBtn.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCard.call(headerBtn); } };

  headerBtn.innerHTML = `
    <span class="comp-icon" aria-hidden="true">${comp.is_composite ? '📦' : '🔲'}</span>
    <span class="comp-name">${esc(comp.name)}</span>
    <span class="badge ${comp.is_composite ? 'badge-composite' : 'badge-leaf'}">
      ${comp.is_composite ? 'Composite' : 'Leaf'}
    </span>
    ${asilBadge}${stereos}
    <span class="caret" aria-hidden="true">▼</span>`;

  const body = document.createElement('div');
  body.className = 'comp-card-body';
  body.id = `body-${compId(comp.name)}`;

  const desc = comp.description?.trim();
  // Build all HTML content before assignment to minimize DOM updates
  let bodyHTML = desc
    ? `<p class="comp-desc">${esc(desc)}</p>`
    : `<p class="no-desc">No description provided.</p>`;

  bodyHTML += buildPortsHTML(comp.ports || []);
  bodyHTML += buildPropsHTML(comp.properties || {});
  bodyHTML += buildImpactHTML(comp.name, allConns);
  if (comp.is_composite && comp.sub_architecture) {
    bodyHTML += buildSubArchHTML(comp.sub_architecture);
    bodyHTML += buildSubArchDiagramSection(comp.name, comp.sub_architecture);
  }
  body.innerHTML = bodyHTML;

  div.appendChild(headerBtn);
  div.appendChild(body);
  return div;
}

function toggleCard() {
  const header = this instanceof HTMLElement ? this : this.currentTarget;
  const body   = header.nextElementSibling;
  const expanded = header.getAttribute('aria-expanded') === 'true';
  header.setAttribute('aria-expanded', String(!expanded));
  body.hidden = expanded;
  header.querySelector('.caret').textContent = expanded ? '▶' : '▼';
}

function buildPortsHTML(ports) {
  if (!ports.length) return '<p class="empty-state">No ports defined.</p>';
  const rows = ports.map(p => {
    const dc = { in:'dir-in', out:'dir-out', inout:'dir-inout' }[p.direction] || '';
    return `<tr>
      <td><strong>${esc(p.name)}</strong></td>
      <td class="${dc}" aria-label="${esc(p.direction)} port">${esc(p.direction || '—')}</td>
      <td style="color:var(--text-muted)">${esc(p.type || '—')}</td>
    </tr>`;
  }).join('');
  return `<div class="sub-section">
    <div class="sub-title">Ports</div>
    <table class="data-table" aria-label="Port list">
      <thead><tr><th>Name</th><th>Direction</th><th>Type</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

function buildPropsHTML(props) {
  const keys = Object.keys(props);
  if (!keys.length) return '';
  const rows = keys.map(k =>
    `<tr><td><strong>${esc(k)}</strong></td><td>${esc(String(props[k]))}</td></tr>`).join('');
  return `<div class="sub-section">
    <div class="sub-title">Properties</div>
    <table class="data-table" aria-label="Property list">
      <thead><tr><th>Property</th><th>Value</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

/* Collect ALL connections across the full nested architecture */
function collectAllConnections(arch, result, depth = 0) {
  if (!arch || depth > 8) return;
  (arch.connections || []).forEach(c => result.push(c));
  (arch.components || []).forEach(c => {
    if (c.sub_architecture) collectAllConnections(c.sub_architecture, result, depth + 1);
  });
}

function buildImpactHTML(compName, connections) {
  // Use ALL connections across the full hierarchy, not just top-level
  const allConns = [];
  if (State.currentData) collectAllConnections(State.currentData.architecture, allConns);
  // Deduplicate by reference
  connections.forEach(c => { if (!allConns.includes(c)) allConns.push(c); });

  const upstream   = [...new Set(allConns
    .filter(c => c.destination_component === compName && c.source_component !== '[Boundary]')
    .map(c => c.source_component))];
  const downstream = [...new Set(allConns
    .filter(c => c.source_component === compName && c.destination_component !== '[Boundary]')
    .map(c => c.destination_component))];

  if (!upstream.length && !downstream.length) return '';

  const makeTag = name =>
    `<button class="impact-tag" onclick="scrollToComp('${esc(name)}')" aria-label="Jump to ${esc(name)}">${esc(name)}</button>`;

  const upHtml   = upstream.length   ? upstream.map(makeTag).join('')   : '<span class="empty-state">None</span>';
  const downHtml = downstream.length ? downstream.map(makeTag).join('') : '<span class="empty-state">None</span>';

  return `<div class="sub-section">
    <div class="sub-title">Dependency / Impact</div>
    <div class="impact-grid">
      <div class="impact-col">
        <div class="impact-label">Receives from</div>
        <div class="impact-tags">${upHtml}</div>
      </div>
      <div class="impact-col">
        <div class="impact-label">Feeds into</div>
        <div class="impact-tags">${downHtml}</div>
      </div>
    </div>
  </div>`;
}

function buildSubArchDiagramSection(compName, subArch) {
  if (!subArch?.components?.length) return '';
  const diagId = `subdiag-${compId(compName)}`;
  return `<div class="sub-section">
    <div class="sub-title">Sub-Architecture Diagram</div>
    <button class="btn-secondary btn-sm" id="btn-${diagId}"
            onclick="toggleSubDiagram('${diagId}','${esc(compName)}')"
            aria-expanded="false" aria-controls="${diagId}">
      Show diagram
    </button>
    <div id="${diagId}" class="sub-diagram-wrap" hidden></div>
  </div>`;
}

function toggleSubDiagram(diagId, compName) {
  const el  = document.getElementById(diagId);
  const btn = document.getElementById('btn-' + diagId);
  if (!el) return;

  const expanded = btn.getAttribute('aria-expanded') === 'true';
  btn.setAttribute('aria-expanded', String(!expanded));
  el.hidden = expanded;
  btn.textContent = expanded ? 'Show diagram' : 'Hide diagram';
  if (expanded) return;

  // Lazy-render only once
  if (el.querySelector('.mermaid')) return;

  const comp = State.currentData?.architecture?.components?.find(c => c.name === compName);
  const sub  = comp?.sub_architecture;
  if (!sub) return;

  const subComps = sub.components || [];
  const subConns = sub.connections || [];
  const ids = {};
  subComps.forEach((c, i) => { ids[c.name] = 'SS' + i; });

  const ASIL_CLS = {D:'asilD', C:'asilC', B:'asilB', A:'asilA'};
  let def = 'graph LR\n';
  def += '  classDef asilD fill:#dc2626,color:#fff,stroke:#991b1b\n';
  def += '  classDef asilC fill:#ea580c,color:#fff,stroke:#c2410c\n';
  def += '  classDef asilB fill:#d97706,color:#fff,stroke:#b45309\n';
  def += '  classDef asilA fill:#16a34a,color:#fff,stroke:#15803d\n';
  def += '  classDef noAsil fill:#2563eb,color:#fff,stroke:#1d4ed8\n';

  subComps.forEach(c => {
    def += `  ${ids[c.name]}["${c.name.replace(/"/g,"'")}"]
`;
  });
  subConns.forEach(cn => {
    const s = ids[cn.source_component], d = ids[cn.destination_component];
    if (s && d) def += `  ${s} --> ${d}
`;
  });
  subComps.forEach(c => {
    const asil = getAsil(c);
    def += `  class ${ids[c.name]} ${asil ? (ASIL_CLS[asil]||'noAsil') : 'noAsil'}
`;
  });

  const mEl = document.createElement('div');
  mEl.className = 'mermaid';
  mEl.textContent = def;
  el.appendChild(mEl);

  const tryRender = () => {
    if (!window.__mermaidReady) { setTimeout(tryRender, 200); return; }
    window.__mermaid.run({ nodes: [mEl] })
      .then(() => {
        mEl.querySelectorAll('.node').forEach(node => {
          const rawLabel = (node.querySelector('.nodeLabel, text')?.textContent || '').trim();
          const matched  = subComps.find(c => rawLabel === c.name);
          if (!matched) return;
          // Wire click to highlight the sub-component's row in the table above
          node.style.cursor = 'pointer';
          node.setAttribute('role', 'button');
          node.setAttribute('aria-label', `Highlight ${matched.name} in table`);
          node.onclick = () => {
            const cardBody = el.closest('.comp-card-body');
            if (!cardBody) return;
            cardBody.querySelectorAll('table tbody tr').forEach(row => {
              if (row.querySelector('td strong')?.textContent?.trim() === matched.name) {
                row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                row.classList.add('highlight-row');
                setTimeout(() => row.classList.remove('highlight-row'), 2000);
              }
            });
          };
        });
      })
      .catch(() => {
        el.innerHTML = `<pre class="sub-diag-raw">${esc(def)}</pre>`;
      });
  };
  tryRender();
}

function buildSubArchHTML(sub) {
  if (!sub?.components?.length) return '';
  const compRows = sub.components.map(sc => {
    const ins  = (sc.ports||[]).filter(p=>p.direction==='in').map(p=>esc(p.name)).join(', ');
    const outs = (sc.ports||[]).filter(p=>p.direction==='out').map(p=>esc(p.name)).join(', ');
    return `<tr>
      <td><strong>${esc(sc.name)}</strong></td>
      <td class="comp-desc">${esc(sc.description||'—')}</td>
      <td class="dir-in">${ins||'—'}</td>
      <td class="dir-out">${outs||'—'}</td>
    </tr>`;
  }).join('');

  let connHtml = '';
  if (sub.connections?.length) {
    const rows = sub.connections.map(c =>
      `<tr>
        <td>${esc(c.source_component)}</td>
        <td class="dir-out">${esc(c.source_port)}</td>
        <td class="conn-arrow">→</td>
        <td class="dir-in">${esc(c.destination_port)}</td>
        <td>${esc(c.destination_component)}</td>
      </tr>`).join('');
    connHtml = `<div class="sub-section">
      <div class="sub-title">Internal connections</div>
      <table class="data-table" aria-label="Internal connections">
        <thead><tr><th>From</th><th>Port</th><th></th><th>Port</th><th>To</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`;
  }

  return `<div class="sub-section">
    <div class="sub-title">Sub-components (${sub.components.length})</div>
    <table class="data-table" aria-label="Sub-component list">
      <thead><tr><th>Name</th><th>Description</th><th>Inputs</th><th>Outputs</th></tr></thead>
      <tbody>${compRows}</tbody>
    </table></div>${connHtml}`;
}

function buildConnectionsTable(conns) {
  const wrap = document.getElementById('connections-table');
  if (!conns.length) {
    wrap.innerHTML = '<p class="empty-state">No top-level connections found.</p>';
    return;
  }
  const rows = conns.map(c => `
    <tr>
      <td><strong>${esc(c.source_component)}</strong></td>
      <td class="dir-out">${esc(c.source_port)}</td>
      <td class="conn-arrow">→</td>
      <td class="dir-in">${esc(c.destination_port)}</td>
      <td><strong>${esc(c.destination_component)}</strong></td>
    </tr>`).join('');
  wrap.innerHTML = `<table class="data-table" aria-label="Connection matrix">
    <thead><tr><th>From</th><th>Port</th><th></th><th>Port</th><th>To</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/* ─────────── search/filter ─────────────────────────────────── */
function handleSearch(q) {
  State.searchQ = q.toLowerCase();
  _debounced_applyFilter();
}
const _debounced_applyFilter = debounce(applyFilter, 150);

function debounce(fn, delay) {
  let timer;
  return function(...args) { clearTimeout(timer); timer = setTimeout(() => fn.apply(this, args), delay); };
}
function handleAsilFilter(v) {
  State.asilFilter = v;
  applyFilter();
}
function applyFilter() {
  document.querySelectorAll('.comp-card').forEach(card => {
    const name = card.querySelector('.comp-name')?.textContent.toLowerCase() || '';
    const desc = card.querySelector('.comp-desc,.no-desc')?.textContent.toLowerCase() || '';
    const asil = card.querySelector('[class*="badge-asil-"]')?.textContent.trim().replace('ASIL-','') || '';
    const matchQ    = !State.searchQ || name.includes(State.searchQ) || desc.includes(State.searchQ);
    const matchAsil = !State.asilFilter || asil === State.asilFilter;
    card.hidden = !(matchQ && matchAsil);
  });
  const visible = document.querySelectorAll('.comp-card:not([hidden])').length;
  document.getElementById('comp-count-label').textContent =
    visible + ' component' + (visible !== 1 ? 's' : '') +
    (State.searchQ || State.asilFilter ? ' (filtered)' : '');
}

/* ─────────── jumps ─────────────────────────────────────────── */
function jumpTo(id) {
  document.getElementById(id)?.scrollIntoView({ behavior:'smooth', block:'start' });
}
function scrollToComp(name) {
  const el = document.getElementById(compId(name));
  if (el) { el.scrollIntoView({ behavior:'smooth', block:'start' }); flashCard(el); }
}
function flashCard(el) {
  el.classList.add('highlighted');
  setTimeout(() => el.classList.remove('highlighted'), 2500);
}

/* ═══════════════════════════════════════════════════════════════
   MERMAID DIAGRAM  (ASIL colours + click-through + zoom/pan)
═══════════════════════════════════════════════════════════════ */
function renderDiagram(arch) {
  const comps = arch.components || [];
  const conns = arch.connections || [];

  const ASIL_CLASS = {D:'asilD', C:'asilC', B:'asilB', A:'asilA'};
  const ids = {};
  comps.forEach((c, i) => { ids[c.name] = 'N' + i; });

  let def = 'graph LR\n';
  def += '  classDef asilD fill:#dc2626,color:#fff,stroke:#991b1b\n';
  def += '  classDef asilC fill:#ea580c,color:#fff,stroke:#c2410c\n';
  def += '  classDef asilB fill:#d97706,color:#fff,stroke:#b45309\n';
  def += '  classDef asilA fill:#16a34a,color:#fff,stroke:#15803d\n';
  def += '  classDef noAsil fill:#2563eb,color:#fff,stroke:#1d4ed8\n';

  comps.forEach(c => {
    const id    = ids[c.name];
    const label = c.name.replace(/"/g, "'");
    const icon  = c.is_composite ? '📦 ' : '';
    def += `  ${id}["${icon}${label}"]\n`;
  });

  conns.forEach(cn => {
    const s = ids[cn.source_component];
    const d = ids[cn.destination_component];
    if (s && d) {
      const lbl = (cn.label || '').replace(/"/g,"'").slice(0,35);
      def += lbl ? `  ${s} -->|"${lbl}"| ${d}\n` : `  ${s} --> ${d}\n`;
    }
  });

  // Class assignments
  comps.forEach(c => {
    const asil = getAsil(c);
    const cls  = asil ? (ASIL_CLASS[asil] || 'noAsil') : 'noAsil';
    def += `  class ${ids[c.name]} ${cls}\n`;
  });

  const el = document.getElementById('arch-diagram');

  const tryRender = () => {
    if (!window.__mermaidReady || !window.__mermaid) { setTimeout(tryRender, 200); return; }
    window.__mermaid.render('arch-diagram-svg', def)
      .then(({ svg }) => {
        el.innerHTML = svg;
        attachDiagramClicks(comps);
      })
      .catch(err => {
        el.innerHTML = '<pre style="font-size:.72rem;color:var(--text-muted);padding:12px">' +
          esc(def) + '</pre>';
      });
  };
  tryRender();
}

function attachDiagramClicks(comps) {
  const svg = document.querySelector('#arch-diagram svg');
  if (!svg) return;
  svg.style.cursor = 'default';
  svg.querySelectorAll('.node').forEach(node => {
    // Use the full text content stripped of leading/trailing whitespace
    const rawLabel = (node.querySelector('.nodeLabel, text')?.textContent || '').trim();
    // Exact match against component names
    const matched = comps.find(c => rawLabel === c.name);
    if (!matched) return;
    node.style.cursor = 'pointer';
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', `Jump to ${matched.name}`);
    node.onclick = () => scrollToComp(matched.name);
    node.onkeydown = e => { if (e.key === 'Enter') scrollToComp(matched.name); };
  });
}

/* Highlight a node in the diagram from chat */
function highlightDiagramNode(name) {
  document.querySelectorAll('#arch-diagram .highlighted-node').forEach(n =>
    n.classList.remove('highlighted-node'));
  const svg = document.querySelector('#arch-diagram svg');
  if (!svg) return;
  svg.querySelectorAll('.node').forEach(node => {
    const label = node.querySelector('.nodeLabel, text')?.textContent?.trim() || '';
    if (label.includes(name)) node.classList.add('highlighted-node');
  });
}

/* ─────────── Zoom / pan ─────────────────────────────────────── */
function diagramZoom(delta) {
  State.diagramScale = Math.max(0.25, Math.min(4, State.diagramScale + delta));
  document.getElementById('diagram-content').style.transform =
    `scale(${State.diagramScale})`;
}
function diagramReset() {
  State.diagramScale = 1;
  document.getElementById('diagram-content').style.transform = '';
  document.getElementById('diagram-viewport').scrollTo(0,0);
}
function initDiagramDrag() {
  const vp = document.getElementById('diagram-viewport');
  if (!vp) return;
  vp.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    State.dragStart  = { x: e.clientX, y: e.clientY };
    State.scrollStart = { left: vp.scrollLeft, top: vp.scrollTop };
    vp.style.cursor = 'grabbing';
  });
  window.addEventListener('mousemove', e => {
    if (!State.dragStart) return;
    const dx = e.clientX - State.dragStart.x;
    const dy = e.clientY - State.dragStart.y;
    vp.scrollLeft = State.scrollStart.left - dx;
    vp.scrollTop  = State.scrollStart.top  - dy;
  });
  window.addEventListener('mouseup', () => {
    State.dragStart = null;
    if (vp) vp.style.cursor = 'grab';
  });
  vp.addEventListener('wheel', e => {
    e.preventDefault();
    diagramZoom(e.deltaY < 0 ? 0.1 : -0.1);
  }, { passive: false });
}

/* ═══════════════════════════════════════════════════════════════
   CHAT
═══════════════════════════════════════════════════════════════ */
function toggleChat() {
  State.chatOpen = !State.chatOpen;
  const panel = document.getElementById('chat-panel');
  const btn   = document.getElementById('chat-toggle');
  panel.classList.toggle('open', State.chatOpen);
  panel.setAttribute('aria-hidden', String(!State.chatOpen));
  btn.classList.toggle('active', State.chatOpen);
  btn.setAttribute('aria-pressed', String(State.chatOpen));
  document.getElementById('main').classList.toggle('chat-open', State.chatOpen);
}

function buildSuggestions(data) {
  const chips = document.getElementById('chat-suggestions');
  chips.innerHTML = '';
  const name = data?.model_name || 'this model';
  const suggestions = data?.architecture?.components?.length
    ? [
        `Summarise ${name}`,
        'Trace the main data flow',
        'List all ASIL-D components',
        'What are the key interfaces?',
        `What does ${data.architecture.components[0]?.name} do?`,
      ]
    : ['Tell me about System Composer', 'How do I use this tool?'];

  suggestions.forEach(s => {
    const c = document.createElement('span');
    c.className = 'suggestion-chip';
    c.textContent = s;
    c.setAttribute('role', 'button'); c.tabIndex = 0;
    c.onclick = () => { document.getElementById('chat-input').value = s; sendChat(); };
    c.onkeydown = e => { if (e.key === 'Enter') { document.getElementById('chat-input').value = s; sendChat(); } };
    chips.appendChild(c);
  });
}

function onChatKey(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
}

async function sendChat(retryCount = 0) {
  if (State.isSending) return;
  const inp  = document.getElementById('chat-input');
  const text = inp.value.trim();
  if (!text) return;

  setChatError('');
  inp.value = '';
  autoResize(inp);

  appendChatMsg('user', text);
  State.chatHistory.push({ role: 'user', content: text });

  const thinkId = appendTypingDots();
  State.isSending = true;
  document.getElementById('send-btn').disabled = true;

  try {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id:  State.currentId,
        messages:  State.chatHistory.slice(-20),
        provider:  State.provider,
        model:     State.llmModel,
      }),
    });

    // Handle non-streaming error (e.g., 401)
    if (!resp.ok) {
      const j = await resp.json().catch(() => ({}));
      throw new Error(j.error || `HTTP ${resp.status}`);
    }

    removeTypingDots(thinkId);
    const msgEl  = appendChatMsg('asst', '', true);
    const bubble = msgEl.querySelector('.msg-bubble');
    let raw = '';

    const reader  = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]') break;
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) throw new Error(parsed.error);
          const delta = parsed.choices?.[0]?.delta?.content || '';
          raw += delta;
          bubble.innerHTML = renderChatMarkdown(raw);
          scrollChatBottom();
        } catch (pe) {
          if (pe.message) throw pe;
        }
      }
    }

    // Post-process: find [HIGHLIGHT:X] commands
    raw.match(/\[HIGHLIGHT:([^\]]+)\]/g)?.forEach(m => {
      const name = m.replace(/\[HIGHLIGHT:|]/g,'').trim();
      highlightDiagramNode(name);
      scrollToComp(name);
    });

    State.chatHistory.push({ role: 'assistant', content: raw });
    saveChatHistory(State.currentId, State.chatHistory);

  } catch (err) {
    removeTypingDots(thinkId);
    State.chatHistory.pop();

    // Retry on rate limit / timeout
    if (retryCount < 2 && (err.message.includes('429') || err.message.includes('timeout') || err.message.includes('network'))) {
      setChatError(`⚠ ${err.message} — retrying in 5s…`);
      setTimeout(() => {
        setChatError('');
        document.getElementById('chat-input').value = text;
        sendChat(retryCount + 1);
      }, 5000);
    } else {
      setChatError('⚠ ' + err.message);
    }
  } finally {
    State.isSending = false;
    document.getElementById('send-btn').disabled = false;
    inp.focus();
  }
}

function renderChatMarkdown(text) {
  if (typeof marked === 'undefined') return esc(text).replace(/\n/g,'<br>');
  // Replace [LINK:Name] with clickable anchors
  const processed = text
    .replace(/\[LINK:([^\]]+)\]/g, (_, name) =>
      `<a href="#" class="comp-link" onclick="scrollToComp('${esc(name)}');return false;" ` +
      `aria-label="Jump to component ${esc(name)}">${esc(name)}</a>`
    )
    .replace(/\[HIGHLIGHT:[^\]]+\]/g, '');
  const html = marked.parse(processed);
  // Sanitize with DOMPurify if available (prevents XSS from prompt-injected HTML)
  return typeof DOMPurify !== 'undefined'
    ? DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })
    : html;
}

function appendChatMsg(role, text, streaming = false) {
  const msgs = document.getElementById('chat-messages');
  const div  = document.createElement('div');
  div.className = 'msg ' + role;
  const avText = role === 'user' ? 'You' : 'AI';
  const avClass = role === 'user' ? 'avatar avatar-user' : 'avatar avatar-ai';
  div.innerHTML = `
    <div class="${avClass}" aria-hidden="true">${avText}</div>
    <div class="msg-bubble">
      ${streaming ? '' : (role === 'user' ? esc(text) : renderChatMarkdown(text))}
    </div>`;
  msgs.appendChild(div);
  scrollChatBottom();
  return div;
}

function appendTypingDots() {
  const id  = 'typing-' + Date.now();
  const msgs = document.getElementById('chat-messages');
  const div  = document.createElement('div');
  div.className = 'msg asst'; div.id = id;
  div.setAttribute('aria-label', 'Assistant is typing');
  div.innerHTML = `<div class="avatar avatar-ai" aria-hidden="true">AI</div>
    <div class="msg-bubble"><div class="typing-dots">
      <span></span><span></span><span></span>
    </div></div>`;
  msgs.appendChild(div);
  scrollChatBottom();
  return id;
}
function removeTypingDots(id) { document.getElementById(id)?.remove(); }
function scrollChatBottom()   {
  const m = document.getElementById('chat-messages');
  m.scrollTop = m.scrollHeight;
}
function setChatError(msg) { document.getElementById('chat-error').textContent = msg; }

/* Chat persistence */
function saveChatHistory(id, history) {
  if (!id) return;
  try { localStorage.setItem(`chat_${id}`, JSON.stringify(history.slice(-60))); } catch (_) {}
}
function loadChatHistory(id) {
  if (!id) return [];
  try { return JSON.parse(localStorage.getItem(`chat_${id}`) || '[]'); } catch (_) { return []; }
}

/* ═══════════════════════════════════════════════════════════════
   SETTINGS
═══════════════════════════════════════════════════════════════ */
async function checkKeyStatus() {
  try {
    const s = await api('/api/config/keys/status');
    document.getElementById('openai-status').textContent =
      s.openai ? '✓ Key configured' : '— not set';
    document.getElementById('openai-status').className =
      'key-status ' + (s.openai ? 'ok' : '');
    document.getElementById('anthropic-status').textContent =
      s.anthropic ? '✓ Key configured' : '— not set';
    document.getElementById('anthropic-status').className =
      'key-status ' + (s.anthropic ? 'ok' : '');
  } catch (_) {}
}

function selectProvider(btn) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('panel-openai').hidden    = btn.dataset.provider !== 'openai';
  document.getElementById('panel-anthropic').hidden = btn.dataset.provider !== 'anthropic';
}

async function saveSettings() {
  const oKey = document.getElementById('inp-openai-key').value.trim();
  const aKey = document.getElementById('inp-anthropic-key').value.trim();
  const body = {};
  if (oKey) body.openai    = oKey;
  if (aKey) body.anthropic = aKey;
  if (!Object.keys(body).length) { toast('Enter at least one API key.', 'warning'); return; }

  try {
    await api('/api/config/keys', { method:'POST', body: JSON.stringify(body) });
    await checkKeyStatus();
    const activeTab = document.querySelector('.tab-btn.active');
    if (activeTab) {
      State.provider = activeTab.dataset.provider;
      State.llmModel = State.provider === 'openai'
        ? document.getElementById('sel-openai-model').value
        : document.getElementById('sel-anthropic-model').value;
      localStorage.setItem('provider', State.provider);
      localStorage.setItem('llmModel', State.llmModel);
      document.getElementById('chat-provider-label').textContent = State.llmModel;
    }
    closeModal('modal-settings');
    toast('API keys saved.', 'success');
  } catch (e) { toast('Failed to save keys: ' + e.message, 'error'); }
}

/* ═══════════════════════════════════════════════════════════════
   EXPORT
═══════════════════════════════════════════════════════════════ */
function toggleExportMenu() {
  const menu = document.getElementById('export-menu');
  const btn  = document.getElementById('export-menu-btn');
  menu.hidden = !menu.hidden;
  btn.setAttribute('aria-expanded', String(!menu.hidden));
  if (!menu.hidden) {
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded','false'); document.removeEventListener('click', close); };
    setTimeout(() => document.addEventListener('click', close), 10);
  }
}

function exportAction(type) {
  if (!State.currentId) { toast('No model selected.', 'warning'); return; }
  document.getElementById('export-menu').hidden = true;
  document.getElementById('export-menu-btn').setAttribute('aria-expanded', 'false');

  if (type === 'json')     { window.location.href = `/api/export/${State.currentId}/json`; return; }
  if (type === 'csv')      { window.location.href = `/api/export/${State.currentId}/csv`; return; }
  if (type === 'markdown') { window.location.href = `/api/export/${State.currentId}/markdown`; return; }

  if (type === 'pdf-server') {
    // Collect excluded sections from the print scope checkboxes
    const scopeMap = [
      { cbId: 'scope-summary',     secId: 'sec-summary' },
      { cbId: 'scope-diagram',     secId: 'sec-diagram' },
      { cbId: 'scope-components',  secId: 'sec-components' },
      { cbId: 'scope-connections', secId: 'sec-connections' },
    ];
    const excluded = scopeMap
      .filter(m => !document.getElementById(m.cbId)?.checked)
      .map(m => m.secId);
    const qs = excluded.length ? '?exclude=' + excluded.join(',') : '';
    window.location.href = `/api/export/${State.currentId}/pdf${qs}`;
  }
}

/* ═══════════════════════════════════════════════════════════════
   DIFF FEATURE REMOVED
═══════════════════════════════════════════════════════════════ */
// Diff functionality has been removed from this version

function toggleMobileSidebar() {
  const sidebar  = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const btn      = document.getElementById('hamburger-btn');
  const isOpen   = sidebar.classList.contains('mobile-open');
  sidebar.classList.toggle('mobile-open', !isOpen);
  backdrop.classList.toggle('show', !isOpen);
  btn?.setAttribute('aria-expanded', String(!isOpen));
}

/* ═══════════════════════════════════════════════════════════════
   TOAST & CONFIRM SYSTEM
═══════════════════════════════════════════════════════════════ */
function toast(msg, type = 'info', duration = 4500) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.setAttribute('role', type === 'error' ? 'alert' : 'status');
  t.textContent = msg;
  container.appendChild(t);
  requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('show')));
  const dismiss = () => { t.classList.remove('show'); t.addEventListener('transitionend', () => t.remove(), { once: true }); };
  const timer = setTimeout(dismiss, duration);
  t.onclick = () => { clearTimeout(timer); dismiss(); };
}

function confirmDialog(msg, onConfirm) {
  document.getElementById('confirm-msg').textContent = msg;
  const okBtn = document.getElementById('confirm-ok-btn');
  const newBtn = okBtn.cloneNode(true);   // remove any previous listener
  okBtn.parentNode.replaceChild(newBtn, okBtn);
  newBtn.onclick = () => { closeModal('modal-confirm'); onConfirm(); };
  openModal('modal-confirm');
}
function toggleTheme() {
  State.darkMode = !State.darkMode;
  applyTheme();
  localStorage.setItem('darkMode', State.darkMode);
}
function applyTheme() {
  document.documentElement.setAttribute('data-theme', State.darkMode ? 'dark' : 'light');
  const btn = document.getElementById('theme-btn');
  if (btn) {
    btn.textContent = State.darkMode ? 'Light' : 'Dark';
    btn.setAttribute('title', State.darkMode ? 'Switch to light mode' : 'Switch to dark mode');
  }
}

function togglePrintScope(sectionId, include) {
  const el = document.getElementById(sectionId);
  if (el) el.classList.toggle('print-excluded', !include);
}

/* ═══════════════════════════════════════════════════════════════
   MODAL
═══════════════════════════════════════════════════════════════ */
function openModal(id) {
  const m = document.getElementById(id);
  m.hidden = false;
  m.addEventListener('click', e => { if (e.target === m) closeModal(id); }, { once: true });
  m.querySelector('button,input,[tabindex]')?.focus();
}
function closeModal(id) { document.getElementById(id).hidden = true; }
// Close on Escape
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay:not([hidden])').forEach(m => closeModal(m.id));
  }
});

/* ═══════════════════════════════════════════════════════════════
   UI HELPERS
═══════════════════════════════════════════════════════════════ */
function showUploadZone() {
  document.getElementById('upload-zone').hidden = false;
  document.getElementById('report').hidden       = true;
}
function showReport() {
  document.getElementById('upload-zone').hidden = true;
  document.getElementById('report').hidden       = false;
}
function showSkeleton() {
  document.getElementById('report').hidden          = false;
  document.getElementById('report-skeleton').hidden = false;
  document.getElementById('upload-zone').hidden     = true;
}
function hideSkeleton() {
  document.getElementById('report-skeleton').hidden = true;
}

function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#x27;');
}

function compId(name) { return 'comp-' + name.replace(/[^a-zA-Z0-9]/g,'_'); }

function getAsil(comp) {
  // Direct asil field (e.g. "asil": "ASIL-D" or "D")
  if (comp.asil) {
    const v = String(comp.asil).trim().toUpperCase();
    const m = v.match(/(?:ASIL[-_ ]?)?([A-D])$/);
    if (m) return m[1];
  }
  for (const k of Object.keys(comp.properties || {})) {
    if (/asil/i.test(k)) {
      const v = String(comp.properties[k]).trim().toUpperCase();
      const m = v.match(/^(?:ASIL[-_ ]?)?([A-D])$/);
      if (m) return m[1];
    }
  }
  for (const st of (comp.stereotypes || [])) {
    const m = st.match(/ASIL[._-]?([A-D])/i);
    if (m) return m[1].toUpperCase();
  }
  return '';
}
