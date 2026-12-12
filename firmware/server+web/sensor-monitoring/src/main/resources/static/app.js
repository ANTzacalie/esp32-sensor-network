const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const pad = number => String(number).padStart(2, '0');
const developerVersion = 'v0.0.1-SNAPSHOT';
const metrics = {
  temperature: {unit: '°C', digits: 1}, pressure: {unit: 'hPa', digits: 1},
  humidity: {unit: '%', digits: 1}, light: {unit: 'lux', digits: 0},
  movement: {unit: 'events', digits: 0}
};
const defaults = {theme: localStorage.getItem('sensormon-theme') || 'system', font: 'default', language: 'ro', clock: '24'};
function readLocal(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; }
  catch { return {}; }
}
let prefs = {...defaults, ...readLocal('sensormon-display')};
const state = {
  user: null, page: 'main', banks: [], bankId: null, modules: [], sensorId: null,
  settings: {}, clockZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  hours: 24, bankVersion: 0, chartVersion: 0, authVersion: 0, network: null
};
const admin = () => state.user?.role === 'admin';
const bank = () => state.banks.find(item => item.id === state.bankId);
const sensor = () => state.modules.find(item => item.id === state.sensorId);
const t = (key, ...args) => {
  const value = workspaceText[key]?.[prefs.language === 'en' ? 1 : 0] ?? key;
  return typeof value === 'function' ? value(...args) : value;
};
const locale = () => prefs.language === 'en' ? 'en-GB' : 'ro-RO';
const zone = () => state.settings.timeZone || state.clockZone;
const finiteLocation = item => Number.isFinite(item?.latitude) && Number.isFinite(item?.longitude);
const enabled = item => item?.active !== false;
const online = item => enabled(item) && enabled(bank()) && item.status === 'online';
const statusKey = (item, owner = bank()) => !enabled(item) || !enabled(owner) ? 'disabled' :
  (item.status === 'online' ? 'online' : 'offline');

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

async function api(url, body, rawType) {
  const response = await fetch(url, body === undefined ? {} : {
    method: 'POST',
    headers: {'Content-Type': rawType || 'application/json'},
    body: rawType ? body : JSON.stringify(body)
  });
  if (!response.ok) {
    if (response.status === 401 && state.user) showLogin();
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.message || problem.detail || t('requestError', response.status));
  }
  return response.status === 204 ? null : response.json();
}

let toastTimer;
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3500);
}
function setSync(key, status) {
  $('#syncState').dataset.t = key;
  $('#syncState').textContent = t(key);
  $('#syncState').dataset.status = status;
}
function applyPreferences() {
  const light = prefs.theme === 'light' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.body.classList.toggle('light', light);
  document.body.dataset.theme = prefs.theme;
  document.body.dataset.font = prefs.font;
  document.documentElement.lang = prefs.language;
  $('meta[name="theme-color"]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim();
  $$('[data-t]').forEach(node => { node.textContent = t(node.dataset.t); });
  $$('[data-placeholder]').forEach(node => { node.placeholder = t(node.dataset.placeholder); });
  $$('[data-label]').forEach(node => {
    node.setAttribute('aria-label', t(node.dataset.label));
    if (node.tagName === 'BUTTON') node.title = t(node.dataset.label);
  });
  $('#today').textContent = new Intl.DateTimeFormat(locale(), {dateStyle: 'full', timeZone: zone()}).format(new Date());
  $('#appVersion').textContent = developerVersion;
}

function number(value, digits = 1) {
  return Number.isFinite(value) ? new Intl.NumberFormat(locale(), {maximumFractionDigits: digits}).format(value) : '—';
}
function unit(metric) { return metric === 'movement' ? t('events') : metrics[metric].unit; }
function reading(value, metric) { return Number.isFinite(value) ? number(value, metrics[metric].digits) + ' ' + unit(metric) : '—'; }
function coordinates(item) {
  return finiteLocation(item) ? number(item.latitude, 5) + '°, ' + number(item.longitude, 5) + '°' : '—';
}
function formatDate(value, short = false) {
  const time = typeof value === 'number' ? value : timestamp(value);
  if (!Number.isFinite(time)) return '—';
  const options = short ? {hour: '2-digit', minute: '2-digit'} : {dateStyle: 'medium', timeStyle: 'short'};
  return new Intl.DateTimeFormat(locale(), {...options, hour12: prefs.clock === '12', timeZone: zone()}).format(time);
}
function timestamp(value) {
  if (!value) return NaN;
  if (/Z$|[+-]\d\d:\d\d$/.test(value)) return Date.parse(value);
  // Citirea curentă din API este în ora locală a serverului. Corectăm abaterea în fusul sursă.
  const wall = Date.parse(value + 'Z');
  if (!Number.isFinite(wall)) return NaN;
  const offset = new Intl.DateTimeFormat('en', {timeZone: state.clockZone, timeZoneName: 'longOffset'})
    .formatToParts(wall).find(part => part.type === 'timeZoneName')?.value;
  const match = offset?.match(/GMT([+-])(\d\d):(\d\d)/);
  return match ? wall - (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * 60000 : wall;
}
function centerOf(modules) {
  const located = modules.filter(finiteLocation);
  if (!located.length) return null;
  const rad = Math.PI / 180;
  const vector = located.reduce(([x, y, z], point) => {
    const lat = point.latitude * rad, lon = point.longitude * rad;
    return [x + Math.cos(lat) * Math.cos(lon), y + Math.cos(lat) * Math.sin(lon), z + Math.sin(lat)];
  }, [0, 0, 0]);
  const [x, y, z] = vector;
  if (Math.hypot(x, y, z) < 1e-10) return null;
  return {latitude: Math.atan2(z, Math.hypot(x, y)) / rad, longitude: Math.atan2(y, x) / rad};
}
function distance(point) {
  if (!finiteLocation(point) || !finiteLocation(state.settings)) return '—';
  const radians = Math.PI / 180;
  const angle = Math.sin((point.latitude - state.settings.latitude) * radians / 2) ** 2 +
    Math.cos(point.latitude * radians) * Math.cos(state.settings.latitude * radians) *
    Math.sin((point.longitude - state.settings.longitude) * radians / 2) ** 2;
  const meters = 12742000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, angle))));
  return meters < 1000 ? number(meters, 0) + ' m' : number(meters / 1000, 2) + ' km';
}
function compass(point) {
  if (!finiteLocation(point)) return '—';
  function degrees(value, positive, negative) {
    const minutes = Math.round(Math.abs(value) * 6000);
    return Math.floor(minutes / 6000) + '° ' + number((minutes % 6000) / 100, 2) + '′ ' + (value < 0 ? negative : positive);
  }
  return degrees(point.latitude, 'N', 'S') + ' · ' + degrees(point.longitude, 'E', 'W');
}

const sensorMap = createSensorMap($('#sensorMapPanel'), t);
const bankMap = createSensorMap($('#bankMapPanel'), t);
function renderMaps() {
  const item = sensor();
  sensorMap.render(item ? [item] : [], item?.id, item?.name || '', () => {});
  if (state.page !== 'bank') return;
  const all = $('#mapScope').value === 'all';
  const items = all ? (state.network || []) : state.modules;
  bankMap.render(items, state.sensorId, all ? t('allBanks') : bank()?.name || '', pickFromBankMap);
  const positionRows = items.filter(finiteLocation).map(module => {
    const prefix = all ? (state.banks.find(b => b.id === module.bankId)?.name + ' · ') : '';
    return element('li', '', prefix + module.name + ' · ' + compass(module));
  });
  $('#positionList').replaceChildren(...(positionRows.length ? positionRows : [element('li', '', t('noLocation'))]));
}
async function pickFromBankMap(module) {
  setPage('main', false);
  if (state.bankId !== module.bankId) await loadBank(module.bankId, module.id);
  else selectSensor(module.id);
}

function facts(panel, values) {
  for (const [key, value] of Object.entries(values)) $(panel + ' [data-value="' + key + '"]').textContent = value ?? '—';
}
function renderDetails() {
  const item = sensor();
  $('#detailName').textContent = item?.name || t('selectSensor');
  $('#detailStatus').textContent = item ? t(statusKey(item)) : '';
  $('#detailStatus').classList.toggle('offline', item && !online(item));
  facts('#sensorReadings', Object.fromEntries(Object.keys(metrics).map(key => [key, reading(item?.[key], key)])));
  facts('#sensorFacts', {
    ping: Number.isFinite(item?.pingMs) ? number(item.pingMs) + ' ms' : '—',
    distance: distance(item), position: coordinates(item), lastSample: formatDate(item?.recordedAt),
    bank: bank()?.name, sensorNumber: item ? pad(item.number) : null
  });
  $('#toggleModule').textContent = t(enabled(item) ? 'disconnect' : 'reconnect');
  $('#toggleModule').disabled = !item;
  $('#toggleBank').textContent = t(enabled(bank()) ? 'disconnectBank' : 'reconnectBank');
  $('#toggleBank').disabled = !bank();
  $('#resetBank').disabled = $('#syncBank').disabled = !bank();

  const active = state.modules.filter(module => enabled(module) && enabled(bank()));
  const pings = active.map(module => module.pingMs).filter(Number.isFinite);
  const center = centerOf(state.modules);
  const last = Math.max(...state.modules.map(module => timestamp(module.recordedAt)).filter(Number.isFinite));
  $('#bankName').textContent = bank()?.name || t('bank');
  facts('#bankFacts', {
    modules: state.modules.length, online: state.modules.filter(online).length,
    ping: pings.length ? number(pings.reduce((a, b) => a + b, 0) / pings.length) + ' ms' : '—',
    position: coordinates(center), distance: distance(center), lastSample: formatDate(last)
  });
}
function renderRoster() {
  const root = $('#moduleGrid');
  const focus = document.activeElement?.closest('.module-card')?.dataset.id;
  const query = $('#search').value.trim().toLocaleLowerCase(locale());
  const metric = $('#globalMetric').value;
  const filtered = state.modules.filter(module => module.name.toLocaleLowerCase(locale()).includes(query) || pad(module.number).includes(query));
  const buttons = filtered.map(module => {
    const button = element('button', 'module-card');
    button.type = 'button';
    button.dataset.id = module.id;
    button.classList.toggle('selected', module.id === state.sensorId);
    button.classList.toggle('offline', !online(module));
    button.setAttribute('aria-pressed', String(module.id === state.sensorId));
    const label = element('span');
    label.append(element('strong', 'roster-name', module.name), element('small', 'roster-state', t(statusKey(module))));
    button.append(label, element('span', 'roster-value', reading(module[metric], metric)));
    button.addEventListener('click', () => selectSensor(module.id));
    return button;
  });
  root.replaceChildren(...buttons);
  if (focus) buttons.find(button => button.dataset.id === focus)?.focus({preventScroll: true});
  $('#moduleCount').textContent = state.modules.length;
  $('#emptyState').classList.toggle('hidden', !!filtered.length);
}

function renderBanks() {
  $('#crumbBank').textContent = bank()?.name || t('banks');
  $('.bank-count').textContent = state.banks.length;
  $('#mobileBank').replaceChildren(...state.banks.map(item => new Option(item.name, item.id, false, item.id === state.bankId)));
  $('#bankNav').replaceChildren(...state.banks.map(item => {
    const button = element('button', 'bank-button');
    button.dataset.id = item.id;
    button.title = item.name;
    button.setAttribute('aria-label', item.name);
    if (item.id === state.bankId) {
      button.classList.add('active');
      button.setAttribute('aria-current', 'true');
    }
    button.append(element('span', 'bank-square', pad(item.id)), element('span', 'side-text', item.name));
    button.addEventListener('click', () => {
      setSidebar(false, true);
      loadBank(item.id);
    });
    return button;
  }));
}
function renderBankContent() {
  renderRoster();
  renderDetails();
  renderMaps();
  $('#exportCsv').disabled = $('#exportText').disabled = !state.banks.length;
}
async function loadBank(id = state.bankId, requested = null, refresh = false) {
  const version = ++state.bankVersion;
  if (!refresh && state.bankId !== id) {
    state.bankId = id;
    state.modules = [];
    state.sensorId = null;
    state.chartVersion++;
    sensorMap.reset();
    bankMap.reset();
    if (state.page === 'bank') bankChart.clear(t('loading'));
    else sensorChart.clear(t('loading'));
    renderBankContent();
    renderBanks();
    updateCommentsTarget();
  }
  if (!refresh) setSync('loading', 'loading');
  try {
    const banks = await api('/api/banks');
    if (version !== state.bankVersion) return false;
    const current = banks.find(item => item.id === id) || banks[0];
    const modules = current ? await api('/api/banks/' + current.id + '/modules') : [];
    if (version !== state.bankVersion) return false;
    const previousSensor = state.sensorId;
    state.banks = banks;
    state.bankId = current?.id ?? null;
    state.modules = modules;
    state.sensorId = (modules.find(item => item.id === (requested ?? previousSensor)) || modules[0])?.id ?? null;
    if (previousSensor !== state.sensorId) sensorMap.reset();
    renderBanks();
    renderBankContent();
    if (state.page === 'bank' && $('#mapScope').value === 'all') refreshNetworkMap();
    setSync('live', 'ok');
    updateCommentsTarget();
    return loadChart(!refresh || previousSensor !== state.sensorId);
  } catch (error) {
    if (version === state.bankVersion) { setSync('error', 'error'); if (!refresh) toast(error.message); }
    return false;
  }
}
function selectSensor(id) {
  if (id === state.sensorId) return;
  state.sensorId = id;
  sensorMap.reset();
  renderBankContent();
  updateCommentsTarget();
  loadChart(true);
}
async function refreshNetworkMap() {
  const session = state.authVersion;
  try {
    const items = (await Promise.all(state.banks.map(item => api('/api/banks/' + item.id + '/modules')))).flat();
    if (session !== state.authVersion) return;
    state.network = items;
    renderMaps();
  } catch (error) {
    if (session === state.authVersion) toast(error.message);
  }
}
function setPage(page, fetchChart = true) {
  state.page = page;
  $('#mainView').classList.toggle('hidden', page !== 'main');
  $('#bankView').classList.toggle('hidden', page !== 'bank');
  for (const button of $$('[data-page]')) button.setAttribute('aria-pressed', String(page === button.dataset.page));
  $('#pageTitle').dataset.t = page === 'bank' ? 'bankView' : 'mainView';
  $('#pageTitle').textContent = t($('#pageTitle').dataset.t);
  const mobile = $('[data-mobile-page]');
  mobile.dataset.label = page === 'bank' ? 'mainView' : 'bankView';
  mobile.setAttribute('aria-label', t(mobile.dataset.label));
  mobile.textContent = page === 'bank' ? '▦' : '▤';
  renderMaps();
  updateCommentsTarget();
  if (page === 'bank' && $('#mapScope').value === 'all' && !state.network) refreshNetworkMap();
  if (fetchChart) loadChart(true);
}

/** Păstrează extremele din fiecare coloană, chiar dacă graficul are multe citiri. */
function plotSamples(points, project) {
  const columns = new Map();
  for (const point of points) {
    const column = Math.floor(project(point)[0]);
    const entry = columns.get(column);
    if (!entry) columns.set(column, {first: point, min: point, max: point, last: point});
    else {
      if (point.value < entry.min.value) entry.min = point;
      if (point.value > entry.max.value) entry.max = point;
      entry.last = point;
    }
  }
  return [...columns.values()].flatMap(({first, min, max, last}) => [...new Set([first, min, max, last])].sort((a, b) => a.index - b.index));
}
function svgNode(parent, tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent.append(node);
}
const seriesColors = ['#56b4e9','#e69f00','#44b99c','#e17ca8','#f0df65','#9b9ff6','#ec825c','#9ab364','#73ccd2','#edadd1','#d5aa64','#afbaff'];
function createChart(id, bankMode) {
  const panel = $('#' + id);
  const part = name => panel.querySelector('[data-chart="' + name + '"]');
  const select = $('#' + id + 'Metric');
  const svg = part('svg');
  const probe = part('probe');
  const muted = new Set();
  let series = [], message = '', current = [];
  let start, end;

  function draw() {
    const metric = select.value;
    const visible = series.filter(item => !muted.has(item.id));
    svg.setAttribute('aria-label', t(metric) + ' · ' + (bankMode ? t('bankHistory') : t('history')));
    probe.classList.add('hidden');
    svg.replaceChildren();
    part('x').replaceChildren();
    part('y').replaceChildren();

    let low = Infinity, high = -Infinity, first = Infinity, last = -Infinity;
    current = visible.map(item => ({
      ...item, points: item.points.map((entry, index) => {
        const value = entry[metric];
        if (Number.isFinite(value)) {
          low = Math.min(low, value);
          high = Math.max(high, value);
          first = Math.min(first, entry.time);
          last = Math.max(last, entry.time);
        }
        return {value, time: entry.time, index};
      }).filter(entry => Number.isFinite(entry.value))
    }));
    const total = current.reduce((count, item) => count + item.points.length, 0);
    part('caption').textContent = t('chartContext', number(total, 0), unit(metric));
    part('empty').classList.toggle('hidden', total > 0);
    part('empty').textContent = message || '— ' + t('noSamples');
    start = end = undefined;
    if (Number.isFinite(low)) {
      end = bankMode ? Math.max(Date.now(), last) : last;
      start = bankMode ? end - 86400000 : first;
      const padding = (high - low || 1) * .14;
      low -= padding;
      high += padding;
      const project = point => [end === start ? 380 : (point.time - start) / (end - start) * 760,
        (1 - (point.value - low) / (high - low)) * 210];

      for (let tick = 0; tick < 5; tick++) {
        const ratio = tick / 4;
        svgNode(svg, 'line', {class: 'chart-grid-line', x1: 0, x2: 760, y1: 210 * ratio, y2: 210 * ratio});
        part('y').append(element('span', '', number(high - (high - low) * ratio, metrics[metric].digits)));
        part('x').append(element('span', '', end !== start || tick === 2 ? formatDate(start + (end - start) * ratio, end - start <= 86400000) : ''));
      }
      for (const item of current) {
        const values = item.points.filter(point => point.time >= start && point.time <= end);
        if (!values.length) continue;
        const color = bankMode ? item.color : 'var(--accent)';
        const coordinates = plotSamples(values, project).map(point => project(point));
        const path = coordinates.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(2) + ',' + y.toFixed(2)).join(' ');
        svgNode(svg, 'path', {d: path, fill: 'none', stroke: color, 'stroke-width': bankMode ? 1.6 : 2.4,
          'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': bankMode && item.index >= seriesColors.length ? '5 3' : ''});
        const [cx, cy] = coordinates.at(-1);
        svgNode(svg, 'circle', {cx, cy, r: 2.5, fill: color});
      }
    }
    const focusedSeries = document.activeElement?.dataset.seriesId;
    part('legend').replaceChildren(...(bankMode ? series.map(item => {
      const button = element('button', '', item.name);
      button.type = 'button';
      button.dataset.seriesId = item.id;
      button.style.setProperty('--series-color', item.color);
      button.setAttribute('aria-pressed', String(!muted.has(item.id)));
      button.addEventListener('click', () => {
        if (muted.has(item.id)) muted.delete(item.id);
        else muted.add(item.id);
        draw();
      });
      return button;
    }) : []));
    if (focusedSeries) part('legend').querySelector('[data-series-id="' + focusedSeries + '"]')?.focus();
  }

  svg.addEventListener('pointermove', event => {
    if (!current.length || !Number.isFinite(start)) return;
    const area = svg.getBoundingClientRect();
    const at = start + (event.clientX - area.left) / area.width * (end - start);
    let closest, name;
    for (const item of current) {
      let left = 0, right = item.points.length;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (item.points[middle].time < at) left = middle + 1;
        else right = middle;
      }
      for (const point of item.points.slice(Math.max(0, left - 1), left + 1)) {
        if (!closest || Math.abs(point.time - at) < Math.abs(closest.time - at)) {
          closest = point;
          name = item.name;
        }
      }
    }
    if (!closest) return;
    probe.textContent = name + ' · ' + reading(closest.value, select.value) + ' · ' + formatDate(closest.time);
    probe.classList.remove('hidden');
  });
  svg.addEventListener('pointerleave', () => probe.classList.add('hidden'));
  select.addEventListener('change', draw);
  return {
    clear(text = '') { series = []; message = text; draw(); },
    draw,
    load(values, modules) {
      message = '';
      series = modules.map((item, index) => ({
        id: item.id, name: item.name, index, color: seriesColors[index % seriesColors.length],
        points: (values[item.id] || []).map(entry => ({...entry, time: timestamp(entry.recordedAt)}))
          .filter(entry => Number.isFinite(entry.time)).sort((a, b) => a.time - b.time)
      })).filter(item => item.points.length);
      draw();
    }
  };
}
const sensorChart = createChart('sensorChart', false);
const bankChart = createChart('bankChart', true);
async function loadChart(clear) {
  const version = ++state.chartVersion;
  const isBank = state.page === 'bank';
  const chart = isBank ? bankChart : sensorChart;
  const item = isBank ? bank() : sensor();
  if (!item) { chart.clear(); return true; }
  if (clear) chart.clear(t('loading'));
  try {
    const path = isBank ? 'banks' : 'modules';
    const values = await api('/api/workspace/' + path + '/' + item.id + '/history?hours=' + (isBank ? 24 : state.hours));
    if (version !== state.chartVersion) return false;
    const modules = isBank ? state.modules.filter(row => enabled(row) && enabled(item)) : [item];
    chart.load(values, modules);
    return true;
  } catch (error) {
    if (version === state.chartVersion) { chart.clear(t('error')); if (clear) toast(error.message); }
    return false;
  }
}
for (const button of $$('[data-hours]')) button.addEventListener('click', () => {
  state.hours = Number(button.dataset.hours);
  $$('[data-hours]').forEach(option => option.setAttribute('aria-pressed', String(option === button)));
  loadChart(true);
});

const commentPanels = [
  {node: $('#moduleComments'), kind: 'modules', item: sensor, page: 'main', target: null, request: 0, items: []},
  {node: $('#bankComments'), kind: 'banks', item: bank, page: 'bank', target: null, request: 0, items: []}
];
const commentsPath = panel => '/api/workspace/' + panel.kind + '/' + panel.target + '/comments';
function renderComments(panel) {
  const list = panel.node.querySelector('.comment-feed');
  if (panel.message || !panel.items.length) {
    list.replaceChildren(element('li', 'muted', t(panel.message || (panel.target ? 'noComments' : 'chooseTarget'))));
    return;
  }
  list.replaceChildren(...panel.items.map(comment => {
    const row = element('li');
    row.append(element('strong', '', comment.author), element('small', 'muted', ' · ' + formatDate(comment.timestamp)),
      element('p', '', comment.text));
    return row;
  }));
}
async function loadComments(panel) {
  if (!panel.target) return;
  const request = ++panel.request;
  try {
    const items = await api(commentsPath(panel));
    if (request !== panel.request) return;
    panel.items = items;
    panel.message = '';
  } catch {
    if (request !== panel.request) return;
    panel.message = 'error';
  }
  renderComments(panel);
}
function updateCommentsTarget() {
  for (const panel of commentPanels) {
    const target = panel.item()?.id ?? null;
    const textarea = panel.node.querySelector('textarea');
    panel.node.querySelector('form button').disabled = textarea.disabled = target === null;
    if (target !== panel.target) {
      panel.target = target;
      panel.request++;
      panel.items = [];
      panel.message = target ? 'loading' : '';
      textarea.value = '';
      renderComments(panel);
      loadComments(panel);
    }
  }
}
for (const panel of commentPanels) {
  panel.node.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    const textarea = panel.node.querySelector('textarea');
    const button = event.currentTarget.querySelector('button');
    const target = panel.target, text = textarea.value.trim();
    if (!target || !text || button.disabled) return;
    button.disabled = true;
    try {
      await api(commentsPath(panel), {text});
      if (target !== panel.target) return;
      textarea.value = '';
      await loadComments(panel);
    } catch (error) { toast(error.message); }
    finally { button.disabled = panel.target === null; }
  });
}

let expanded, expandButton;
function closeExpanded() {
  if (!expanded) return;
  expanded.classList.remove('is-expanded');
  expanded.removeAttribute('role');
  expanded.removeAttribute('aria-modal');
  for (const node of expandedSiblings) node.inert = false;
  expandedSiblings = [];
  $('#expandBackdrop').classList.add('hidden');
  document.body.classList.remove('panel-expanded');
  expanded = null;
  expandButton?.focus({preventScroll: true});
}
let expandedSiblings = [];
for (const button of $$('[data-expand]')) button.addEventListener('click', () => {
  closeExpanded();
  expandButton = button;
  expanded = $('#' + button.dataset.expand);
  expanded.classList.add('is-expanded');
  expanded.setAttribute('role', 'dialog');
  expanded.setAttribute('aria-modal', 'true');
  expanded.setAttribute('aria-label', expanded.querySelector('h2').textContent);
  for (let node = expanded; node && node !== $('#app'); node = node.parentElement) {
    for (const sibling of node.parentElement.children) if (sibling !== node && !sibling.inert) {
      sibling.inert = true;
      expandedSiblings.push(sibling);
    }
  }
  $('#expandBackdrop').classList.remove('hidden');
  document.body.classList.add('panel-expanded');
  expanded.querySelector('[data-close-expand]').focus();
});
$$('[data-close-expand]').forEach(button => button.addEventListener('click', closeExpanded));
$('#expandBackdrop').addEventListener('click', closeExpanded);

const mobileMode = matchMedia('(max-width: 800px)');
function setSidebar(open, mobileOnly = false) {
  const app = $('#app');
  if (mobileMode.matches) app.classList.toggle('mobile-sidebar', open);
  else if (!mobileOnly) {
    app.classList.toggle('sidebar-collapsed', !open);
    localStorage.setItem('sensormon-sidebar-collapsed', String(!open));
  }
  $('#sidebarToggle').setAttribute('aria-expanded', String(mobileMode.matches ?
    app.classList.contains('mobile-sidebar') : !app.classList.contains('sidebar-collapsed')));
}
$('#sidebarToggle').addEventListener('click', () => setSidebar($('#sidebarToggle').getAttribute('aria-expanded') !== 'true'));
mobileMode.addEventListener('change', () => setSidebar(false, true));
$('#app').classList.toggle('sidebar-collapsed', localStorage.getItem('sensormon-sidebar-collapsed') === 'true');
setSidebar(false, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && expanded) closeExpanded();
  else if (event.key === 'Escape' && $('#app').classList.contains('mobile-sidebar')) setSidebar(false, true);
  if (event.key === 'Tab' && expanded) {
    const controls = [...expanded.querySelectorAll('button, a[href], select, textarea, input')]
      .filter(node => !node.disabled && node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
  if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && state.user && state.page === 'main'
      && !expanded && !$('#settingsDialog').open) {
    event.preventDefault();
    $('#search').focus();
  }
});
$$('[data-page]').forEach(button => button.addEventListener('click', () => {
  setSidebar(false, true);
  setPage(button.dataset.page);
}));
$('[data-mobile-page]').addEventListener('click', () => setPage(state.page === 'main' ? 'bank' : 'main'));
$('#mobileBank').addEventListener('change', event => loadBank(Number(event.target.value)));
$('#search').addEventListener('input', renderRoster);
$('#globalMetric').addEventListener('change', renderRoster);
$('#mapScope').addEventListener('change', () => {
  bankMap.reset();
  if ($('#mapScope').value === 'all') refreshNetworkMap();
  renderMaps();
});

const settingsDialog = $('#settingsDialog');
const localServerSettings = () => readLocal('sensormon-server-reference');
async function loadSettings() {
  const session = state.authVersion;
  try {
    const config = await api('/api/workspace/settings');
    if (session !== state.authVersion) return;
    state.clockZone = config.clockZone;
    state.settings = state.user.role ? config.settings : {...config.settings, ...localServerSettings()};
  } catch (error) {
    if (session === state.authVersion) toast(error.message);
  }
}
function settingsInputs() {
  $('#themeSetting').value = prefs.theme;
  $('#fontSetting').value = prefs.font;
  $('#languageSetting').value = prefs.language;
  $('#clockSetting').value = prefs.clock;
  $('#serverLat').value = state.settings.latitude ?? '';
  $('#serverLon').value = state.settings.longitude ?? '';
  $('#serverZone').value = zone();
  $('#serverSettings').disabled = !!state.user?.role && !admin();
  $('#serverSettingsHint').textContent = t(admin() ? 'sharedSettings' : state.user?.role ? 'readOnlySettings' : 'localSettings');
}
async function openSettings() {
  setSidebar(false, true);
  settingsInputs();
  $('#settingsStatus').textContent = '';
  $('#commandBank').value = state.bankId ?? 1;
  settingsDialog.showModal();
}
const timeZones = new Set([state.clockZone, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])]);
$('#timeZones').replaceChildren(...[...timeZones].map(value => new Option(value)));
$('#settingsButton').addEventListener('click', openSettings);
$('[data-mobile-settings]').addEventListener('click', openSettings);
$('#closeSettings').addEventListener('click', () => settingsDialog.close());
$('#settingsForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  const feedback = $('#settingsStatus');
  button.disabled = true;
  feedback.textContent = '';
  try {
    if (!$('#serverSettings').disabled) {
      const latitude = $('#serverLat').value === '' ? null : $('#serverLat').valueAsNumber;
      const longitude = $('#serverLon').value === '' ? null : $('#serverLon').valueAsNumber;
      const timeZone = $('#serverZone').value.trim();
      if ((latitude === null) !== (longitude === null)) throw new Error(t('invalidCoordinates'));
      try { new Intl.DateTimeFormat('en', {timeZone}); }
      catch { throw new Error(t('invalidTimeZone')); }
      const settings = {latitude, longitude, timeZone};
      const referenceChanged = latitude !== (state.settings.latitude ?? null) ||
        longitude !== (state.settings.longitude ?? null) || timeZone !== zone();
      if (referenceChanged) {
        if (admin()) state.settings = await api('/api/workspace/settings', settings);
        else {
          localStorage.setItem('sensormon-server-reference', JSON.stringify(settings));
          state.settings = settings;
        }
      }
    }
    prefs = {theme: $('#themeSetting').value, font: $('#fontSetting').value,
      language: $('#languageSetting').value, clock: $('#clockSetting').value};
    localStorage.setItem('sensormon-display', JSON.stringify(prefs));
    applyPreferences();
    settingsInputs();
    renderBanks();
    renderBankContent();
    sensorChart.draw();
    bankChart.draw();
    commentPanels.forEach(renderComments);
    feedback.textContent = t('saved');
  } catch (error) { feedback.textContent = error.message; }
  finally { button.disabled = false; }
});
$$('.theme-toggle').forEach(button => button.addEventListener('click', () => {
  prefs.theme = document.body.classList.contains('light') ? 'dark' : 'light';
  localStorage.setItem('sensormon-display', JSON.stringify(prefs));
  applyPreferences();
}));
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  if (prefs.theme === 'system') applyPreferences();
});

async function exportData(type) {
  const all = $('#exportScope').value === 'all';
  const csv = type === 'csv';
  try {
    const banks = all ? state.banks : [bank()].filter(Boolean);
    const groups = await Promise.all(banks.map(owner => api('/api/banks/' + owner.id + '/modules')));
    const headers = [t('bank'), t('sensorNumber'), t('modules'), t('status'), t('lastSample'),
      ...Object.keys(metrics).map(metric => t(metric) + ' (' + unit(metric) + ')')];
    if (all) headers.unshift('Bank ID');
    const rows = groups.flatMap((modules, index) => {
      const owner = banks[index];
      return modules.map(item => {
        const status = statusKey(item, owner);
        const values = [owner.name, item.number, item.name, t(status), item.recordedAt,
          ...Object.keys(metrics).map(metric => item[metric] ?? '—')];
        if (status === 'disabled') values.fill('-', 4);
        return all ? [owner.id, ...values] : values;
      });
    });
    const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
    const content = [headers, ...rows].map(row => csv ? row.map(quote).join(',') : row.join('  |  ')).join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], {type: csv ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8'}));
    link.download = (all ? 'sensormon-all-banks' : 'sensormon-bank-' + pad(banks[0]?.id ?? 0)) + '.' + type;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    toast(t('exported', rows.length, type.toUpperCase()));
  } catch (error) { toast(error.message); }
}
$('#exportCsv').addEventListener('click', () => exportData('csv'));
$('#exportText').addEventListener('click', () => exportData('txt'));

function onAction(id, action) {
  const button = $('#' + id);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await action(); }
    catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
}
async function queueCommand(kind, bankId, moduleNumber = null, destination = null) {
  if (!admin()) return;
  const sensorTarget = moduleNumber !== null;
  let command = sensorTarget ? kind + '[' + moduleNumber + '] FROM BANK[' + bankId + ']' : kind + '[' + bankId + ']';
  if (destination !== null) command += ' TO BANK[' + destination + ']';
  await api('/api/admin/commands', {targetType: sensorTarget ? 'sensor' : 'bank', bankId, moduleNumber, command});
  toast(t('queued'));
}
onAction('syncBank', async () => {
  state.network = null;
  const refreshed = await loadBank();
  if (state.page === 'bank') await loadComments(commentPanels[1]);
  if (refreshed) toast(t('synced'));
});
onAction('resetBank', async () => {
  if (bank() && confirm(t('confirmReset'))) await queueCommand('RESET BANK', state.bankId);
});
onAction('toggleBank', async () => {
  if (!admin() || !bank()) return;
  await api('/api/admin/banks/' + bank().id + '/active?active=' + !enabled(bank()), {});
  state.network = null;
  await loadBank();
});
onAction('toggleModule', async () => {
  const item = sensor();
  if (!admin() || !item) return;
  await api('/api/admin/banks/' + item.bankId + '/modules/' + item.number + '/active?active=' + !enabled(item), {});
  state.network = null;
  await loadBank();
});
onAction('addBank', async () => {
  const item = await api('/api/admin/banks', {});
  state.network = null;
  await loadBank(item.id);
  $('#commandBank').value = item.id;
});
$('#bankInstructions').addEventListener('click', () => $('#sensorCsvHelp').classList.toggle('hidden'));
$('#enrollForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  const file = $('#sensorCsv').files[0];
  if (!file) return;
  button.disabled = true;
  try {
    const result = await api('/api/admin/sensors/import', await file.text(), 'text/csv');
    toast(t('imported', result.sensorsImported));
    $('#sensorCsv').value = '';
    await loadBank();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});
$('#commandType').addEventListener('change', () => {
  const kind = $('#commandType').value;
  const sensorTarget = kind.endsWith('SENSOR');
  const move = kind === 'MOVE SENSOR';
  $('#commandSensorLabel').classList.toggle('hidden', !sensorTarget);
  $('#destinationLabel').classList.toggle('hidden', !move);
  $('#commandSensor').required = sensorTarget;
  $('#commandSensor').disabled = !sensorTarget;
  $('#destinationBank').required = move;
  $('#destinationBank').disabled = !move;
});
$('#commandType').dispatchEvent(new Event('change'));
$('#commandForm').addEventListener('submit', async event => {
  event.preventDefault();
  const kind = $('#commandType').value;
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    await queueCommand(kind, $('#commandBank').valueAsNumber, kind.endsWith('SENSOR') ? $('#commandSensor').valueAsNumber : null,
      kind === 'MOVE SENSOR' ? $('#destinationBank').valueAsNumber : null);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});
async function loadUsers() {
  const [accounts, sessions] = await Promise.all([api('/api/admin/users'), api('/api/admin/sessions')]);
  const active = new Set(sessions.map(session => session.email));
  $('#adminUserList').replaceChildren(...accounts.map(account => {
    const row = element('div', 'admin-user-row');
    row.append(element('strong', '', account.email), element('small', '', account.role + (active.has(account.email) ? ' · ' + t('online') : '')));
    if (account.email === state.user.email) return row;
    const endpoint = '/api/admin/users/' + encodeURIComponent(account.email);
    function control(label, path) {
      const button = element('button', 'secondary-button', t(label));
      button.type = 'button';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try { await api(endpoint + path, {}); await loadUsers(); }
        catch (error) { toast(error.message); }
        finally { button.disabled = false; }
      });
      return button;
    }
    if (active.has(account.email)) row.append(control('disconnect', '/disconnect'));
    row.append(control(account.active ? 'ban' : 'unban', '/ban?banned=' + account.active));
    return row;
  }));
}
onAction('refreshUsers', loadUsers);

let otpEmail;
function resetLoginForms() {
  otpEmail = null;
  $('#loginForm').classList.remove('hidden');
  $('#otpForm').classList.add('hidden');
  $('#password').value = $('#otpCode').value = '';
  $('#loginError').textContent = $('#otpError').textContent = '';
}
function showLogin() {
  closeExpanded();
  if (settingsDialog.open) settingsDialog.close();
  state.authVersion++;
  state.bankVersion++;
  state.chartVersion++;
  Object.assign(state, {user: null, banks: [], bankId: null, sensorId: null, modules: [], network: null, settings: {}});
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  resetLoginForms();
  updateCommentsTarget();
}
async function showApp(user) {
  state.authVersion++;
  const version = state.authVersion;
  state.user = user;
  await loadSettings();
  if (version !== state.authVersion) return;
  $('#profileEmail').textContent = user.email;
  $('#adminSettings').classList.toggle('hidden', !admin());
  $$('.admin-only').forEach(button => button.classList.toggle('hidden', !admin()));
  $('#adminUserList').replaceChildren();
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#search').value = '';
  applyPreferences();
  setPage('main', false);
  await loadBank();
}
$('#loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  $('#loginError').textContent = '';
  try {
    const email = $('#email').value;
    const result = await api('/api/login', {email, password: $('#password').value});
    if (result.challengeRequired) {
      otpEmail = result.email || email;
      $('#password').value = '';
      $('#loginForm').classList.add('hidden');
      $('#otpForm').classList.remove('hidden');
      $('#otpCode').focus();
    } else await showApp(result);
  } catch (error) { $('#loginError').textContent = error.message; }
  finally { button.disabled = false; }
});
$('#cancelOtp').addEventListener('click', () => { resetLoginForms(); $('#email').focus(); });
$('#otpForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  $('#otpError').textContent = '';
  try { await showApp(await api('/api/login/verify', {email: otpEmail, code: $('#otpCode').value})); }
  catch (error) { $('#otpError').textContent = error.message; }
  finally { button.disabled = false; }
});
onAction('logout', async () => { await api('/api/logout', {}); showLogin(); $('#email').focus(); });

applyPreferences();
api('/api/session').then(session => session.authenticated ? showApp(session) : showLogin()).catch(showLogin);
setInterval(() => {
  if (state.user && !document.hidden) {
    loadBank(state.bankId, null, true);
    for (const panel of commentPanels) if (panel.page === state.page) loadComments(panel);
  }
}, 15000);
