/* Display the supplied modules over OpenStreetMap raster tiles. */
const sensorMap = (() => {
  const canvas = document.querySelector('#mapCanvas');
  const tiles = document.querySelector('#mapTiles');
  const markers = document.querySelector('#mapMarkers');
  const empty = document.querySelector('#mapEmpty');
  const zoomLevel = document.querySelector('#mapZoomLevel');
  const zoomIn = document.querySelector('#mapZoomIn');
  const zoomOut = document.querySelector('#mapZoomOut');
  const fitButton = document.querySelector('#mapFit');
  const tileNotice = document.createElement('span');
  canvas.querySelector('.map-attribution').prepend(tileNotice);

  const tileSize = 256;
  const minZoom = 3;
  const maxZoom = 19;
  const tileCache = new Map();
  const markerCache = new Map();
  let located = [];
  let selectedId = null;
  let onSelect;
  let center;
  let zoom = 13;
  let drag;
  let nextFrame = 0;

  const wrap = (value, period) => ((value % period) + period) % period;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const hasLocation = module => Number.isFinite(module.latitude) && Math.abs(module.latitude) <= 90
    && Number.isFinite(module.longitude) && Math.abs(module.longitude) <= 180;

  // Normalized Web Mercator coordinates remain stable across zoom levels.
  function project(module) {
    const latitude = clamp(module.latitude, -85.05112878, 85.05112878) * Math.PI / 180;
    return {
      x: wrap((module.longitude + 180) / 360, 1),
      y: clamp((1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2, 0, 1)
    };
  }

  function fit() {
    if (!located.length) return;
    const points = located.map(project);
    // Fitting the shortest longitude arc also handles modules across the date line.
    const xs = points.map(p => p.x).sort((a, b) => a - b);
    let largestGap = xs[0] + 1 - xs[xs.length - 1];
    let start = xs[0];
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] - xs[i - 1] > largestGap) {
        largestGap = xs[i] - xs[i - 1];
        start = xs[i];
      }
    }
    let top = 1;
    let bottom = 0;
    for (const point of points) {
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    }
    const spanX = clamp(1 - largestGap, 0, 1);
    center = { x: wrap(start + spanX / 2, 1), y: (top + bottom) / 2 };
    const width = Math.max(1, canvas.clientWidth - 64);
    const height = Math.max(1, canvas.clientHeight - 64);
    const scale = Math.min(width / Math.max(spanX, 0.000001), height / Math.max(bottom - top, 0.000001));
    zoom = clamp(Math.floor(Math.log2(scale / tileSize)), minZoom, 18);
    draw();
  }

  function updateTileNotice() {
    const missing = Array.from(tileCache.values()).some(tile => tile.dataset.failed === 'true');
    tileNotice.textContent = missing ? 'Map tiles unavailable · ' : '';
  }

  function drawTiles(left, top, width, height, count) {
    const visible = new Set();
    for (let ty = Math.max(0, Math.floor(top / tileSize)); ty <= Math.min(count - 1, Math.floor((top + height) / tileSize)); ty++) {
      for (let tx = Math.floor(left / tileSize); tx <= Math.floor((left + width) / tileSize); tx++) {
        const key = [zoom, tx, ty].join('/');
        visible.add(key);
        let tile = tileCache.get(key);
        if (!tile) {
          tile = document.createElement('img');
          tile.alt = '';
          tile.draggable = false;
          tile.width = tile.height = tileSize;
          tile.addEventListener('error', () => {
            tile.dataset.failed = 'true';
            tile.style.visibility = 'hidden';
            updateTileNotice();
          }, { once: true });
          tileCache.set(key, tile);
          tile.src = `https://tile.openstreetmap.org/${zoom}/${wrap(tx, count)}/${ty}.png`;
          tiles.append(tile);
        }
        tile.style.left = `${tx * tileSize - left}px`;
        tile.style.top = `${ty * tileSize - top}px`;
      }
    }
    for (const [key, tile] of tileCache) {
      if (!visible.has(key)) {
        tile.remove();
        tileCache.delete(key);
      }
    }
    updateTileNotice();
  }

  function drawMarkers(width, height, worldSize) {
    const visible = new Set();
    for (const module of located) {
      const point = project(module);
      const x = width / 2 + (wrap(point.x - center.x + 0.5, 1) - 0.5) * worldSize;
      const y = height / 2 + (point.y - center.y) * worldSize;
      if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue;

      visible.add(module.id);
      let marker = markerCache.get(module.id);
      if (!marker) {
        marker = document.createElement('button');
        marker.type = 'button';
        marker.dataset.id = String(module.id);
        markers.append(marker);
        markerCache.set(module.id, marker);
      }
      marker.className = 'map-marker';
      marker.classList.toggle('offline', module.status === 'offline');
      marker.classList.toggle('selected', selectedId === module.id);
      marker.setAttribute('aria-pressed', String(selectedId === module.id));
      marker.title = `${module.name} · Bank ${module.bankId} · ${module.status}`;
      marker.setAttribute('aria-label', marker.title);
      marker.textContent = String(module.number).padStart(2, '0');
      marker.style.left = `${x}px`;
      marker.style.top = `${y}px`;
    }
    for (const [id, marker] of markerCache) {
      if (!visible.has(id)) {
        marker.remove();
        markerCache.delete(id);
      }
    }
  }

  function draw() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (!located.length) {
      markers.replaceChildren();
      tiles.replaceChildren();
      markerCache.clear();
      tileCache.clear();
      tileNotice.textContent = '';
      return;
    }
    if (!center) {
      fit();
      return;
    }
    const count = 2 ** zoom;
    const worldSize = tileSize * count;
    drawTiles(center.x * worldSize - width / 2, center.y * worldSize - height / 2, width, height, count);
    drawMarkers(width, height, worldSize);
    zoomLevel.textContent = String(zoom);
    zoomIn.disabled = zoom >= maxZoom;
    zoomOut.disabled = zoom <= minZoom;
  }

  function render(modules, activeId, title, handleSelect) {
    located = modules.filter(hasLocation);
    selectedId = activeId;
    onSelect = handleSelect;
    document.querySelector('#mapBankTitle').textContent = title;
    document.querySelector('#mapLocationCount').textContent = `${located.length} of ${modules.length} modules located`;
    empty.classList.toggle('hidden', located.length > 0);
    zoomLevel.textContent = located.length ? String(zoom) : '—';
    fitButton.disabled = zoomIn.disabled = zoomOut.disabled = !located.length;
    draw();
  }

  function reset() {
    center = null;
    zoom = 13;
    drag = null;
    canvas.classList.remove('dragging');
  }

  function redrawSoon() {
    if (nextFrame) return;
    nextFrame = requestAnimationFrame(() => { nextFrame = 0; draw(); });
  }

  fitButton.addEventListener('click', fit);
  zoomIn.addEventListener('click', () => { zoom = Math.min(maxZoom, zoom + 1); draw(); });
  zoomOut.addEventListener('click', () => { zoom = Math.max(minZoom, zoom - 1); draw(); });
  markers.addEventListener('click', event => {
    const marker = event.target.closest('.map-marker');
    if (!marker) return;
    const module = located.find(item => String(item.id) === marker.dataset.id);
    if (module) onSelect(module);
  });
  canvas.addEventListener('pointerdown', event => {
    if (!located.length || !center || !event.isPrimary || event.button !== 0 || event.target.closest('button, a')) return;
    drag = { startX: event.clientX, startY: event.clientY, center, pointerId: event.pointerId };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const size = tileSize * 2 ** zoom;
    center = {
      x: wrap(drag.center.x - (event.clientX - drag.startX) / size, 1),
      y: clamp(drag.center.y - (event.clientY - drag.startY) / size, 0, 1)
    };
    redrawSoon();
  });
  canvas.addEventListener('lostpointercapture', () => { drag = null; canvas.classList.remove('dragging'); });
  new ResizeObserver(redrawSoon).observe(canvas);
  return { render, reset, fit };
})();

