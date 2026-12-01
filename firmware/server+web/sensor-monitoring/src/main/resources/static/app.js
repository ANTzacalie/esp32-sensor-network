const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const pad = number => String(number).padStart(2, '0');
const format = (number, digits = 1) => Number.isFinite(number) ? number.toFixed(digits) : '—';
const periods = {24: '24 hours', 168: '7 days', 720: '30 days'};
const metrics = {
  temperature: {label: 'Temperature', unit: '°C', digits: 1},
  pressure: {label: 'Pressure', unit: 'hPa', digits: 1},
  humidity: {label: 'Humidity', unit: '%', digits: 1},
  light: {label: 'Light level', unit: 'lux', digits: 0}
};
const state = {
  signedIn: false, banks: [], bankId: null, modules: [], selected: null,
  networkModules: null, view: 'grid', scope: 'bank', hours: 24, metric: 'temperature',
  history: [], historyMessage: '', bankRequest: 0, historyRequest: 0, mapRequest: 0
};

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

async function api(url, body) {
  const response = await fetch(url, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  });
  if (!response.ok) {
    if (response.status === 401 && state.signedIn) showLogin();
    const fallback = response.status === 401 ? 'Please check your email and password.' : `Request failed (HTTP ${response.status}).`;
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.message || fallback);
  }
  return response.json();
}

let toastTimer;
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
}

function setSync(text, status) {
  $('#syncState').textContent = text;
  $('#syncState').dataset.status = status;
}

function applyTheme(light) {
  document.body.classList.toggle('light', light);
  document.querySelector('meta[name="theme-color"]').content = light ? '#f1f5f2' : '#101a22';
  for (const button of $$('.theme-toggle')) {
    const action = light ? 'Use dark theme' : 'Use light theme';
    button.setAttribute('aria-label', action);
    button.title = action;
  }
}

function showLogin() {
  state.signedIn = false;
  state.bankRequest++;
  state.historyRequest++;
  state.mapRequest++;
  state.bankId = null;
  state.modules = [];
  state.networkModules = null;
  state.selected = null;
  state.history = [];
  $('#app').classList.add('hidden');
  $('#detailSection').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#password').value = '';
}

async function showApp(email) {
  state.signedIn = true;
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#profileEmail').textContent = email;
  const now = new Date();
  $('#weekday').textContent = now.toLocaleDateString(undefined, {weekday: 'long'});
  $('#today').textContent = now.toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});
  $('#search').value = '';
  await loadBanks();
}

async function loadBanks() {
  const version = ++state.bankRequest;
  setSync('Connecting', 'loading');
  try {
    const banks = await api('/api/banks');
    if (version !== state.bankRequest) return;
    state.banks = banks;
    $('.bank-count').textContent = banks.length;
    const buttons = banks.map(bank => {
      const button = element('button', 'bank-button');
      button.dataset.id = bank.id;
      button.append(element('span', 'bank-square', pad(bank.id)), document.createTextNode(bank.name));
      button.addEventListener('click', () => loadBank(bank.id));
      return button;
    });
    $('#bankNav').replaceChildren(...buttons);
    $('#mobileBank').replaceChildren(...banks.map(bank => new Option(bank.name, bank.id)));
    if (banks.length) await loadBank(banks[0].id);
    else {
      renderSummary();
      renderModules();
      setSync('No banks', 'ok');
    }
  } catch (error) {
    if (version === state.bankRequest) { setSync('Retrying', 'error'); toast(error.message); }
  }
}

async function loadBank(id, requestedModule = null) {
  const version = ++state.bankRequest;
  const changed = state.bankId !== id;
  state.bankId = id;
  const bank = state.banks.find(item => item.id === id);
  $('#crumbBank').textContent = bank.name;
  $('#mobileBank').value = String(id);
  for (const button of $$('.bank-button')) {
    const current = Number(button.dataset.id) === id;
    button.classList.toggle('active', current);
    if (current) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  if (changed) {
    state.selected = null;
    state.modules = [];
    state.historyRequest++;
    $('#detailSection').classList.add('hidden');
    if (state.scope === 'bank') sensorMap.reset();
    renderSummary();
    renderModules();
    $('#emptyState').textContent = 'Loading modules…';
    setSync('Loading', 'loading');
  }
  try {
    const modules = await api(`/api/banks/${id}/modules`);
    if (version !== state.bankRequest) return;
    state.modules = modules;
    renderSummary();
    const pick = modules.find(m => m.id === (requestedModule ?? state.selected?.id)) || modules[0];
    if (pick) selectModule(pick);
    else { state.selected = null; $('#detailSection').classList.add('hidden'); }
    renderModules();
    setSync('Live', 'ok');
    if (state.view === 'map' && state.scope === 'all') refreshNetworkMap();
  } catch (error) {
    if (version !== state.bankRequest) return;
    setSync('Retrying', 'error');
    if (changed) $('#emptyState').textContent = 'Could not load this bank. Retrying…';
    toast(error.message);
  }
}

function renderSummary() {
  const modules = state.modules;
  const temps = modules.map(m => m.temperature).filter(Number.isFinite);
  const movement = modules.map(m => m.movement).filter(Number.isFinite);
  $('#totalModules').textContent = modules.length;
  $('#onlineModules').textContent = modules.filter(m => m.status === 'online').length;
  $('#avgTemp').textContent = temps.length ? format(temps.reduce((a, b) => a + b, 0) / temps.length) + ' °C' : '—';
  $('#movementCount').textContent = movement.length ? movement.reduce((a, b) => a + b, 0) : '—';
  $('#moduleCount').textContent = modules.length;
  $('#exportCsv').disabled = $('#exportText').disabled = !modules.length;
}

function matchesSearch(module) {
  const query = $('#search').value.trim().toLowerCase();
  return module.name.toLowerCase().includes(query) || String(module.number).includes(query);
}

async function refreshNetworkMap() {
  const version = ++state.mapRequest;
  try {
    const byBank = await Promise.all(state.banks.map(b => api(`/api/banks/${b.id}/modules`)));
    if (version !== state.mapRequest) return;
    state.networkModules = byBank.flat();
    if (state.view === 'map' && state.scope === 'all') renderModules();
  } catch (error) {
    if (version === state.mapRequest && state.signedIn) {
      $('#mapLocationCount').textContent = 'Network map could not refresh';
      toast(error.message);
    }
  }
}

function renderModules() {
  const mapMode = state.view === 'map';
  const filtered = state.modules.filter(matchesSearch);
  $('#mapView').classList.toggle('hidden', !mapMode);
  $('#moduleGrid').classList.toggle('hidden', mapMode || !filtered.length);
  $('#emptyState').classList.toggle('hidden', mapMode || !!filtered.length);
  $('#emptyState').textContent = state.modules.length ? 'No modules match your search.' : 'No modules in this bank.';
  if (mapMode) {
    const all = state.scope === 'all';
    const modules = all ? (state.networkModules || []) : state.modules;
    const title = all ? 'All sensor banks' : $('#crumbBank').textContent;
    sensorMap.render(modules.filter(matchesSearch), state.selected?.id, title, pickModule);
    if (all && !state.networkModules) $('#mapLocationCount').textContent = 'Loading banks…';
    return;
  }
  $('#moduleGrid').classList.toggle('list-view', state.view === 'list');
  const focused = document.activeElement?.closest('.module-card')?.dataset.id;
  const cards = filtered.map(module => {
    const card = element('button', 'module-card');
    card.dataset.id = module.id;
    card.classList.toggle('offline', module.status === 'offline');
    card.classList.toggle('selected', module.id === state.selected?.id);
    card.setAttribute('aria-pressed', String(module.id === state.selected?.id));
    const top = element('span', 'module-top');
    top.append(element('span', 'module-id', module.name), element('span', 'module-status', module.status === 'online' ? 'Online' : 'Offline'));
    const bottom = element('span', 'module-bottom');
    const reading = element('span', 'module-reading', format(module.temperature) + ' ');
    reading.append(element('small', '', '°C'));
    const arrow = element('span', 'module-arrow', '↗');
    arrow.setAttribute('aria-hidden', 'true');
    bottom.append(reading, arrow);
    card.append(top, bottom);
    card.addEventListener('click', () => pickModule(module));
    return card;
  });
  $('#moduleGrid').replaceChildren(...cards);
  if (focused) cards.find(card => card.dataset.id === focused)?.focus({preventScroll: true});
}

async function pickModule(module) {
  if (module.bankId !== state.bankId) await loadBank(module.bankId, module.id);
  else { selectModule(module); renderModules(); }
  if (state.selected?.id === module.id) {
    $('#detailSection').focus({preventScroll: true});
    $('#detailSection').scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
  }
}

function selectModule(module) {
  const changed = state.selected?.id !== module.id;
  state.selected = module;
  $('#detailSection').classList.remove('hidden');
  $('#detailName').textContent = module.name;
  $('#detailNumber').textContent = pad(module.number);
  $('#detailBank').textContent = 'Bank ' + pad(module.bankId);
  $('#detailStatus').textContent = module.status === 'online' ? 'Online' : 'Offline';
  $('#detailStatus').classList.toggle('offline', module.status === 'offline');
  for (const [id, field, unit, digits] of [
    ['Temp', 'temperature', '°C', 1], ['Pressure', 'pressure', 'hPa', 1], ['Humidity', 'humidity', '%', 1],
    ['Movement', 'movement', 'events', 0], ['Light', 'light', 'lux', 0]
  ]) {
    $('#reading' + id).textContent = format(module[field], digits) + ' ' + unit;
  }
  $('#lastSync').textContent = module.recordedAt ? module.recordedAt.replace('T', ' ').slice(0, 19) : 'No sample';
  loadHistory(changed);
}

async function loadHistory(clear) {
  const version = ++state.historyRequest;
  if (clear) { state.history = []; state.historyMessage = 'Loading history…'; drawChart(); }
  try {
    const points = await api(`/api/modules/${state.selected.id}/history?hours=${state.hours}`);
    if (version !== state.historyRequest) return;
    state.history = points;
    state.historyMessage = '';
  } catch (error) {
    if (version !== state.historyRequest) return;
    state.history = [];
    state.historyMessage = 'Could not load history.';
    toast(error.message);
  }
  drawChart();
}

// Each horizontal pixel keeps its low and high sample in timestamp order to preserve narrow peaks.
function chartSeries(points, start, span, low, high) {
  const width = 760, height = 210;
  const path = [];
  let bucket = -1, min, max;
  const xy = point => {
    const x = span ? (point.time - start) / span * width : width / 2;
    return [x, height * (1 - (point.value - low) / (high - low))];
  };
  function add(point) {
    const [x, y] = xy(point);
    path.push((path.length ? 'L' : 'M') + x.toFixed(2) + ',' + y.toFixed(2));
  }
  function flush() {
    if (!min) return;
    if (min.index <= max.index) { add(min); if (min !== max) add(max); }
    else { add(max); add(min); }
  }
  for (const point of points) {
    const column = Math.floor(xy(point)[0]);
    if (column !== bucket) { flush(); bucket = column; min = max = point; }
    else {
      if (point.value < min.value) min = point;
      if (point.value > max.value) max = point;
    }
  }
  flush();
  if (points.length > 1) add(points.at(-1));
  return {line: path.join(' '), last: xy(points.at(-1))};
}

function drawChart() {
  const metric = metrics[state.metric];
  const points = [];
  let min = Infinity, max = -Infinity;
  for (const reading of state.history) {
    const value = reading[state.metric];
    // Timestamps in the API are server wall time. Use UTC for arithmetic and labels to preserve them across browser time zones.
    const time = Date.parse(reading.recordedAt + 'Z');
    if (!Number.isFinite(value) || !Number.isFinite(time)) continue;
    points.push({time, value, index: points.length});
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  $('.chart-metric-label').textContent = metric.label;
  $('#chartUnit').textContent = metric.unit;
  $('#chartValue').textContent = format(points.at(-1)?.value, metric.digits);
  $('#detailPeriod').textContent = `${points.length.toLocaleString()} samples in the last ${periods[state.hours]}`;
  $('#chart').setAttribute('aria-label', metric.label + ' over the last ' + periods[state.hours]);
  const placeholder = state.historyMessage || 'No samples in this period.';
  $('#chartEmpty').classList.toggle('hidden', !!points.length);
  $('#chartEmpty').textContent = points.length ? '' : placeholder;
  $('#chartTrend').textContent = '';
  $('#chartPoints').replaceChildren();
  $('#gridLines').replaceChildren();
  $('#yLabels').replaceChildren();
  $('#xLabels').replaceChildren();
  $('#chartLine').setAttribute('d', '');
  $('#chartArea').setAttribute('d', '');
  if (!points.length) return;
  const padding = (max - min || 1) * 0.15;
  const low = min - padding, high = max + padding;
  const first = points[0], last = points.at(-1), span = last.time - first.time;
  if (points.length > 1) {
    const delta = last.value - first.value;
    $('#chartTrend').textContent = (delta > 0 ? '+' : '') + format(delta, metric.digits) + ' ' + metric.unit;
    $('#chartTrend').classList.toggle('falling', delta < 0);
  }
  const plot = chartSeries(points, first.time, span, low, high);
  $('#chartLine').setAttribute('d', plot.line);
  if (span) $('#chartArea').setAttribute('d', plot.line + ' L760,210 L0,210 Z');
  function svgNode(tag, attrs, parent) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    parent.append(node);
  }
  svgNode('circle', {cx: plot.last[0], cy: plot.last[1], r: 3, class: 'chart-dot'}, $('#chartPoints'));
  const axisFormat = new Intl.DateTimeFormat(undefined, span > 86400000
    ? {month: 'short', day: 'numeric', timeZone: 'UTC'} : {hour: '2-digit', minute: '2-digit', timeZone: 'UTC'});
  for (let i = 0; i < 3; i++) {
    svgNode('line', {class: 'chart-grid-line', x1: 0, x2: 760, y1: i * 105, y2: i * 105}, $('#gridLines'));
    $('#yLabels').append(element('span', '', format(high - (high - low) * i / 2, metric.digits)));
    $('#xLabels').append(element('span', '', span || i === 1 ? axisFormat.format(first.time + span * i / 2) : ''));
  }
}

function exportData(type) {
  const headers = ['Bank', 'Module', 'Status', 'Recorded at', 'Temperature °C', 'Pressure hPa', 'Humidity %', 'Movement events', 'Light lux'];
  const bank = state.banks.find(b => b.id === state.bankId);
  const rows = state.modules.map(m => [bank.name, m.name, m.status, m.recordedAt, m.temperature, m.pressure, m.humidity, m.movement, m.light]);
  const csv = type === 'csv';
  const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  const content = [headers, ...rows].map(row => csv ? row.map(quote).join(',') : row.join('  |  ')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], {type: csv ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8'}));
  link.download = `sensor-bank-${pad(bank.id)}.${type}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast(`Exported ${rows.length} modules as ${type.toUpperCase()}.`);
}

$('#loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  $('#loginError').textContent = '';
  try {
    const result = await api('/api/login', {email: $('#email').value, password: $('#password').value});
    await showApp(result.email);
  } catch (error) { $('#loginError').textContent = error.message; }
  finally { button.disabled = false; }
});
async function logout() {
  try { await api('/api/logout', {}); showLogin(); $('#email').focus(); }
  catch (error) { toast(error.message); }
}
$('#logout').addEventListener('click', logout);
$('#mobileLogout').addEventListener('click', logout);
$('#mobileBank').addEventListener('change', event => loadBank(Number(event.target.value)));
for (const button of $$('.theme-toggle')) button.addEventListener('click', () => {
  const light = !document.body.classList.contains('light');
  applyTheme(light);
  localStorage.setItem('sensormon-theme', light ? 'light' : 'dark');
});
$('#search').addEventListener('input', renderModules);
$('#searchShortcut').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
document.addEventListener('keydown', event => {
  if (state.signedIn && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('#search').focus();
  }
});
for (const button of $$('.view-button')) button.addEventListener('click', () => {
  state.view = button.dataset.view;
  for (const option of $$('.view-button')) {
    option.classList.toggle('active', option === button);
    option.setAttribute('aria-pressed', String(option === button));
  }
  renderModules();
  if (state.view === 'map' && state.scope === 'all') refreshNetworkMap();
});
$('#mapScope').addEventListener('change', event => {
  state.scope = event.target.value;
  sensorMap.reset();
  renderModules();
  if (state.scope === 'all') refreshNetworkMap();
});
$('#metricSelect').addEventListener('change', event => { state.metric = event.target.value; drawChart(); });
for (const button of $$('.chart-period button')) button.addEventListener('click', () => {
  state.hours = Number(button.dataset.hours);
  for (const option of $$('.chart-period button')) option.setAttribute('aria-pressed', String(option === button));
  loadHistory(true);
});
$('#exportCsv').addEventListener('click', () => exportData('csv'));
$('#exportText').addEventListener('click', () => exportData('txt'));
$('#helpButton').addEventListener('click', () => toast('Select a bank and module to inspect readings. The dashboard refreshes every 15 seconds.'));

const savedTheme = localStorage.getItem('sensormon-theme');
applyTheme(savedTheme ? savedTheme === 'light' : matchMedia('(prefers-color-scheme: light)').matches);
api('/api/session').then(session => session.authenticated ? showApp(session.email) : showLogin()).catch(showLogin);
setInterval(() => {
  if (!state.signedIn || document.hidden) return;
  if (state.bankId === null) loadBanks();
  else loadBank(state.bankId);
}, 15000);
