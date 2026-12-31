const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyEOp45MLV8TX8EvBkwDJ0EW1nLhGESWqJeCxBj9GaMiqhGIwatLUYDew6NGbt2WhLXCw/exec";

// Fragmento de canción / intro para alerta de pedido nuevo en kiosko
const ALERT_AUDIO_SRC = "./assets/pedido-intro.mp3";
const ALERT_MAX_SECONDS = 8; // 0 para reproducir el archivo completo

const DEFAULT_MENU = [
  { id: '1', nombre: 'Perro Clásico', categoria: 'Perros', precio: 2.00, moneda: 'USD' },
  { id: '2', nombre: 'Perro Especial', categoria: 'Perros', precio: 3.50, moneda: 'USD' },
  { id: '3', nombre: 'Hamburguesa Res', categoria: 'Hamburguesas', precio: 5.00, moneda: 'USD' },
  { id: '4', nombre: 'Pepito Mixto', categoria: 'Pepitos', precio: 7.00, moneda: 'USD' },
  { id: '5', nombre: 'Refresco Lata', categoria: 'Bebidas', precio: 1.50, moneda: 'USD' }
];

const MODS = ['Sin cebolla', 'Sin vegetales', 'Salsas aparte', 'Extra queso', 'Para llevar'];

// Sabores desplegables para refrescos
const SODA_FLAVORS = {
  '2L': ['Coca Cola', 'Chinotto'],
  '1.5L': ['Coca Cola', 'Pepsi', 'Uva', 'Naranja', 'Piña', '7 Up', 'Manzana'],
  '350ML': ['Pepsi', 'Uva', 'Naranja', 'Piña', '7 Up', 'Manzana']
};

function getSodaFlavors(nombre) {
  const n = String(nombre || '').toLowerCase();
  if (!n.includes('refresco') && !n.includes('bebida')) return null;

  if (n.includes('2 l') || n.includes('2l') || n.includes('2 litro')) {
    return SODA_FLAVORS['2L'];
  }
  if (n.includes('1.5') || n.includes('1,5') || n.includes('litro y medio')) {
    return SODA_FLAVORS['1.5L'];
  }
  if (n.includes('350')) {
    return SODA_FLAVORS['350ML'];
  }
  return null;
}

function openFlavorPicker(p, flavors) {
  const old = document.getElementById('flavorPickerOverlay');
  if (old) old.remove();

  const overlay = document.createElement('div');
  overlay.id = 'flavorPickerOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px;';

  const optionsHtml = flavors
    .map(f => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`)
    .join('');

  overlay.innerHTML = `
    <div style="background:#fff;color:#111;border-radius:14px;padding:18px;width:100%;max-width:340px;box-shadow:0 12px 30px rgba(0,0,0,0.35);">
      <h3 style="margin:0 0 6px;font-size:18px;">${escapeHtml(p.nombre)}</h3>
      <small style="color:#666;display:block;margin-bottom:12px;">Selecciona el sabor del refresco</small>
      <select id="flavorSelectModal" style="width:100%;padding:10px;font-size:16px;border-radius:8px;border:1px solid #ccc;margin-bottom:16px;">
        ${optionsHtml}
      </select>
      <div style="display:flex;gap:10px;justify-content:flex-end;">
        <button type="button" id="btnCancelFlavor" style="padding:10px 14px;border:none;border-radius:8px;background:#e5e7eb;color:#111;font-weight:600;cursor:pointer;">Cancelar</button>
        <button type="button" id="btnConfirmFlavor" style="padding:10px 16px;border:none;border-radius:8px;background:var(--primary, #dc2626);color:#fff;font-weight:700;cursor:pointer;">Agregar</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  overlay.addEventListener('click', e => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('#btnCancelFlavor').addEventListener('click', close);
  overlay.querySelector('#btnConfirmFlavor').addEventListener('click', () => {
    const sabor = overlay.querySelector('#flavorSelectModal').value;
    pushItemToCart(p, sabor);
    close();
  });
}

function pushItemToCart(p, notaInicial = '') {
  const existing = cart.find(c => String(c.id) === String(p.id) && (c.nota || '') === notaInicial);
  if (existing) {
    existing.qty++;
  } else {
    cart.push({
      id: p.id,
      nombre: p.nombre,
      precio: Number(p.precio || 0),
      moneda: p.moneda || 'USD',
      precioBase: Number(p.precioBase ?? p.precio ?? 0),
      qty: 1,
      nota: notaInicial
    });
  }
  renderCart();
}

let editingCartIdx = null;
let modalSelectedMods = [];
let rawMenu = [...DEFAULT_MENU];
let menu = [];
let cart = [];
let orders = [];
let knownOrderIds = new Set();
let firstOrdersLoad = true;
let soundEnabled = false;
let audioCtx = null;
let alertAudio = null;
let alertStopTimer = null;
let localTicketCounter = 1;
let lastClosingReport = null;
let lastClosingText = '';

// Impresora térmica Bluetooth (Web Bluetooth / ESC-POS)
let printerDevice = null;
let printerCharacteristic = null;

// Rendimiento y sincronización en tiempo real
let isFetchingOrders = false;
let lastOrdersSignature = '';

const orderChannel = ('BroadcastChannel' in window)
  ? new BroadcastChannel('fresky_orders_sync')
  : null;

function notifyOrdersUpdated() {
  try {
    localStorage.setItem('fresky_orders_ping', String(Date.now()));
  } catch (_) {}
  if (orderChannel) {
    orderChannel.postMessage({ type: 'orders_updated', ts: Date.now() });
  }
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function toAsciiThermal(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function updatePrinterButton() {
  const btn = document.getElementById('btnConnectPrinter');
  if (!btn) return;
  if (printerCharacteristic && printerDevice?.gatt?.connected) {
    btn.textContent = `🖨️ ${printerDevice.name || 'Térmica OK'}`;
  } else {
    btn.textContent = '🖨️ Conectar Térmica';
  }
}

function encodeEscPosTicket(order) {
  const encoder = new TextEncoder();
  const ESC = 0x1b;
  const GS = 0x1d;
  const chunks = [];

  const pushText = txt => chunks.push(encoder.encode(toAsciiThermal(txt)));

  // Inicializar + centrar + negrita
  chunks.push(new Uint8Array([ESC, 0x40]));
  chunks.push(new Uint8Array([ESC, 0x61, 0x01]));
  chunks.push(new Uint8Array([ESC, 0x45, 0x01]));
  pushText('FRESKY-BURGER\n');
  chunks.push(new Uint8Array([ESC, 0x45, 0x00]));
  pushText(`TICKET ${order.ticket || '#--'}\n`);
  pushText('------------------------------------------------\n');

  // Izquierda
  chunks.push(new Uint8Array([ESC, 0x61, 0x00]));
  pushText(`Cliente: ${order.cliente || '-'}\n`);
  pushText(`Hora: ${order.hora || '-'} | ${order.pago || '-'}\n`);
  pushText('------------------------------------------------\n');
  for (const item of order.items || []) {
    pushText(`${item.qty}x ${item.nombre}\n`);
    if (item.nota) {
      pushText(`   * ${item.nota}\n`);
    }
  }

  pushText('------------------------------------------------\n');
  pushText(`TOTAL: $${Number(order.totalUsd || 0).toFixed(2)}\n`);
  pushText(`Bs: ${Number(order.totalBs || 0).toFixed(2)}\n\n\n`);
  chunks.push(new Uint8Array([GS, 0x56, 0x41, 0x03]));

  const totalLen = chunks.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const arr of chunks) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

async function connectThermalPrinter() {
  if (!navigator.bluetooth) {
    alert('Este navegador no soporta Web Bluetooth. Usa Chrome en Android con HTTPS.');
    return;
  }

  const device = await navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: [
      '000018f0-0000-1000-8000-00805f9b34fb',
      '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      'e7810a71-73ae-499d-8c15-faa9aef0c3f2'
    ]
  });

  device.addEventListener('gattserverdisconnected', () => {
    printerCharacteristic = null;
    updatePrinterButton();
  });

  const server = await device.gatt.connect();
  const services = await server.getPrimaryServices();
  let writable = null;

  for (const service of services) {
    const chars = await service.getCharacteristics();
    writable = chars.find(c => c.properties.write || c.properties.writeWithoutResponse);
    if (writable) break;
  }

  if (!writable) {
    throw new Error('No se encontró característica de escritura BLE en la impresora.');
  }

  printerDevice = device;
  printerCharacteristic = writable;
  updatePrinterButton();
}

async function printOrderThermal(order, { promptIfDisconnected = false } = {}) {
  if (!printerCharacteristic || !printerDevice?.gatt?.connected) {
    if (!promptIfDisconnected) return false;
    await connectThermalPrinter();
  }

  const payload = encodeEscPosTicket(order);
  const chunkSize = 180;

  for (let i = 0; i < payload.length; i += chunkSize) {
    const chunk = payload.slice(i, i + chunkSize);
    if (printerCharacteristic.properties.writeWithoutResponse) {
      await printerCharacteristic.writeValueWithoutResponse(chunk);
    } else {
      await printerCharacteristic.writeValue(chunk);
    }
  }
  return true;
}

function getCurrentRate() {
  return parseFloat(document.getElementById('tasaInput')?.value) || 0;
}

function normalizeMenuItems(items) {
  const tasa = getCurrentRate();
  return (items || []).map(p => {
    const rawMoneda = String(p.moneda ?? p.currency ?? '').trim().toUpperCase();
    const precioBase = Number(p.precioBase ?? p.precio ?? 0);
    const moneda = (rawMoneda === 'BS' || rawMoneda === 'VES' || (!rawMoneda && precioBase >= 200))
      ? 'BS'
      : 'USD';
    const precioUsd = moneda === 'BS'
      ? (tasa > 0 ? precioBase / tasa : 0)
      : precioBase;

    return {
      ...p,
      moneda,
      precioBase,
      precio: Number(precioUsd.toFixed(4))
    };
  });
}

function applyMenuData(items) {
  rawMenu = Array.isArray(items) && items.length ? items : [...DEFAULT_MENU];
  menu = normalizeMenuItems(rawMenu);
  renderMenu();
}

function computeCartTotals(items = cart, tasa = getCurrentRate()) {
  let totalUsd = 0;
  let totalBs = 0;

  const detailed = (items || []).map(item => {
    const qty = Number(item.qty || 0);
    const moneda = item.moneda === 'BS' ? 'BS' : 'USD';
    const precioBase = Number(item.precioBase ?? item.precio ?? 0);
    const itemUsd = moneda === 'BS'
      ? (tasa > 0 ? (precioBase / tasa) * qty : 0)
      : Number(item.precio || 0) * qty;
    const itemBs = moneda === 'BS'
      ? precioBase * qty
      : Number(item.precio || 0) * tasa * qty;

    totalUsd += itemUsd;
    totalBs += itemBs;

    return {
      ...item,
      itemUsd,
      itemBs,
      isBs: moneda === 'BS'
    };
  });

  return {
    detailed,
    totalUsd: Number(totalUsd.toFixed(2)),
    totalBs: Number(totalBs.toFixed(2))
  };
}

function todayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function ensureAlertAudio() {
  if (!alertAudio && ALERT_AUDIO_SRC) {
    alertAudio = new Audio(ALERT_AUDIO_SRC);
    alertAudio.preload = 'auto';
    alertAudio.volume = 0.85;
  }
  return alertAudio;
}

function scheduleAlertStop(audio) {
  if (alertStopTimer) {
    clearTimeout(alertStopTimer);
    alertStopTimer = null;
  }
  if (ALERT_MAX_SECONDS > 0 && audio) {
    alertStopTimer = setTimeout(() => {
      audio.pause();
      audio.currentTime = 0;
    }, ALERT_MAX_SECONDS * 1000);
  }
}

function playFallbackBeep() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1174.66, now + 0.12);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
  } catch (_) {}
}

function playAlertSound() {
  if (!soundEnabled) return;
  try {
    const audio = ensureAlertAudio();
    if (!audio) {
      playFallbackBeep();
      return;
    }
    audio.pause();
    audio.currentTime = 0;

    const p = audio.play();
    scheduleAlertStop(audio);

    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (alertStopTimer) {
          clearTimeout(alertStopTimer);
          alertStopTimer = null;
        }
        playFallbackBeep();
      });
    }
  } catch (_) {
    playFallbackBeep();
  }
}

function toggleSound() {
  soundEnabled = !soundEnabled;
  const btn = document.getElementById('btnToggleSound');
  btn.textContent = soundEnabled ? '🔔 Sonido ON' : '🔕 Sonido OFF';

  if (soundEnabled) {
    try {
      const audio = ensureAlertAudio();
      if (audio) {
        audio.muted = true;
        const p = audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            audio.pause();
            audio.currentTime = 0;
            audio.muted = false;
          }).catch(() => {
            audio.muted = false;
          });
        } else {
          audio.pause();
          audio.currentTime = 0;
          audio.muted = false;
        }
      }
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch (_) {}
  } else if (alertAudio) {
    if (alertStopTimer) {
      clearTimeout(alertStopTimer);
      alertStopTimer = null;
    }
    alertAudio.pause();
    alertAudio.currentTime = 0;
    alertAudio.muted = false;
  }
}

function init() {
  const params = new URLSearchParams(window.location.search);
  const isKiosk = params.get('vista') === 'cocina' || window.location.hash === '#cocina';

  if (isKiosk) {
    document.body.classList.add('kiosk-mode');
    document.title = 'Kiosko Cocina - Fresky-Burger';
    document.getElementById('viewCaja').classList.add('hidden');
    document.getElementById('viewCierre').classList.add('hidden');
    document.getElementById('viewCocina').classList.remove('hidden');
  }

  const cachedRate = localStorage.getItem('bcv_rate');
  if (cachedRate && Number(cachedRate) > 0) {
    document.getElementById('tasaInput').value = Number(cachedRate).toFixed(2);
  }

  const dateInput = document.getElementById('closingDate');
  if (dateInput && !dateInput.value) dateInput.value = todayStr();

  bindEvents();
  updatePrinterButton();
  applyMenuData(DEFAULT_MENU);
  renderCart();
  renderOrders();
  if (!isKiosk) obtenerTasaBCV();

  const cleanUrl = SCRIPT_URL.trim();
  if (cleanUrl) {
    cargarDatosIniciales(cleanUrl);
    setInterval(() => {
      if (!document.hidden) cargarPedidos(cleanUrl);
    }, 6000);
  } else {
    const saved = localStorage.getItem('demo_orders');
    if (saved) {
      try { orders = JSON.parse(saved) || []; } catch (_) { orders = []; }
    }
    applyOrdersList(orders);
    document.getElementById('syncInfo').textContent = 'Modo prueba local (sin SCRIPT_URL)';
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && SCRIPT_URL.trim()) {
      cargarPedidos(SCRIPT_URL.trim());
    }
  });

  window.addEventListener('storage', e => {
    if (e.key === 'fresky_orders_ping' && SCRIPT_URL.trim()) {
      cargarPedidos(SCRIPT_URL.trim());
    }
  });

  if (orderChannel) {
    orderChannel.onmessage = () => {
      if (SCRIPT_URL.trim()) cargarPedidos(SCRIPT_URL.trim());
    };
  }
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab, btn));
  });

  document.getElementById('tasaInput').addEventListener('input', () => {
    menu = normalizeMenuItems(rawMenu);
    renderMenu();
    renderCart();
  });
  document.getElementById('btnRefreshRate').addEventListener('click', obtenerTasaBCV);
  document.getElementById('btnConnectPrinter').addEventListener('click', async () => {
    try {
      await connectThermalPrinter();
      alert('✅ Impresora térmica conectada.');
    } catch (err) {
      updatePrinterButton();
      alert('No se pudo conectar la impresora: ' + err.message);
    }
  });
  document.getElementById('btnEnviar').addEventListener('click', enviarPedido);
  document.getElementById('btnToggleSound').addEventListener('click', toggleSound);
  document.getElementById('btnReloadOrders').addEventListener('click', () => {
    const cleanUrl = SCRIPT_URL.trim();
    if (cleanUrl) cargarPedidos(cleanUrl);
    else renderOrders();
  });

  document.getElementById('btnLoadClosing').addEventListener('click', cargarCierreCaja);
  document.getElementById('btnCopyClosing').addEventListener('click', copiarResumenCierre);
  document.getElementById('gastoUsd').addEventListener('input', () => {
    if (lastClosingReport) renderClosing(lastClosingReport);
  });
  document.getElementById('gastoBs').addEventListener('input', () => {
    if (lastClosingReport) renderClosing(lastClosingReport);
  });

  document.getElementById('menuGrid').addEventListener('click', e => {
    const card = e.target.closest('.prod-card');
    if (card) addToCartDirect(card.dataset.id);
  });

  document.getElementById('modalModsContainer').addEventListener('click', e => {
    const chip = e.target.closest('.mod-chip');
    if (!chip) return;
    const m = chip.dataset.mod;
    if (modalSelectedMods.includes(m)) modalSelectedMods = modalSelectedMods.filter(x => x !== m);
    else modalSelectedMods.push(m);
    renderModalMods();
  });

  document.getElementById('btnModalCancel').addEventListener('click', closeModModal);
  document.getElementById('btnModalConfirm').addEventListener('click', saveItemNote);
  document.getElementById('modModal').addEventListener('click', e => {
    if (e.target.id === 'modModal') closeModModal();
  });

  document.getElementById('cartList').addEventListener('click', e => {
    const noteBtn = e.target.closest('.note-btn');
    if (noteBtn) {
      openNoteEditor(Number(noteBtn.dataset.idx));
      return;
    }
    const qtyBtn = e.target.closest('.qty-btn');
    if (!qtyBtn) return;
    changeQty(Number(qtyBtn.dataset.idx), Number(qtyBtn.dataset.delta));
  });

  document.getElementById('ordersList').addEventListener('click', e => {
    const printBtn = e.target.closest('.print-btn');
    if (printBtn) {
      const ord = orders.find(o => String(o.id) === String(printBtn.dataset.id));
      if (!ord) return;
      printOrderThermal(ord, { promptIfDisconnected: true }).catch(err => {
        alert('Error al imprimir ticket: ' + err.message);
      });
      return;
    }

    const btn = e.target.closest('.action-btn');
    if (!btn) return;
    cambiarEstado(btn.dataset.id, btn.dataset.status);
  });
}

function applyOrdersList(list) {
  const incoming = Array.isArray(list) ? list : [];
  const sig = JSON.stringify(incoming.map(o => [o.id, o.estado, o.ticket, (o.items || []).length]));
  const incomingIds = new Set(incoming.map(o => String(o.id)));

  if (!firstOrdersLoad && incoming.some(o => !knownOrderIds.has(String(o.id)))) {
    playAlertSound();
  }
  firstOrdersLoad = false;
  knownOrderIds = incomingIds;
  orders = incoming;

  if (sig !== lastOrdersSignature) {
    lastOrdersSignature = sig;
    renderOrders();
  }
}

async function obtenerTasaBCV() {
  const statusEl = document.getElementById('rateStatus');
  const input = document.getElementById('tasaInput');
  const endpoints = [
    { url: 'https://ve.dolarapi.com/v1/dolares/oficial', pick: d => d?.promedio },
    { url: 'https://pydolarve.org/api/v1/dollar?page=bcv', pick: d => d?.monitors?.usd?.price }
  ];

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, { cache: 'no-store' });
      if (!res.ok) continue;
      const data = await res.json();
      const rate = Number(ep.pick(data));
      if (rate > 0) {
        input.value = rate.toFixed(2);
        localStorage.setItem('bcv_rate', String(rate));
        statusEl.textContent = `Tasa BCV actualizada: ${rate.toFixed(2)} Bs/USD`;
        menu = normalizeMenuItems(rawMenu);
        renderMenu();
        renderCart();
        return;
      }
    } catch (_) {}
  }
  statusEl.textContent = 'No se pudo consultar BCV en línea; usando tasa manual/guardada.';
}

function renderMenu() {
  const tasa = getCurrentRate();
  const el = document.getElementById('menuGrid');
  el.innerHTML = menu.map(p => {
    const isBs = p.moneda === 'BS';
    const mainPrice = isBs
      ? `Bs ${Number(p.precioBase || 0).toFixed(2)}`
      : `$${Number(p.precio || 0).toFixed(2)}`;
    const subPrice = isBs && tasa > 0
      ? `<small class="muted-text" style="display:block;font-size:11px;">$${Number(p.precio || 0).toFixed(2)}</small>`
      : '';
    return `
      <div class="prod-card" data-id="${escapeHtml(p.id)}">
        <div class="prod-cat">${escapeHtml(p.categoria)}</div>
        <div class="prod-name">${escapeHtml(p.nombre)}</div>
        <div class="prod-price">${mainPrice}</div>
        ${subPrice}
      </div>
    `;
  }).join('');
}

function addToCartDirect(id) {
  const p = menu.find(x => String(x.id) === String(id));
  if (!p) return;

  const flavors = getSodaFlavors(p.nombre);
  if (flavors && flavors.length) {
    openFlavorPicker(p, flavors);
    return;
  }

  pushItemToCart(p, '');
}

function openNoteEditor(idx) {
  const item = cart[idx];
  if (!item) return;
  editingCartIdx = idx;
  const parts = String(item.nota || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  modalSelectedMods = parts.filter(part => MODS.includes(part));
  const customParts = parts.filter(part => !MODS.includes(part));

  document.getElementById('modalProdName').textContent = `${item.qty}x ${item.nombre}`;
  document.getElementById('modalProdPrice').textContent = 'Selecciona notas para este ítem';
  document.getElementById('modalCustomNote').value = customParts.join(', ');
  renderModalMods();
  document.getElementById('modModal').classList.remove('hidden');
}

function renderModalMods() {
  const el = document.getElementById('modalModsContainer');
  el.innerHTML = MODS.map(m =>
    `<button type="button" class="mod-chip ${modalSelectedMods.includes(m) ? 'selected' : ''}" data-mod="${escapeHtml(m)}">${escapeHtml(m)}</button>`
  ).join('');
}

function closeModModal() {
  editingCartIdx = null;
  modalSelectedMods = [];
  document.getElementById('modModal').classList.add('hidden');
}

function saveItemNote() {
  if (editingCartIdx === null || !cart[editingCartIdx]) return;
  const customNote = document.getElementById('modalCustomNote').value.trim();
  const parts = [...modalSelectedMods];
  if (customNote) parts.push(customNote);
  const nota = parts.join(', ');

  const current = cart[editingCartIdx];
  current.nota = nota;

  const dupIdx = cart.findIndex((c, i) => i !== editingCartIdx && String(c.id) === String(current.id) && c.nota === nota);
  if (dupIdx !== -1) {
    cart[dupIdx].qty += current.qty;
    cart.splice(editingCartIdx, 1);
  }

  closeModModal();
  renderCart();
}

function changeQty(idx, delta) {
  if (!cart[idx]) return;
  cart[idx].qty += delta;
  if (cart[idx].qty <= 0) cart.splice(idx, 1);
  renderCart();
}

function renderCart() {
  const list = document.getElementById('cartList');
  const tasa = getCurrentRate();
  if (cart.length === 0) {
    list.innerHTML = '<small class="muted-text">Toca un producto del menú para agregarlo.</small>';
    document.getElementById('totalUsd').textContent = '$0.00';
    document.getElementById('totalBs').textContent = '0.00';
    return;
  }

  const { detailed, totalUsd, totalBs } = computeCartTotals(cart, tasa);

  list.innerHTML = detailed.map((item, i) => {
    const labelPrice = item.isBs
      ? `Bs ${(Number(item.precioBase || 0) * item.qty).toFixed(2)}`
      : `$${item.itemUsd.toFixed(2)}`;
    return `
      <div class="cart-item">
        <div>
          <strong>${item.qty}x ${escapeHtml(item.nombre)}</strong>
          ${item.nota ? `<small>Nota: ${escapeHtml(item.nota)}</small>` : ''}
        </div>
        <div class="cart-controls">
          <span>${labelPrice}</span>
          <button type="button" class="note-btn" data-idx="${i}">📝 Notas</button>
          <button type="button" class="qty-btn" data-idx="${i}" data-delta="-1">-</button>
          <button type="button" class="qty-btn" data-idx="${i}" data-delta="1">+</button>
        </div>
      </div>
    `;
  }).join('');

  document.getElementById('totalUsd').textContent = '$' + totalUsd.toFixed(2);
  document.getElementById('totalBs').textContent = totalBs.toFixed(2);
}

async function enviarPedido() {
  if (cart.length === 0) return alert('Agrega al menos un producto.');

  const mesa = document.getElementById('mesaSelect')?.value || '';
  const nombreCliente = document.getElementById('clienteInput').value.trim();

  if (!mesa && !nombreCliente) {
    return alert('Selecciona una mesa o escribe el nombre del cliente.');
  }

  const cliente = mesa && nombreCliente
    ? `${mesa} - ${nombreCliente}`
    : (mesa || nombreCliente);

  const tasa = getCurrentRate();
  const { totalUsd, totalBs } = computeCartTotals(cart, tasa);
  const pago = document.getElementById('pagoSelect').value;
  const itemsSnapshot = JSON.parse(JSON.stringify(cart));
  const autoPrint = Boolean(document.getElementById('chkAutoPrint')?.checked);
  const cleanUrl = SCRIPT_URL.trim();

  const btn = document.getElementById('btnEnviar');
  btn.disabled = true;
  btn.textContent = 'Guardando...';

  try {
    let ticketLabel = '';
    if (cleanUrl) {
      const res = await fetch(cleanUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'createOrder', cliente, items: itemsSnapshot, totalUsd, totalBs, tasa, pago })
      });
      const data = await res.json();
      ticketLabel = data.ticket || '';
      alert(`✅ Pedido registrado: Ticket ${ticketLabel} (${cliente})`);
      await cargarPedidos(cleanUrl);
      notifyOrdersUpdated();
    } else {
      ticketLabel = '#' + String(localTicketCounter++).padStart(2, '0');
      orders.push({
        id: 'ORD-' + Date.now(), ticket: ticketLabel, cliente,
        fecha: todayStr(),
        items: itemsSnapshot, totalUsd, totalBs, tasa, pago,
        hora: new Date().toLocaleTimeString(), estado: 'Pendiente'
      });
      localStorage.setItem('demo_orders', JSON.stringify(orders));
      applyOrdersList(orders);
      notifyOrdersUpdated();
      alert(`✅ Pedido registrado (Local): Ticket ${ticketLabel} (${cliente})`);
    }

    if (autoPrint && printerCharacteristic && printerDevice?.gatt?.connected) {
      try {
        await printOrderThermal({
          ticket: ticketLabel,
          cliente,
          hora: new Date().toLocaleTimeString(),
          pago,
          items: itemsSnapshot,
          totalUsd,
          totalBs
        });
      } catch (printErr) {
        console.error('Error al auto-imprimir ticket:', printErr);
        alert('Pedido guardado, pero falló la impresión térmica: ' + printErr.message);
      }
    }

    cart = [];
    document.getElementById('clienteInput').value = '';
    const mesaEl = document.getElementById('mesaSelect');
    if (mesaEl) mesaEl.value = '';
    renderCart();
  } catch (err) {
    alert('Error al guardar el pedido: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Registrar Pedido';
  }
}

async function cargarDatosIniciales(url) {
  try {
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}action=getAll&_t=${Date.now()}`, { cache: 'no-store' });
    const data = await res.json();
    if (Array.isArray(data.menu) && data.menu.length) {
      applyMenuData(data.menu);
    }
    applyOrdersList(data.orders);
  } catch (e) {
    console.error('Error cargando datos iniciales:', e);
  }
}

async function cargarPedidos(url) {
  if (isFetchingOrders) return;
  isFetchingOrders = true;
  try {
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}action=getOrders&_t=${Date.now()}`, { cache: 'no-store' });
    const data = await res.json();
    applyOrdersList(data);
    document.getElementById('syncInfo').textContent = 'Actualizado: ' + new Date().toLocaleTimeString();
  } catch (e) {
    console.error('Error cargando pedidos:', e);
  } finally {
    isFetchingOrders = false;
  }
}

async function cambiarEstado(id, nuevoEstado) {
  const cleanUrl = SCRIPT_URL.trim();
  if (cleanUrl) {
    try {
      await fetch(cleanUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'updateStatus', id, estado: nuevoEstado })
      });
    } catch (e) {
      console.error('Error actualizando estado:', e);
    }
  }
  if (nuevoEstado === 'Entregado') orders = orders.filter(o => String(o.id) !== String(id));
  else {
    const ord = orders.find(o => String(o.id) === String(id));
    if (ord) ord.estado = nuevoEstado;
  }
  if (!cleanUrl) localStorage.setItem('demo_orders', JSON.stringify(orders));
  knownOrderIds = new Set(orders.map(o => String(o.id)));
  lastOrdersSignature = JSON.stringify(orders.map(o => [o.id, o.estado, o.ticket, (o.items || []).length]));
  renderOrders();
  notifyOrdersUpdated();
}

function renderOrders() {
  document.getElementById('badgeCount').textContent = orders.length;
  const container = document.getElementById('ordersList');
  if (orders.length === 0) {
    container.innerHTML = '<div class="panel" style="text-align:center; color:var(--muted);">No hay pedidos pendientes 🎉</div>';
    return;
  }
  container.innerHTML = orders.map(o => `
    <div class="order-card ${escapeHtml(o.estado)}">
      <div class="order-head">
        <div>
          <span class="ticket-badge">${escapeHtml(o.ticket)}</span>
          <strong style="margin-left:8px; font-size:16px;">${escapeHtml(o.cliente)}</strong>
        </div>
        <div style="display:flex; align-items:center; gap:6px;">
          <button type="button" class="btn-outline btn-sm print-btn" data-id="${escapeHtml(o.id)}" title="Imprimir ticket térmico">🖨️ Ticket</button>
          <span class="status-badge ${escapeHtml(o.estado)}">${escapeHtml(o.estado)}</span>
        </div>
      </div>
      <small style="color:var(--muted);">🕒 ${escapeHtml(o.hora)} | ${escapeHtml(o.pago)} | $${Number(o.totalUsd || 0).toFixed(2)}</small>
      <ul class="order-items">
        ${(o.items || []).map(i => `<li><strong>${escapeHtml(i.qty)}x ${escapeHtml(i.nombre)}</strong> ${i.nota ? `<em style="color:var(--primary);">(${escapeHtml(i.nota)})</em>` : ''}</li>`).join('')}
      </ul>
      <div class="order-actions">
        ${o.estado === 'Pendiente' ? `<button type="button" class="action-btn btn-cook" data-id="${escapeHtml(o.id)}" data-status="En plancha">🍳 En plancha</button>` : ''}
        ${o.estado !== 'Listo' ? `<button type="button" class="action-btn btn-ready" data-id="${escapeHtml(o.id)}" data-status="Listo">✅ Listo</button>` : ''}
        <button type="button" class="action-btn btn-done" data-id="${escapeHtml(o.id)}" data-status="Entregado">🤝 Entregado</button>
      </div>
    </div>
  `).join('');
}

async function cargarCierreCaja() {
  const dateVal = document.getElementById('closingDate').value || todayStr();
  const container = document.getElementById('closingSummary');
  container.innerHTML = '<small class="muted-text">Calculando cierre...</small>';

  const cleanUrl = SCRIPT_URL.trim();
  let report = null;

  if (cleanUrl) {
    try {
      const sep = cleanUrl.includes('?') ? '&' : '?';
      const res = await fetch(`${cleanUrl}${sep}action=getClosing&date=${encodeURIComponent(dateVal)}&_t=${Date.now()}`, { cache: 'no-store' });
      const data = await res.json();
      if (data && typeof data.tickets === 'number') report = data;
    } catch (e) {
      console.error('Error en cierre remoto:', e);
    }
  }

  if (!report) report = buildLocalClosing(dateVal);
  lastClosingReport = report;
  renderClosing(report);
}

function buildLocalClosing(dateVal) {
  const filtered = orders.filter(o => !o.fecha || o.fecha === dateVal);
  const byPayment = {};
  const byProduct = {};
  let totalUsd = 0;
  let totalBs = 0;

  filtered.forEach(o => {
    const usd = Number(o.totalUsd || 0);
    const bs = Number(o.totalBs || 0);
    const pago = o.pago || 'Sin especificar';
    totalUsd += usd;
    totalBs += bs;

    if (!byPayment[pago]) byPayment[pago] = { metodo: pago, count: 0, usd: 0, bs: 0 };
    byPayment[pago].count++;
    byPayment[pago].usd += usd;
    byPayment[pago].bs += bs;

    (o.items || []).forEach(i => {
      const nombre = i.nombre || 'Producto';
      const qty = Number(i.qty || 0);
      if (!byProduct[nombre]) byProduct[nombre] = { nombre, qty: 0, usd: 0 };
      byProduct[nombre].qty += qty;
      byProduct[nombre].usd += qty * Number(i.precio || 0);
    });
  });

  return {
    date: dateVal,
    tickets: filtered.length,
    totalUsd: Number(totalUsd.toFixed(2)),
    totalBs: Number(totalBs.toFixed(2)),
    payments: Object.values(byPayment).sort((a, b) => b.usd - a.usd),
    topProducts: Object.values(byProduct).sort((a, b) => b.qty - a.qty)
  };
}

function renderClosing(r) {
  const container = document.getElementById('closingSummary');
  const gastoUsd = parseFloat(document.getElementById('gastoUsd').value) || 0;
  const gastoBs = parseFloat(document.getElementById('gastoBs').value) || 0;
  const netoUsd = Number(r.totalUsd || 0) - gastoUsd;
  const netoBs = Number(r.totalBs || 0) - gastoBs;

  const payRows = (r.payments || []).map(p =>
    `<tr>
      <td>${escapeHtml(p.metodo)}</td>
      <td style="text-align:center;">${p.count}</td>
      <td style="text-align:right;">$${Number(p.usd).toFixed(2)}</td>
      <td style="text-align:right;">Bs ${Number(p.bs).toFixed(2)}</td>
    </tr>`
  ).join('') || '<tr><td colspan="4" style="color:var(--muted); text-align:center;">Sin ventas registradas</td></tr>';

  const prodRows = (r.topProducts || []).map(p =>
    `<li><strong>${p.qty}x</strong> ${escapeHtml(p.nombre)} — $${Number(p.usd).toFixed(2)}</li>`
  ).join('') || '<li style="color:var(--muted);">Sin productos vendidos</li>';

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <small>Tickets</small>
        <div>${r.tickets}</div>
      </div>
      <div class="kpi-card">
        <small>Neto USD</small>
        <div style="color:var(--ready);">$${netoUsd.toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <small>Neto Bs</small>
        <div>${netoBs.toFixed(2)}</div>
      </div>
    </div>

    <h4 style="margin:0 0 6px;">Por método de pago</h4>
    <table class="closing-table">
      <thead>
        <tr>
          <th style="text-align:left;">Método</th>
          <th>Ord.</th>
          <th style="text-align:right;">USD</th>
          <th style="text-align:right;">Bs</th>
        </tr>
      </thead>
      <tbody>${payRows}</tbody>
    </table>

    <h4 style="margin:0 0 6px;">Productos más vendidos</h4>
    <ul style="margin:0; padding-left:18px; font-size:14px;">${prodRows}</ul>
  `;

  const lines = [
    `CIERRE FRESKY-BURGER (${r.date})`,
    `Tickets: ${r.tickets}`,
    `Ventas: $${Number(r.totalUsd).toFixed(2)} | Bs ${Number(r.totalBs).toFixed(2)}`,
    `Gastos/Vueltos: $${gastoUsd.toFixed(2)} | Bs ${gastoBs.toFixed(2)}`,
    `Neto en caja: $${netoUsd.toFixed(2)} | Bs ${netoBs.toFixed(2)}`,
    'Métodos de pago:',
    ...(r.payments || []).map(p => `- ${p.metodo}: ${p.count} ord. ($${Number(p.usd).toFixed(2)} | Bs ${Number(p.bs).toFixed(2)})`),
    'Top productos:',
    ...(r.topProducts || []).map(p => `- ${p.qty}x ${p.nombre} ($${Number(p.usd).toFixed(2)})`)
  ];
  lastClosingText = lines.join('\n');
}

async function copiarResumenCierre() {
  if (!lastClosingText) return alert('Primero calcula el cierre.');
  try {
    await navigator.clipboard.writeText(lastClosingText);
    alert('✅ Resumen copiado al portapapeles.');
  } catch (_) {
    alert(lastClosingText);
  }
}

function switchTab(tab, btn) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('viewCaja').classList.toggle('hidden', tab !== 'caja');
  document.getElementById('viewCocina').classList.toggle('hidden', tab !== 'cocina');
  document.getElementById('viewCierre').classList.toggle('hidden', tab !== 'cierre');
  if (tab === 'cierre') cargarCierreCaja();
}

init();
