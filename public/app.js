const tokenMatch = /^\/([a-f0-9]{24,64})\//.exec(location.pathname);
const TOKEN = tokenMatch ? tokenMatch[1] : null;
const MASK = '••••••••';

const el = (id) => document.getElementById(id);
const state = {
  data: null,
  config: null,
  status: null,
  editing: null,
  poll: null,
};

function fmtDate(seconds) {
  if (!seconds) return null;
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000).toLocaleDateString('es-ES', { year: 'numeric', month: 'short', day: '2-digit' });
}

function fmtDateTime(seconds) {
  if (!seconds) return null;
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000).toLocaleString('es-ES', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

function relative(seconds) {
  if (!seconds) return 'nunca';
  const diff = Math.floor(Date.now() / 1000) - Number(seconds);
  if (diff < 60) return 'hace segundos';
  if (diff < 3600) return `hace ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)} h`;
  return `hace ${Math.floor(diff / 86400)} d`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setMsg(node, text, kind = '') {
  if (!node) return;
  node.textContent = text || '';
  node.className = `msg ${kind}`.trim();
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...options,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: text };
  }
  if (!response.ok) {
    throw new Error(body?.error || `Error ${response.status}`);
  }
  return body;
}

/* ------------------------------------------------------------------ setup */

function bindSetup() {
  const setup = el('setup');
  if (TOKEN) {
    setup.classList.add('hidden');
    el('panel').classList.remove('hidden');
    return;
  }
  setup.classList.remove('hidden');
  el('panel').classList.add('hidden');

  const form = el('setup-form');
  const syncXtreamFields = () => {
    const isXtream = form.kind.value === 'xtream';
    form.querySelectorAll('[data-xtream]').forEach((node) => node.classList.toggle('hidden', !isXtream));
  };
  form.kind.addEventListener('change', syncXtreamFields);
  syncXtreamFields();

  el('setup-probe').addEventListener('click', async () => {
    const msg = el('setup-msg');
    setMsg(msg, 'Probando conexión…', 'busy');
    try {
      const result = await api('/api/probe', {
        method: 'POST',
        body: JSON.stringify({
          kind: form.kind.value,
          url: form.url.value,
          username: form.username?.value || '',
          password: form.password?.value || '',
        }),
      });
      const counts = result.counts || {};
      const total = result.entries ?? (Object.values(counts).reduce((sum, n) => sum + (n || 0), 0));
      setMsg(msg, `Conexión correcta · ${total.toLocaleString('es')} elementos`, 'ok');
    } catch (error) {
      setMsg(msg, error.message, 'bad');
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const msg = el('setup-msg');
    setMsg(msg, 'Creando addon…', 'busy');
    const body = {
      name: form.name.value || 'Mi IPTV',
      lists: [{
        name: form.listName.value || 'Mi lista',
        kind: form.kind.value,
        url: form.url.value,
        username: form.username?.value || '',
        password: form.password?.value || '',
        enabled: true,
      }],
    };
    try {
      const created = await api('/api/config', { method: 'POST', body: JSON.stringify(body) });
      location.href = created.configureUrl;
    } catch (error) {
      setMsg(msg, error.message, 'bad');
    }
  });
}

/* ------------------------------------------------------------------- panel */

function readPath(obj, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

function writePath(obj, path, value) {
  const keys = path.split('.');
  let target = obj;
  for (const key of keys.slice(0, -1)) {
    if (target[key] == null || typeof target[key] !== 'object') target[key] = {};
    target = target[key];
  }
  target[keys[keys.length - 1]] = value;
}

function bindConfigInputs() {
  document.querySelectorAll('[data-cfg]').forEach((input) => {
    const path = input.dataset.cfg;
    const current = readPath(state.config, path);
    if (input.type === 'checkbox') input.checked = Boolean(current);
    else if (input.tagName === 'SELECT' && input.querySelector('option[value="true"]')) {
      input.value = String(Boolean(current));
    } else if (input.type === 'number') input.value = Number(current ?? 0);
    else input.value = current ?? '';

    input.addEventListener('change', () => {
      let value;
      if (input.type === 'checkbox') value = input.checked;
      else if (input.type === 'number') value = Number(input.value);
      else if (input.tagName === 'SELECT' && input.querySelector('option[value="true"]')) value = input.value === 'true';
      else value = input.value;
      writePath(state.config, path, value);
    });
  });
}

function renderAddon() {
  const { config } = state;
  el('manifest-url').value = state.data.manifestUrl || '';
  el('configure-url').value = state.data.configureUrl || '';
  const stats = state.data.stats || {};
  const items = stats.items || {};
  const total = Object.values(items).reduce((sum, n) => sum + (n || 0), 0);
  const persistence = state.data.server?.persistence;
  const persistenceChip = persistence === 'ready'
    ? '<span class="chip ok">persistencia: base externa</span>'
    : persistence === 'degraded'
      ? '<span class="chip bad">persistencia: reintentando</span>'
      : '<span class="chip">persistencia: disco local</span>';
  const chips = [];
  if (config.lists?.length) chips.push(`<span class="chip live">${config.lists.length} lista(s)</span>`);
  el('addon-state').innerHTML = chips.join(' ') + ' ' + persistenceChip;
  el('stats').innerHTML = [
    ['Elementos', total.toLocaleString('es')],
    ['TV', (items.live || 0).toLocaleString('es')],
    ['Películas', (items.movie || 0).toLocaleString('es')],
    ['Series', (items.series || 0).toLocaleString('es')],
    ['Catálogo', (stats.entries || 0).toLocaleString('es')],
  ].map(([label, value]) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`).join('');

  const names = ['Todas las listas', ...config.lists.map((list) => `${list.name}`)];
  const scope = el('genre-scope');
  scope.innerHTML = ['all', ...config.lists.map((list) => list.id)]
    .map((value, index) => `<option value="${value}">${escapeHtml(names[index])}</option>`)
    .join('');
}

function xtreamFacts(list) {
  const info = state.data?.config?.lists?.find((entry) => entry.id === list.id)?.state?.info || {};
  const user = info.user_info || {};
  const server = info.server_info || {};
  const syncState = state.data?.config?.lists?.find((entry) => entry.id === list.id)?.state || null;
  const facts = [];

  if (list.kind === 'xtream' && user && Object.keys(user).length) {
    const exp = Number(user.exp_date);
    const expired = Number.isFinite(exp) && exp > 0 && exp * 1000 < Date.now();
    const status = String(user.status || '').toLowerCase();
    const statusOk = status === 'active' || status === '1' || status === 'active';
    const chipKind = expired || status === 'expired' || user.auth === 0 ? 'bad' : 'ok';
    facts.push(`<div><span>Estado</span><strong class="${chipKind}">${escapeHtml(status || (user.auth === 0 ? 'rechazada' : 'activa'))}</strong></div>`);
    facts.push(`<div><span>Vencimiento</span><strong class="${expired ? 'bad' : ''}">${fmtDate(user.exp_date) || 'sin fecha'}</strong></div>`);
    facts.push(`<div><span>Conexiones</span><strong>${escapeHtml(String(user.active_cons ?? '0'))} / ${escapeHtml(String(user.max_connections ?? '?'))}</strong></div>`);
    if (user.is_trial != null) facts.push(`<div><span>Prueba</span><strong>${Number(user.is_trial) ? 'sí' : 'no'}</strong></div>`);
    if (server.timezone) facts.push(`<div><span>Zona horaria</span><strong>${escapeHtml(server.timezone)}</strong></div>`);
    if (server.url) facts.push(`<div><span>Servidor</span><strong class="mono">${escapeHtml(server.url)}:${escapeHtml(String(server.port || ''))}</strong></div>`);
  } else if (list.kind === 'm3u') {
    facts.push(`<div><span>Entradas</span><strong>${Number(info.entries || 0).toLocaleString('es')}</strong></div>`);
    facts.push(`<div><span>Grupos</span><strong>${Number(info.groups || 0).toLocaleString('es')}</strong></div>`);
  }

  const counts = syncState?.counts || {};
  facts.push(`<div><span>TV / Pelis / Series</span><strong>${(counts.live || 0).toLocaleString('es')} · ${(counts.movie || 0).toLocaleString('es')} · ${(counts.series || 0).toLocaleString('es')}</strong></div>`);
  facts.push(`<div><span>Última sincronización</span><strong>${fmtDateTime(syncState?.last_sync) || 'nunca'}</strong></div>`);
  facts.push(`<div><span>Próxima</span><strong>${fmtDateTime(syncState?.next_sync) || '—'}</strong></div>`);
  return facts.join('');
}

function renderLists() {
  const container = el('lists');
  const lists = state.data?.config?.lists || [];
  if (!lists.length) {
    container.innerHTML = '<p class="muted">Todavía no hay listas. Pulsa «Añadir lista».</p>';
    return;
  }
  container.innerHTML = lists.map((list, index) => {
    const syncState = list.state || {};
    const progress = syncState.progress || {};
    const running = syncState.status === 'running';
    const pct = Math.max(0, Math.min(100, Number(progress.pct || 0)));
    const badges = [];
    if (!list.enabled) badges.push('<span class="chip warn">desactivada</span>');
    if (list.kind === 'm3u') badges.push('<span class="chip">M3U</span>');
    else badges.push('<span class="chip">Xtream</span>');
    if (running) badges.push(`<span class="chip live">sincronizando ${pct}%</span>`);
    if (syncState.status === 'error') badges.push('<span class="chip bad">error</span>');
    const cats = [];
    if (list.catalogs?.live) cats.push('TV');
    if (list.catalogs?.movie) cats.push('Pelis');
    if (list.catalogs?.series) cats.push('Series');
    return `
      <div class="list-item ${list.enabled ? '' : 'off'}" data-list="${list.id}">
        <div class="list-top">
          <div class="list-title">${escapeHtml(list.name)} ${badges.join(' ')}</div>
          <div class="row">
            <button class="icon" data-act="up" data-id="${list.id}" ${index === 0 ? 'disabled' : ''} title="Subir">↑</button>
            <button class="icon" data-act="down" data-id="${list.id}" ${index === lists.length - 1 ? 'disabled' : ''} title="Bajar">↓</button>
            <button class="icon" data-act="toggle" data-id="${list.id}">${list.enabled ? 'Desactivar' : 'Activar'}</button>
            <button class="icon" data-act="edit" data-id="${list.id}">Editar</button>
            <button class="icon" data-act="probe" data-id="${list.id}">Probar</button>
            <button class="icon" data-act="sync" data-id="${list.id}">Sincronizar</button>
            <button class="icon" data-act="remove" data-id="${list.id}">Borrar</button>
          </div>
        </div>
        <div class="facts">${xtreamFacts(list)}</div>
        <div class="facts"><div><span>Catálogos</span><strong>${cats.join(' · ') || 'ninguno'}</strong></div><div><span>Cada</span><strong>${list.syncHours} h</strong></div></div>
        ${running ? `<div class="progress"><i style="width:${pct}%"></i></div><p class="muted small">${escapeHtml(progress.message || '')}</p>` : ''}
        ${syncState.error ? `<p class="msg bad">${escapeHtml(syncState.error)}</p>` : ''}
      </div>
    `;
  }).join('');
}

function renderGenres(genres) {
  el('genres').innerHTML = genres?.length
    ? genres.map((genre) => `<span class="chip">${escapeHtml(genre)}</span>`).join('')
    : '<p class="muted small">Sin géneros todavía. Sincroniza una lista.</p>';
}

async function loadGenres() {
  if (!TOKEN) return;
  const scope = el('genre-scope').value || 'all';
  const kind = el('genre-kind').value || 'movie';
  try {
    const data = await api(`/${TOKEN}/api/genres?scope=${encodeURIComponent(scope)}&kind=${encodeURIComponent(kind)}`);
    renderGenres(data.genres);
  } catch {
    renderGenres([]);
  }
}

async function loadConfig() {
  state.data = await api(`/${TOKEN}/api/config`);
  state.status = state.data;
  state.config = state.data.config;
  renderAddon();
  renderLists();
  bindConfigInputs();
  loadGenres();
  const enrich = state.data.enrichState;
  el('enrich-state').textContent = enrich?.status === 'running'
    ? `Enriqueciendo ${Number(enrich.processed || 0).toLocaleString('es')} títulos…`
    : enrich?.status === 'done'
      ? `TMDB: ${Number(enrich.enriched || 0).toLocaleString('es')} de ${Number(enrich.total || 0).toLocaleString('es')} enriquecidos`
      : '';
}

async function refreshStatus() {
  if (!TOKEN) return;
  try {
    const status = await api(`/${TOKEN}/api/status`);
    const byId = new Map((status.states || []).map((entry) => [entry.list_id, entry]));
    let dirty = false;
    for (const list of state.data?.config?.lists || []) {
      const next = byId.get(list.id);
      if (!next) continue;
      list.state = next;
      dirty = true;
    }
    if (dirty) renderLists();
    el('server-chip').textContent = 'en línea';
    el('server-chip').className = 'chip ok';
  } catch {
    el('server-chip').textContent = 'sin conexión';
    el('server-chip').className = 'chip bad';
  }
}

function listPayloadFromForm() {
  const form = el('list-form');
  return {
    id: form.id.value || undefined,
    name: form.name.value,
    kind: form.kind.value,
    url: form.url.value,
    username: form.username?.value || '',
    password: form.password?.value || '',
    syncHours: Number(form.syncHours.value || 12),
    maxItems: Number(form.maxItems.value || 200000),
    userAgent: form.userAgent?.value || '',
    referer: form.referer?.value || '',
    catalogs: {
      live: form['cat-live'].checked,
      movie: form['cat-movie'].checked,
      series: form['cat-series'].checked,
    },
  };
}

function fillListForm(list) {
  const form = el('list-form');
  form.id.value = list?.id || '';
  form.name.value = list?.name || '';
  form.kind.value = list?.kind || 'xtream';
  form.url.value = list?.url || '';
  form.username.value = list?.username || '';
  form.password.value = list?.password || (list ? MASK : '');
  form.syncHours.value = list?.syncHours || 12;
  form.maxItems.value = list?.maxItems || 200000;
  form.userAgent.value = list?.userAgent || '';
  form.referer.value = list?.referer || '';
  form['cat-live'].checked = list?.catalogs?.live ?? true;
  form['cat-movie'].checked = list?.catalogs?.movie ?? true;
  form['cat-series'].checked = list?.catalogs?.series ?? true;
  const isXtream = (list?.kind || 'xtream') === 'xtream';
  form.querySelectorAll('[data-xtream]').forEach((node) => node.classList.toggle('hidden', !isXtream));
  state.editing = list?.id || null;
}

async function saveConfig(message = 'Cambios guardados') {
  const payload = { ...state.config };
  delete payload.token;
  const data = await api(`/${TOKEN}/api/config`, { method: 'PUT', body: JSON.stringify(payload) });
  state.data = data;
  state.config = data.config;
  renderAddon();
  renderLists();
  bindConfigInputs();
  setMsg(el('save-msg'), message, 'ok');
  setTimeout(() => setMsg(el('save-msg'), ''), 4000);
}

function bindPanel() {
  el('reload').addEventListener('click', () => location.reload());

  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const input = el(button.dataset.copy);
      try {
        await navigator.clipboard.writeText(input.value);
        button.textContent = 'Copiado';
        setTimeout(() => { button.textContent = 'Copiar'; }, 1500);
      } catch {
        input.select();
      }
    });
  });

  el('save').addEventListener('click', async () => {
    setMsg(el('save-msg'), 'Guardando…', 'busy');
    try {
      await saveConfig();
    } catch (error) {
      setMsg(el('save-msg'), error.message, 'bad');
    }
  });

  el('add-list').addEventListener('click', () => {
    el('list-form').classList.remove('hidden');
    el('list-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    fillListForm(null);
    setMsg(el('list-msg'), '');
  });

  el('list-cancel').addEventListener('click', () => {
    el('list-form').classList.add('hidden');
    setMsg(el('list-msg'), '');
  });

  el('list-form').kind.addEventListener('change', () => {
    const isXtream = el('list-form').kind.value === 'xtream';
    el('list-form').querySelectorAll('[data-xtream]').forEach((node) => node.classList.toggle('hidden', !isXtream));
  });

  el('list-probe').addEventListener('click', async () => {
    const msg = el('list-msg');
    setMsg(msg, 'Probando conexión…', 'busy');
    try {
      const body = listPayloadFromForm();
      delete body.id;
      const result = await api(`/${TOKEN}/api/probe`, { method: 'POST', body: JSON.stringify(body) });
      const counts = result.counts || {};
      const total = result.entries ?? Object.values(counts).reduce((sum, n) => sum + (n || 0), 0);
      setMsg(msg, `Conexión correcta · ${total.toLocaleString('es')} elementos · ${result.latencyMs || 0} ms`, 'ok');
    } catch (error) {
      setMsg(msg, error.message, 'bad');
    }
  });

  el('list-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const msg = el('list-msg');
    setMsg(msg, 'Guardando lista…', 'busy');
    const body = listPayloadFromForm();
    const lists = [...(state.config.lists || [])];
    const index = body.id ? lists.findIndex((entry) => entry.id === body.id) : -1;
    const clean = { ...body };
    delete clean.id;
    if (index >= 0) {
      lists[index] = { ...lists[index], ...clean };
    } else {
      lists.push({ ...clean, id: `l${Math.random().toString(16).slice(2, 14)}`, enabled: true });
    }
    state.config.lists = lists;
    try {
      await saveConfig('Lista guardada · sincronización iniciada');
      el('list-form').classList.add('hidden');
    } catch (error) {
      setMsg(msg, error.message, 'bad');
    }
  });

  el('lists').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-act]');
    if (!button) return;
    const { act, id } = button.dataset;
    const lists = [...(state.config.lists || [])];
    const index = lists.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    const list = lists[index];

    if (act === 'edit') {
      el('list-form').classList.remove('hidden');
      el('list-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
      fillListForm(list);
      return;
    }
    if (act === 'probe') {
      setMsg(el('save-msg'), 'Probando lista…', 'busy');
      try {
        const result = await api(`/${TOKEN}/api/probe`, {
          method: 'POST',
          body: JSON.stringify({ ...list, password: list.hasPassword ? MASK : '' }),
        });
        setMsg(el('save-msg'), `Conexión correcta · ${Number(result.entries ?? 0).toLocaleString('es')} elementos`, 'ok');
      } catch (error) {
        setMsg(el('save-msg'), error.message, 'bad');
      }
      return;
    }
    if (act === 'sync') {
      await api(`/${TOKEN}/api/sync`, { method: 'POST', body: JSON.stringify({ listId: id }) });
      setMsg(el('save-msg'), 'Sincronización iniciada', 'busy');
      setTimeout(refreshStatus, 800);
      return;
    }
    if (act === 'remove') {
      if (!confirm(`¿Borrar la lista «${list.name}» y sus datos?`)) return;
      lists.splice(index, 1);
      state.config.lists = lists;
      try {
        await saveConfig('Lista borrada');
      } catch (error) {
        setMsg(el('save-msg'), error.message, 'bad');
      }
      return;
    }
    if (act === 'toggle') {
      lists[index] = { ...list, enabled: !list.enabled };
      state.config.lists = lists;
      try {
        await saveConfig(lists[index].enabled ? 'Lista activada' : 'Lista desactivada');
      } catch (error) {
        setMsg(el('save-msg'), error.message, 'bad');
      }
      return;
    }
    if (act === 'up' || act === 'down') {
      const target = act === 'up' ? index - 1 : index + 1;
      if (target < 0 || target >= lists.length) return;
      [lists[index], lists[target]] = [lists[target], lists[index]];
      state.config.lists = lists;
      try {
        await saveConfig('Orden actualizado');
      } catch (error) {
        setMsg(el('save-msg'), error.message, 'bad');
      }
    }
  });

  el('sync-all').addEventListener('click', async () => {
    await api(`/${TOKEN}/api/sync`, { method: 'POST', body: JSON.stringify({}) });
    setMsg(el('save-msg'), 'Sincronizando todas las listas…', 'busy');
    setTimeout(refreshStatus, 800);
  });

  el('tmdb-test').addEventListener('click', async () => {
    const msg = el('tmdb-msg');
    setMsg(msg, 'Probando TMDB…', 'busy');
    try {
      const result = await api(`/${TOKEN}/api/tmdb/test`, {
        method: 'POST',
        body: JSON.stringify({
          apiKey: document.querySelector('[data-cfg="tmdb.apiKey"]')?.value || state.config.tmdb.apiKey,
          language: state.config.tmdb.language,
        }),
      });
      setMsg(msg, result.ok ? 'API key válida' : 'Respuesta inesperada', result.ok ? 'ok' : 'bad');
    } catch (error) {
      setMsg(msg, error.message, 'bad');
    }
  });

  el('enrich-now').addEventListener('click', async () => {
    try {
      await api(`/${TOKEN}/api/enrich`, { method: 'POST', body: '{}' });
      el('enrich-state').textContent = 'Enriquecimiento en marcha…';
    } catch (error) {
      el('enrich-state').textContent = error.message;
    }
  });

  el('genre-scope').addEventListener('change', loadGenres);
  el('genre-kind').addEventListener('change', loadGenres);

  el('delete-addon').addEventListener('click', async () => {
    if (!confirm('Esto borra el addon y todas sus listas. ¿Continuar?')) return;
    await api(`/${TOKEN}/api/config`, { method: 'DELETE' });
    location.href = '/configure';
  });
}

function start() {
  bindSetup();
  if (!TOKEN) {
    el('server-chip').textContent = 'nuevo addon';
    el('server-chip').className = 'chip';
    return;
  }
  bindPanel();
  loadConfig().then(refreshStatus).catch((error) => {
    el('server-chip').textContent = 'error';
    el('server-chip').className = 'chip bad';
    setMsg(el('save-msg'), error.message, 'bad');
  });
  state.poll = setInterval(refreshStatus, 6000);
}

start();
