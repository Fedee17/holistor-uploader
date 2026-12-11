// Monitor de topes (Monotributo): facturación de 12 meses de cada cliente contra el tope de su categoría.
// La página no hace ninguna cuenta fiscal: estado, %, categoría que corresponde y avisos llegan calculados de n8n.

const MONITOR_URL_BASE = 'https://fede123.app.n8n.cloud/webhook';
const MONITOR_RUTAS = { datos: 'monotributo-datos', calcular: 'monotributo-calcular', cliente: 'monotributo-cliente', aviso: 'monotributo-aviso' };

const MONITOR_LIMITE_DATOS_MS = 30000;
const MONITOR_LIMITE_CLIENTE_MS = 30000;
const MONITOR_LIMITE_TANDA_MS = 120000;
const MONITOR_POR_TANDA = 10;
const MONITOR_MAX_BYTES = 5 * 1024 * 1024;
const MONITOR_CATEGORIAS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];

// Texto, tono y orden de cada estado que manda n8n.
const MONITOR_ESTADOS = {
  excluido: { texto: 'Excluido: supera K', tono: 'error', orden: 0 },
  pasa: { texto: 'Pasa el tope', tono: 'error', orden: 1 },
  queda_en_K: { texto: 'Anualizado supera K', tono: 'alerta', orden: 2 },
  cerca: { texto: 'Cerca del tope', tono: 'alerta', orden: 3 },
  ok: { texto: 'Dentro del tope', tono: 'exito', orden: 4 },
  menos_de_6_meses: { texto: 'Menos de 6 meses', tono: 'info', orden: 5 },
};
const MONITOR_ESTADO_VACIO = { texto: '—', tono: 'info', orden: 6 };
const MONITOR_SIN_ARCHIVO = { texto: 'Sin archivo', tono: 'info', orden: 7 };

const monitorEl = {
  cargando: document.getElementById('monitor-cargando'),
  errorCarga: document.getElementById('monitor-error-carga'),
  contenido: document.getElementById('monitor-contenido'),
  periodo: document.getElementById('monitor-periodo'),
  periodoNota: document.getElementById('monitor-periodo-nota'),
  zonaDrop: document.getElementById('monitor-zona-drop'),
  btnElegir: document.getElementById('monitor-btn-elegir'),
  inputArchivos: document.getElementById('monitor-input-archivos'),
  chips: document.getElementById('monitor-chips'),
  btnCalcular: document.getElementById('monitor-btn-calcular'),
  progreso: document.getElementById('monitor-progreso'),
  progresoPaso: document.getElementById('monitor-progreso-paso'),
  progresoListos: document.getElementById('monitor-progreso-listos'),
  progresoRelleno: document.getElementById('monitor-progreso-relleno'),
  mensaje: document.getElementById('monitor-mensaje'),
  calculados: document.getElementById('monitor-calculados'),
  resumenOk: document.getElementById('monitor-resumen-ok'),
  resumenMal: document.getElementById('monitor-resumen-mal'),
  calculadosDetalle: document.getElementById('monitor-calculados-detalle'),
  calculadosVer: document.getElementById('monitor-calculados-ver'),
  calculadosLista: document.getElementById('monitor-calculados-lista'),
  noCalculados: document.getElementById('monitor-no-calculados'),
  noCalculadosTotal: document.getElementById('monitor-no-calculados-total'),
  noCalculadosLista: document.getElementById('monitor-no-calculados-lista'),
  cifras: document.getElementById('monitor-cifras'),
  avisos: document.getElementById('monitor-avisos'),
  avisoPopup: document.getElementById('monitor-aviso-popup'),
  avisoPopupTitulo: document.getElementById('monitor-aviso-popup-titulo'),
  avisoPopupLista: document.getElementById('monitor-aviso-popup-lista'),
  buscar: document.getElementById('monitor-buscar'),
  contador: document.getElementById('monitor-contador'),
  tablaCuerpo: document.getElementById('monitor-tabla-cuerpo'),
  dialogo: document.getElementById('monitor-dialogo'),
  dialogoForm: document.getElementById('monitor-dialogo-form'),
  dialogoArchivo: document.getElementById('monitor-dialogo-archivo'),
  dialogoCuitTexto: document.getElementById('monitor-dialogo-cuit-texto'),
  dialogoNombre: document.getElementById('monitor-dialogo-nombre'),
  dialogoCategoria: document.getElementById('monitor-dialogo-categoria'),
  dialogoInicio: document.getElementById('monitor-dialogo-inicio'),
  dialogoCuit: document.getElementById('monitor-dialogo-cuit'),
  dialogoMensaje: document.getElementById('monitor-dialogo-mensaje'),
  dialogoGuardar: document.getElementById('monitor-dialogo-guardar'),
  dialogoSaltear: document.getElementById('monitor-dialogo-saltear'),
};

let monitorDatos = null;        // { topes: [...], clientes: [...] } tal como llega de n8n
let monitorArchivos = [];       // archivos elegidos (File), en el orden en que se agregaron
let monitorCalculados = [];     // { nombre, cliente, periodo } de la última vez que se tocó Calcular
let monitorNoCalculados = [];   // { nombre, motivo } de la última vez que se tocó Calcular
let monitorOcupado = false;     // true mientras se da de alta un cliente o se calcula
let monitorFiltro = 'todos';    // cifra tocada: 'todos', 'pasan', 'cerca' o 'sin'

const monitorMenosMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)');

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------

function monitorEscapar(texto) {
  const d = document.createElement('div');
  d.textContent = texto == null ? '' : String(texto);
  return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// fetch con tiempo límite; si leerJson, data queda en null cuando la respuesta no es JSON.
async function monitorFetchConLimite(url, opciones, limiteMs, leerJson = false) {
  await window.sesionLista; // el tiempo límite corre recién después del ingreso
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limiteMs);
  try {
    const resp = await sesionFetch(url, { ...opciones, signal: ctrl.signal });
    let data = null;
    if (leerJson) {
      try {
        data = await resp.json();
      } catch (errJson) {
        if (errJson.name === 'AbortError') throw errJson;
        data = null;
      }
    }
    return { resp, data };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Se agotó el tiempo de espera del servidor.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function monitorUrl(ruta) {
  return `${MONITOR_URL_BASE}/${MONITOR_RUTAS[ruta]}`;
}

function monitorNumero(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

function monitorPesos(valor) {
  const n = monitorNumero(valor);
  if (n === null) return '—';
  return '$ ' + n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function monitorPorcentaje(valor) {
  const n = monitorNumero(valor);
  if (n === null) return '—';
  return n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
}

function monitorCuit(cuit) {
  const s = String(cuit || '').replace(/\D/g, '');
  return s.length === 11 ? `${s.slice(0, 2)}-${s.slice(2, 10)}-${s.slice(10)}` : String(cuit || '');
}

// "2026-11" o "2026-11-30" → "11/2026"
function monitorMes(fecha) {
  const m = /^(\d{4})-(\d{2})/.exec(String(fecha || ''));
  return m ? `${m[2]}/${m[1]}` : '—';
}

function monitorPeriodoValido(periodo) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(periodo);
}

function monitorPeriodoPorDefecto() {
  const hoy = new Date();
  const d = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Texto "Se cuentan del 01/12/2025 al 30/11/2026" para el período elegido.
function monitorTextoRango(periodo) {
  if (!monitorPeriodoValido(periodo)) return '';
  const [anio, mes] = periodo.split('-').map(Number);
  const desde = new Date(anio, mes - 12, 1);
  const ultimoDia = new Date(anio, mes, 0).getDate();
  const dd = n => String(n).padStart(2, '0');
  return `Se cuentan del 01/${dd(desde.getMonth() + 1)}/${desde.getFullYear()} al ${dd(ultimoDia)}/${dd(mes)}/${anio}`;
}

function monitorCuitDelNombre(nombre) {
  const m = /(\d{11})/.exec(nombre);
  return m ? m[1] : null;
}

function monitorClientePorCuit(cuit) {
  return (monitorDatos?.clientes || []).find(c => String(c.cuit) === cuit) || null;
}

// ------------------------------------------------------------
// Al abrir: pedir clientes y topes
// ------------------------------------------------------------

async function monitorCargarDatos() {
  let ok = false;
  try {
    const { resp, data } = await monitorFetchConLimite(monitorUrl('datos'), { method: 'GET' }, MONITOR_LIMITE_DATOS_MS, true);
    if (resp.ok && data && Array.isArray(data.clientes) && Array.isArray(data.topes)) {
      monitorDatos = data;
      ok = true;
    }
  } catch (err) {
    ok = false;
  }

  monitorEl.cargando.hidden = true;
  if (!ok) {
    monitorDatos = null;
    monitorEl.contenido.hidden = true;
    monitorEl.errorCarga.textContent = 'No se pudieron cargar los clientes. Recargá la página.';
    monitorEl.errorCarga.hidden = false;
    return false;
  }
  monitorEl.errorCarga.hidden = true;
  monitorEl.contenido.hidden = false;
  monitorDibujarTodo();
  return true;
}

function monitorDibujarTodo() {
  monitorDibujarChips();
  monitorDibujarCalculados();
  monitorDibujarNoCalculados();
  monitorDibujarResultado();
}

// ------------------------------------------------------------
// Carga de archivos (sin período: n8n calcula hasta el último mes ya terminado)
// ------------------------------------------------------------

monitorEl.btnElegir.addEventListener('click', e => {
  e.stopPropagation();
  monitorEl.inputArchivos.click();
});

monitorEl.zonaDrop.addEventListener('click', () => {
  if (!monitorOcupado) monitorEl.inputArchivos.click();
});

monitorEl.inputArchivos.addEventListener('change', () => {
  monitorAgregarArchivos(monitorEl.inputArchivos.files);
  monitorEl.inputArchivos.value = '';
});

['dragenter', 'dragover'].forEach(tipo => monitorEl.zonaDrop.addEventListener(tipo, e => {
  e.preventDefault();
  monitorEl.zonaDrop.classList.add('monitor-dropzone-activa');
}));
['dragleave', 'drop'].forEach(tipo => monitorEl.zonaDrop.addEventListener(tipo, e => {
  e.preventDefault();
  monitorEl.zonaDrop.classList.remove('monitor-dropzone-activa');
}));
monitorEl.zonaDrop.addEventListener('drop', e => {
  monitorAgregarArchivos(e.dataTransfer?.files || []);
});

function monitorAgregarArchivos(lista) {
  if (monitorOcupado) return;
  monitorArchivos.push(...Array.from(lista));
  monitorDibujarChips();
}

// Qué pasa con cada archivo, según su tipo, tamaño y el CUIT del nombre.
// tipo: 'cliente' (se manda), 'nuevo' (CUIT no cargado: se pide el alta) o 'error' (no se manda).
function monitorClasificar() {
  const base = monitorArchivos.map(archivo => {
    if (!/\.xlsx$/i.test(archivo.name)) return { archivo, tipo: 'error', texto: 'Subí el Excel (.xlsx), no el CSV' };
    if (archivo.size > MONITOR_MAX_BYTES) return { archivo, tipo: 'error', texto: 'Pesa más de 5 MB' };
    const cuit = monitorCuitDelNombre(archivo.name);
    if (!cuit) return { archivo, tipo: 'error', texto: 'Sin CUIT en el nombre: usá el archivo tal como lo baja ARCA' };
    return { archivo, cuit };
  });

  const porCuit = {};
  base.forEach(c => { if (c.cuit) porCuit[c.cuit] = (porCuit[c.cuit] || 0) + 1; });

  return base.map(c => {
    if (!c.cuit) return c;
    if (porCuit[c.cuit] > 1) return { ...c, tipo: 'error', texto: `Hay ${porCuit[c.cuit]} archivos de este cliente: dejá uno` };
    const baja = (monitorDatos?.clientes_baja || []).find(b => String(b.cuit) === c.cuit);
    if (baja) return { ...c, tipo: 'error', baja: baja.cliente, texto: ' · dado de baja: reactivalo en Clientes' };
    const cliente = monitorClientePorCuit(c.cuit);
    if (cliente) return { ...c, tipo: 'cliente', cliente, texto: `${cliente.cliente} · ${monitorCuit(c.cuit)}` };
    return { ...c, tipo: 'nuevo', texto: `CUIT ${monitorCuit(c.cuit)} · cliente nuevo` };
  });
}

const MONITOR_ORDEN_CHIP = { error: 0, nuevo: 1, cliente: 2 };

function monitorDibujarChips() {
  const clasificados = monitorClasificar();
  // Primero los rojos, después los ámbar, después los grises: un archivo con problema no queda escondido al final.
  const enOrden = clasificados.map((c, i) => ({ c, i })).sort((a, b) => MONITOR_ORDEN_CHIP[a.c.tipo] - MONITOR_ORDEN_CHIP[b.c.tipo] || a.i - b.i);
  monitorEl.chips.innerHTML = enOrden.map(({ c, i }) => {
    // En los chips rojos va también el nombre del archivo, para saber cuál sacar (o el del cliente, si está dado de baja).
    const texto = c.baja ? `<strong>${monitorEscapar(c.baja)}</strong>${monitorEscapar(c.texto)}`
      : c.tipo === 'error'
      ? `<span class="monitor-chip-archivo">${monitorEscapar(c.archivo.name)}</span> ${monitorEscapar(c.texto)}`
      : monitorEscapar(c.texto);
    return `<li class="monitor-chip monitor-chip-${c.tipo}" title="${monitorEscapar(c.archivo.name)}">
      <span>${texto}</span>
      <button type="button" class="monitor-chip-quitar" data-indice="${i}" aria-label="Sacar ${monitorEscapar(c.archivo.name)}"${monitorOcupado ? ' disabled' : ''}>✕</button>
    </li>`;
  }).join('');
  monitorActualizarBoton(clasificados);
}

monitorEl.chips.addEventListener('click', e => {
  const boton = e.target.closest('.monitor-chip-quitar');
  if (!boton || monitorOcupado) return;
  const lugar = [...monitorEl.chips.querySelectorAll('.monitor-chip-quitar')].indexOf(boton);
  monitorArchivos.splice(Number(boton.dataset.indice), 1);
  monitorDibujarChips();
  // El foco va al chip que quedó en el mismo lugar, o al botón de elegir si no quedan.
  const botones = monitorEl.chips.querySelectorAll('.monitor-chip-quitar');
  const siguiente = botones[Math.min(lugar, botones.length - 1)];
  (siguiente || monitorEl.btnElegir).focus();
});

function monitorActualizarBoton(clasificados = monitorClasificar()) {
  const validos = clasificados.filter(c => c.tipo === 'cliente' || c.tipo === 'nuevo').length;
  monitorEl.btnCalcular.disabled = monitorOcupado || !monitorDatos || !validos;
  monitorEl.btnCalcular.textContent = monitorOcupado ? 'Calculando…'
    : validos === 1 ? 'Calcular 1 archivo' : validos ? `Calcular ${validos} archivos` : 'Calcular';
  monitorEl.btnElegir.disabled = monitorOcupado;
}

// La fila de chips se mueve sola si no entra: ~40 px por segundo; al final espera 1,5 s, vuelve al principio
// y espera 1,5 s más. Se frena con el mouse encima o el foco adentro, y no se mueve con "reducir movimiento".
const MONITOR_CHIPS_PX_POR_MS = 0.04;
const MONITOR_CHIPS_ESPERA_MS = 1500;
let monitorChipsPausa = { mouse: false, foco: false };
let monitorChipsPosicion = 0;
let monitorChipsEsperaHasta = 0;
let monitorChipsVolver = false;
let monitorChipsUltimoT = 0;

function monitorMoverChips(t) {
  const fila = monitorEl.chips;
  const dt = monitorChipsUltimoT ? Math.min(t - monitorChipsUltimoT, 100) : 0;
  monitorChipsUltimoT = t;
  const max = fila.scrollWidth - fila.clientWidth;
  const quieta = monitorChipsPausa.mouse || monitorChipsPausa.foco || monitorMenosMovimiento.matches || max <= 0;
  if (quieta) {
    monitorChipsPosicion = fila.scrollLeft;
    monitorChipsVolver = false;
  } else if (t >= monitorChipsEsperaHasta) {
    if (monitorChipsVolver) {
      monitorChipsVolver = false;
      monitorChipsPosicion = 0;
      fila.scrollTo({ left: 0, behavior: 'smooth' });
      monitorChipsEsperaHasta = t + MONITOR_CHIPS_ESPERA_MS;
    } else {
      // Si la fila se corrió por otro lado (rueda, chips nuevos), sigue desde ahí.
      if (Math.abs(fila.scrollLeft - monitorChipsPosicion) > 2) monitorChipsPosicion = fila.scrollLeft;
      monitorChipsPosicion = Math.min(monitorChipsPosicion + dt * MONITOR_CHIPS_PX_POR_MS, max);
      fila.scrollLeft = monitorChipsPosicion;
      if (monitorChipsPosicion >= max) {
        monitorChipsVolver = true;
        monitorChipsEsperaHasta = t + MONITOR_CHIPS_ESPERA_MS;
      }
    }
  }
  requestAnimationFrame(monitorMoverChips);
}
requestAnimationFrame(monitorMoverChips);

monitorEl.chips.addEventListener('mouseenter', () => { monitorChipsPausa.mouse = true; });
monitorEl.chips.addEventListener('mouseleave', () => { monitorChipsPausa.mouse = false; });
monitorEl.chips.addEventListener('focusin', e => {
  monitorChipsPausa.foco = true;
  // El chip con foco queda a la vista, fuera de los bordes desvanecidos (15 % de cada lado).
  const fila = monitorEl.chips;
  const chip = e.target.closest('.monitor-chip');
  if (!chip) return;
  const f = fila.getBoundingClientRect(), c = chip.getBoundingClientRect();
  const margen = fila.clientWidth * 0.15;
  if (c.left < f.left + margen) fila.scrollLeft -= f.left + margen - c.left;
  else if (c.right > f.right - margen) fila.scrollLeft += c.right - (f.right - margen);
});
monitorEl.chips.addEventListener('focusout', e => { monitorChipsPausa.foco = monitorEl.chips.contains(e.relatedTarget); });
// La rueda del mouse (vertical) corre la fila de costado.
monitorEl.chips.addEventListener('wheel', e => {
  const max = monitorEl.chips.scrollWidth - monitorEl.chips.clientWidth;
  if (max <= 0 || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  monitorEl.chips.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });

// Los chips de una tanda ya calculada salen por la izquierda antes de sacarlos de la lista.
async function monitorSacarChips(archivos) {
  monitorEl.chips.querySelectorAll('.monitor-chip-quitar').forEach(b => {
    if (archivos.includes(monitorArchivos[Number(b.dataset.indice)])) b.closest('.monitor-chip').classList.add('monitor-chip-sale');
  });
  if (!monitorMenosMovimiento.matches) await new Promise(r => setTimeout(r, 450));
  monitorArchivos = monitorArchivos.filter(a => !archivos.includes(a));
  monitorDibujarChips();
}

// ------------------------------------------------------------
// Popup "Cliente nuevo": alta de un CUIT que no está cargado
// ------------------------------------------------------------

monitorEl.dialogoCategoria.insertAdjacentHTML('beforeend',
  MONITOR_CATEGORIAS.map(c => `<option value="${c}">${c}</option>`).join(''));

let monitorDialogoResolver = null;
let monitorDialogoGuardando = false;

// Devuelve una promesa: 'guardado' o 'salteado'.
function monitorPedirAlta(archivo, cuit) {
  monitorEl.dialogoArchivo.textContent = archivo.name;
  monitorEl.dialogoCuitTexto.textContent = monitorCuit(cuit);
  monitorEl.dialogoCuit.value = monitorCuit(cuit);
  monitorEl.dialogoCuit.dataset.cuit = cuit;
  monitorEl.dialogoNombre.value = '';
  monitorEl.dialogoCategoria.value = '';
  monitorEl.dialogoInicio.value = '';
  monitorDialogoMensaje('');
  monitorDialogoBloquear(false);
  return new Promise(resolver => {
    monitorDialogoResolver = resolver;
    monitorEl.dialogo.showModal();
    monitorEl.dialogoNombre.focus();
  });
}

function monitorDialogoMensaje(texto) {
  monitorEl.dialogoMensaje.textContent = texto;
  monitorEl.dialogoMensaje.hidden = !texto;
}

function monitorDialogoBloquear(bloquear) {
  monitorDialogoGuardando = bloquear;
  monitorEl.dialogoGuardar.disabled = bloquear;
  monitorEl.dialogoSaltear.disabled = bloquear;
}

function monitorDialogoCerrar(resultado) {
  const resolver = monitorDialogoResolver;
  monitorDialogoResolver = null;
  if (monitorEl.dialogo.open) monitorEl.dialogo.close();
  if (resolver) resolver(resultado);
}

monitorEl.dialogoSaltear.addEventListener('click', () => monitorDialogoCerrar('salteado'));

// Si el popup se cierra por cualquier otro camino, el archivo cuenta como salteado: nada se da por guardado.
monitorEl.dialogo.addEventListener('close', () => {
  if (monitorDialogoResolver) monitorDialogoCerrar('salteado');
});

// Esc = "Saltear este archivo" (salvo mientras se guarda).
monitorEl.dialogo.addEventListener('cancel', e => {
  e.preventDefault();
  if (!monitorDialogoGuardando) monitorDialogoCerrar('salteado');
});

monitorEl.dialogoForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (monitorDialogoGuardando) return;
  if (!monitorEl.dialogoForm.reportValidity()) return;

  const cuerpo = {
    cliente: monitorEl.dialogoNombre.value.trim(),
    cuit: monitorEl.dialogoCuit.dataset.cuit,
    categoria: monitorEl.dialogoCategoria.value,
    fecha_inicio: monitorEl.dialogoInicio.value ? `${monitorEl.dialogoInicio.value}-01` : null,
  };
  if (!cuerpo.cliente) {
    monitorEl.dialogoNombre.value = '';
    monitorEl.dialogoForm.reportValidity();
    return;
  }

  monitorDialogoMensaje('');
  monitorDialogoBloquear(true);
  let data = null;
  let respOk = false;
  try {
    const r = await monitorFetchConLimite(monitorUrl('cliente'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    }, MONITOR_LIMITE_CLIENTE_MS, true);
    data = r.data;
    respOk = r.resp.ok;
  } catch (err) {
    data = null;
  }
  monitorDialogoBloquear(false);

  if (respOk && data && data.ok === true) {
    const guardado = data.cliente && data.cliente.cuit ? data.cliente : { ...cuerpo, activo: true };
    monitorDatos.clientes = monitorDatos.clientes.filter(c => String(c.cuit) !== String(guardado.cuit));
    monitorDatos.clientes.push({ calculos: {}, ...guardado });
    monitorDibujarChips();
    monitorDialogoCerrar('guardado');
    return;
  }
  if (data && data.ok === false && data.mensaje) {
    monitorDialogoMensaje(String(data.mensaje));
  } else {
    monitorDialogoMensaje('No se pudo guardar. Probá de nuevo.');
  }
});

// ------------------------------------------------------------
// Calcular: altas pendientes, después tandas de 10 archivos, de a una
// ------------------------------------------------------------

monitorEl.btnCalcular.addEventListener('click', monitorCalcular);

function monitorLeerBase64(archivo) {
  return new Promise((resolver, rechazar) => {
    const lector = new FileReader();
    lector.onload = () => {
      const texto = String(lector.result || '');
      resolver(texto.slice(texto.indexOf(',') + 1));
    };
    lector.onerror = () => rechazar(lector.error || new Error('No se pudo leer el archivo.'));
    lector.readAsDataURL(archivo);
  });
}

function monitorMostrarMensaje(texto) {
  monitorEl.mensaje.textContent = texto;
  monitorEl.mensaje.hidden = !texto;
}

// Bloque de progreso debajo de Calcular. paso vacío = se oculta.
function monitorMostrarProgreso(paso, listos = 0, total = 0) {
  monitorEl.progreso.hidden = !paso;
  monitorEl.progresoRelleno.classList.toggle('monitor-progreso-trabajando', Boolean(paso));
  if (!paso) return;
  monitorEl.progresoPaso.textContent = paso;
  monitorEl.progresoListos.textContent = `${listos} de ${total} listos`;
  monitorEl.progresoRelleno.style.width = `${total ? listos / total * 100 : 0}%`;
}

function monitorMarcarOcupado(ocupado) {
  monitorOcupado = ocupado;
  monitorEl.zonaDrop.classList.toggle('monitor-dropzone-bloqueada', ocupado);
  monitorDibujarChips();
}

async function monitorCalcular() {
  if (monitorOcupado || !monitorDatos) return;

  // Cada vez que se toca Calcular se arranca de cero con las listas de archivos.
  monitorCalculados = [];
  monitorNoCalculados = [];
  monitorMostrarMensaje('');
  monitorEl.calculadosDetalle.open = false;
  monitorDibujarCalculados();
  monitorDibujarNoCalculados();
  monitorMarcarOcupado(true);

  // 1. Altas: un popup por cada CUIT que no está cargado, de a uno.
  for (const c of monitorClasificar().filter(x => x.tipo === 'nuevo')) {
    const resultado = await monitorPedirAlta(c.archivo, c.cuit);
    if (resultado === 'salteado') {
      monitorArchivos = monitorArchivos.filter(a => a !== c.archivo);
      monitorDibujarChips();
    }
  }

  // 2. Tandas: solo los archivos de clientes cargados.
  const aMandar = monitorClasificar().filter(c => c.tipo === 'cliente').map(c => c.archivo);
  const total = aMandar.length;
  const tandas = Math.ceil(total / MONITOR_POR_TANDA);
  let fallo = false;

  for (let i = 0; i < total; i += MONITOR_POR_TANDA) {
    const numero = i / MONITOR_POR_TANDA + 1;
    const tanda = aMandar.slice(i, i + MONITOR_POR_TANDA);
    // "X de N listos" cuenta solo las tandas que ya terminaron bien.
    monitorMostrarProgreso(`Calculando tanda ${numero} de ${tandas}…`, i, total);

    let data = null;
    let respOk = false;
    try {
      const archivos = [];
      for (const archivo of tanda) archivos.push({ nombre: archivo.name, base64: await monitorLeerBase64(archivo) });
      const r = await monitorFetchConLimite(monitorUrl('calcular'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archivos }),
      }, MONITOR_LIMITE_TANDA_MS, true);
      data = r.data;
      respOk = r.resp.status === 200;
    } catch (err) {
      data = null;
    }

    if (!respOk || !data || data.ok !== true) {
      // Se para acá: esta tanda y las siguientes quedan en la lista para volver a calcular.
      monitorMostrarProgreso('');
      monitorMostrarMensaje(`No se pudo calcular la tanda ${numero}. Lo calculado antes quedó guardado. Volvé a tocar Calcular para los archivos que faltan.`);
      fallo = true;
      break;
    }

    monitorMostrarProgreso(`Calculando tanda ${numero} de ${tandas}…`, i + tanda.length, total);
    await monitorSacarChips(tanda);
    (Array.isArray(data.resultados) ? data.resultados : []).forEach(x => monitorCalculados.push({ nombre: x?.archivo, cliente: x?.cliente, periodo: x?.periodo_hasta }));
    (Array.isArray(data.errores) ? data.errores : []).forEach(x => monitorNoCalculados.push({ nombre: x?.nombre, motivo: x?.motivo }));
    (Array.isArray(data.desconocidos) ? data.desconocidos : []).forEach(x => monitorNoCalculados.push({ nombre: x?.nombre, motivo: 'CUIT no cargado' }));
  }

  if (!fallo && total > 0) monitorMostrarProgreso('Actualizando la tabla…', total, total);
  monitorMarcarOcupado(false);
  // La tabla pasa al período más nuevo que se acaba de calcular.
  const ultimoCalculado = monitorCalculados.map(x => x.periodo).filter(monitorPeriodoValido).sort().pop();
  if (ultimoCalculado) monitorElegirPeriodo(ultimoCalculado);
  if (total > 0 || fallo) await monitorCargarDatos();
  else monitorDibujarTodo();
  monitorMostrarProgreso('');
  // Si el foco quedó en un botón que se deshabilitó, vuelve a la elección de archivos.
  if (document.activeElement === document.body && !monitorEl.contenido.hidden) monitorEl.btnElegir.focus();
}

// Resumen en una línea; la lista de archivos queda cerrada adentro de "Ver los N archivos".
function monitorDibujarCalculados() {
  const n = monitorCalculados.length;
  const m = monitorNoCalculados.length;
  monitorEl.calculados.hidden = n === 0;
  // El mes va solo si todos se calcularon hasta el mismo.
  const periodos = [...new Set(monitorCalculados.map(x => x.periodo))];
  const hasta = periodos.length === 1 && monitorPeriodoValido(periodos[0]) ? ` hasta ${monitorMes(periodos[0])}` : '';
  monitorEl.resumenOk.textContent = `✓ ${n} ${n === 1 ? 'calculado' : 'calculados'}${hasta}`;
  monitorEl.resumenMal.textContent = m ? `· ${m} ${m === 1 ? 'no calculado' : 'no calculados'}` : '';
  monitorEl.calculadosVer.textContent = n === 1 ? 'Ver el archivo' : `Ver los ${n} archivos`;
  monitorEl.calculadosLista.innerHTML = monitorCalculados.map(x =>
    `<li><span class="monitor-no-calculado-archivo">${monitorEscapar(x.cliente || x.nombre || '—')}</span><span>Calculado hasta ${monitorEscapar(monitorMes(x.periodo))}</span></li>`
  ).join('');
}

function monitorDibujarNoCalculados() {
  const n = monitorNoCalculados.length;
  monitorEl.noCalculados.hidden = n === 0;
  monitorEl.noCalculadosTotal.textContent = n === 1 ? '1 archivo' : `${n} archivos`;
  monitorEl.noCalculadosLista.innerHTML = monitorNoCalculados.map(x =>
    `<li><span class="monitor-no-calculado-archivo">${monitorEscapar(x.nombre || '—')}</span><span>${monitorEscapar(x.motivo || '—')}</span></li>`
  ).join('');
}

// ------------------------------------------------------------
// Resultado: cifras y tabla del período elegido
// ------------------------------------------------------------

function monitorElegirPeriodo(periodo) {
  monitorEl.periodo.value = periodo;
  monitorEl.periodoNota.textContent = monitorTextoRango(periodo);
}

monitorElegirPeriodo(monitorPeriodoPorDefecto());
monitorEl.periodo.addEventListener('input', () => {
  monitorElegirPeriodo(monitorEl.periodo.value);
  monitorDibujarResultado();
});

// Período más nuevo calculado de un cliente, 'AAAA-MM' o null.
function monitorUltimoPeriodo(c) {
  return Object.keys(c.calculos || {}).sort().pop() || null;
}

function monitorFilas(periodo) {
  const topes = {};
  (monitorDatos.topes || []).forEach(t => { topes[t.categoria] = t.tope; });

  return (monitorDatos.clientes || []).filter(c => c.activo !== false).map(c => {
    const u = (c.calculos || {})[periodo] || null;
    const estado = !u ? MONITOR_SIN_ARCHIVO : (MONITOR_ESTADOS[u.estado] || MONITOR_ESTADO_VACIO);
    return { c, u, estado, tope: u ? u.tope : topes[c.categoria], porcentaje: u ? monitorNumero(u.porcentaje) : null };
  }).sort((a, b) =>
    a.estado.orden - b.estado.orden
    || (b.porcentaje ?? -Infinity) - (a.porcentaje ?? -Infinity)
    || String(a.c.cliente || '').localeCompare(String(b.c.cliente || ''), 'es')
  );
}

// Grupo de cada fila para las cifras y su filtro: 'pasan', 'cerca', 'sin' u 'otros'.
// Única lista de estados por grupo: la usan las cuentas de las cifras y el filtro de la tabla.
function monitorGrupo(fila) {
  if (!fila.u) return 'sin';
  if (['pasa', 'excluido', 'queda_en_K'].includes(fila.u.estado)) return 'pasan';
  if (fila.u.estado === 'cerca') return 'cerca';
  return 'otros';
}

// Minúsculas y sin tildes, para buscar sin distinguir.
function monitorNormalizar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// La búsqueda mira el nombre y el CUIT; con 4 dígitos o más, también solo los dígitos del CUIT.
function monitorCoincide(fila, busqueda) {
  const texto = monitorNormalizar(busqueda.trim());
  if (!texto) return true;
  const cuit = String(fila.c.cuit || '');
  if (monitorNormalizar(`${fila.c.cliente} ${cuit} ${monitorCuit(cuit)}`).includes(texto)) return true;
  const digitos = texto.replace(/\D/g, '');
  return digitos.length >= 4 && cuit.replace(/\D/g, '').includes(digitos);
}

const MONITOR_FILTRO_ENTRE = { pasan: ' entre los que pasan el tope', cerca: ' entre los de 80 % o más', sin: ' entre los sin cálculo' };
const MONITOR_FILTRO_VACIO = { pasan: 'Ningún cliente pasa el tope.', cerca: 'Ningún cliente está en 80 % o más.', sin: 'Todos los clientes tienen cálculo de este período.' };

function monitorDibujarResultado() {
  if (!monitorDatos) return;
  const periodo = monitorEl.periodo.value;
  const valido = monitorPeriodoValido(periodo);
  const filas = valido ? monitorFilas(periodo).map(f => ({ ...f, grupo: monitorGrupo(f) })) : [];

  // Las cifras cuentan siempre a todos los clientes del período, no solo a los filtrados.
  const cuenta = { todos: filas.length, pasan: 0, cerca: 0, sin: 0, otros: 0 };
  filas.forEach(f => { cuenta[f.grupo] += 1; });
  if (monitorFiltro !== 'todos' && !cuenta[monitorFiltro]) monitorFiltro = 'todos';

  // Al redibujar las cifras se conserva el foco en la que lo tenía (teclado).
  const enfocada = monitorEl.cifras.contains(document.activeElement) ? document.activeElement.dataset.filtro : null;
  const cifra = (filtro, etiqueta, tono) => {
    const activa = monitorFiltro === filtro;
    const apagada = filtro !== 'todos' && !cuenta[filtro];
    return `<button type="button" class="monitor-cifra${tono ? ` monitor-cifra-${tono}` : ''}${activa ? ' monitor-cifra-activa' : ''}" data-filtro="${filtro}" aria-pressed="${activa}"${apagada ? ' disabled' : ''}>`
      + `<span class="monitor-cifra-etiqueta">${etiqueta}</span><span class="monitor-cifra-valor">${cuenta[filtro]}</span></button>`;
  };
  monitorEl.cifras.innerHTML =
    cifra('todos', 'Clientes') +
    cifra('pasan', 'Pasan el tope', 'error') +
    cifra('cerca', '80 % o más', 'alerta') +
    cifra('sin', `Sin cálculo de ${valido ? monitorMes(periodo) : '—'}`);
  if (enfocada) {
    const boton = monitorEl.cifras.querySelector(`[data-filtro="${enfocada}"]`);
    (boton && !boton.disabled ? boton : monitorEl.cifras.querySelector('[data-filtro="todos"]')).focus();
  }

  monitorDibujarAvisos(filas);

  const busqueda = monitorEl.buscar.value;
  const hayBusqueda = busqueda.trim() !== '';
  const visibles = filas.filter(f => (monitorFiltro === 'todos' || f.grupo === monitorFiltro) && monitorCoincide(f, busqueda));

  if (!valido) monitorEl.contador.textContent = '';
  else if (!hayBusqueda && monitorFiltro === 'todos') monitorEl.contador.textContent = filas.length === 1 ? '1 cliente' : `${filas.length} clientes`;
  else monitorEl.contador.textContent = `${visibles.length} de ${filas.length}`;

  if (!visibles.length) {
    let texto;
    if (!valido) texto = 'Elegí el período.';
    else if (!filas.length) texto = 'No hay clientes activos.';
    else if (hayBusqueda) texto = `Ningún cliente coincide con «${busqueda.trim()}»${MONITOR_FILTRO_ENTRE[monitorFiltro] || ''}.`;
    else texto = MONITOR_FILTRO_VACIO[monitorFiltro];
    monitorEl.tablaCuerpo.innerHTML = `<tr><td colspan="7" class="monitor-vacio">${monitorEscapar(texto)}</td></tr>`;
    return;
  }
  monitorEl.tablaCuerpo.innerHTML = visibles.map(monitorFilaHtml).join('');
}

// Tocar una cifra pone su filtro; tocar la misma otra vez, o "Clientes", vuelve a todos.
monitorEl.cifras.addEventListener('click', e => {
  const boton = e.target.closest('button[data-filtro]');
  if (!boton || boton.disabled) return;
  const filtro = boton.dataset.filtro;
  monitorFiltro = filtro === 'todos' || filtro === monitorFiltro ? 'todos' : filtro;
  monitorDibujarResultado();
});

monitorEl.buscar.addEventListener('input', monitorDibujarResultado);

// Escape vacía la búsqueda.
monitorEl.buscar.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !monitorEl.buscar.value) return;
  e.preventDefault();
  monitorEl.buscar.value = '';
  monitorDibujarResultado();
});

// ---------- Avisos ----------
// Los avisos llegan de n8n en calculos[período].avisos; acá solo se juntan los de todos los clientes del período
// (sin mirar filtro ni búsqueda), en el orden de la tabla, y se muestran de a uno.

const MONITOR_AVISOS_CADA_MS = 4000;
const MONITOR_SENAL_MS = 3000;

let monitorAvisos = [];           // { cliente, cuit, texto, u } (u: el cálculo del período, para cerrar el aviso)
let monitorAvisosClave = '';      // para no rehacer el recuadro si los avisos no cambiaron
let monitorAvisoActual = 0;
let monitorAvisosTimer = null;
let monitorAvisosMouse = false;   // el mouse está sobre el recuadro
let monitorAvisosFoco = false;    // el foco del teclado está adentro
let monitorSenalTimer = null;

// Avisos que se ven de un cálculo: los que mandó n8n menos los que alguien del estudio ya cerró.
function monitorAvisosVisibles(u) {
  if (!u || !Array.isArray(u.avisos)) return [];
  const cerrados = Array.isArray(u.avisos_cerrados) ? u.avisos_cerrados : [];
  return u.avisos.filter(texto => !cerrados.includes(texto));
}

function monitorDibujarAvisos(filas) {
  const avisos = [];
  filas.forEach(f => {
    monitorAvisosVisibles(f.u).forEach(texto => avisos.push({ cliente: f.c.cliente, cuit: String(f.c.cuit), texto, u: f.u }));
  });
  const clave = JSON.stringify(avisos.map(a => [a.cuit, a.texto]));
  if (clave === monitorAvisosClave) {
    monitorAvisos = avisos; // mismos avisos, pero con los cálculos recién llegados (la ✕ tiene que tocar esos)
    return;
  }

  // Si el aviso que se estaba mostrando sigue existiendo, se queda en ese; si no, vuelve al primero.
  const anterior = monitorAvisos[monitorAvisoActual];
  const sigue = anterior ? avisos.findIndex(a => a.cuit === anterior.cuit && a.texto === anterior.texto) : -1;
  monitorAvisos = avisos;
  monitorAvisosClave = clave;
  monitorAvisoActual = Math.max(0, sigue);
  clearInterval(monitorAvisosTimer);

  const caja = monitorEl.avisos;
  if (!avisos.length) {
    caja.hidden = true;
    caja.innerHTML = '';
    monitorAvisosFoco = false;
    return;
  }

  const e = monitorEscapar;
  // Todos los textos van superpuestos en la misma celda: la barra toma el alto del más largo y no salta.
  const textos = avisos.map((a, i) =>
    `<span class="monitor-aviso-texto"${i === monitorAvisoActual ? '' : ' data-oculto'}><b>${e(a.cliente)}</b> · ${e(a.texto)}</span>`).join('');
  caja.innerHTML = `<div class="monitor-avisos-titulo">Avisos <span>${avisos.length}</span></div>
    <div class="monitor-aviso-barra">
      <button type="button" class="monitor-aviso-ir"><span class="monitor-aviso-icono" aria-hidden="true">⚠</span><span class="monitor-aviso-textos">${textos}</span></button>
      <button type="button" class="monitor-aviso-cerrar" title="Cerrar aviso"${monitorAvisoEnviando ? ' aria-disabled="true"' : ''} aria-label="${e(`Cerrar este aviso de ${avisos[monitorAvisoActual].cliente}`)}">✕</button>
    </div>
    ${avisos.length > 1 ? '<div class="monitor-avisos-pie"><button type="button" data-mover="-1">Anterior</button><button type="button" data-mover="1">Siguiente</button></div>' : ''}`;
  caja.hidden = false;
  monitorAvisosFoco = caja.contains(document.activeElement);

  if (avisos.length > 1) {
    monitorAvisosTimer = setInterval(() => {
      if (!monitorAvisosMouse && !monitorAvisosFoco && !monitorMenosMovimiento.matches) monitorMostrarAviso(monitorAvisoActual + 1);
    }, MONITOR_AVISOS_CADA_MS);
  }
}

function monitorMostrarAviso(indice) {
  const n = monitorAvisos.length;
  monitorAvisoActual = ((indice % n) + n) % n;
  monitorEl.avisos.querySelector('.monitor-aviso-cerrar')
    .setAttribute('aria-label', `Cerrar este aviso de ${monitorAvisos[monitorAvisoActual].cliente}`);
  monitorEl.avisos.querySelectorAll('.monitor-aviso-texto').forEach((t, i) => {
    const visible = i === monitorAvisoActual;
    t.toggleAttribute('data-oculto', !visible);
    t.classList.remove('monitor-aviso-entra');
    if (visible && !monitorMenosMovimiento.matches) {
      void t.offsetWidth; // reinicia la animación de entrada
      t.classList.add('monitor-aviso-entra');
    }
  });
}

// Tocar el aviso lleva a la fila del cliente: si está oculta por el filtro o la búsqueda, se sacan.
function monitorIrACliente(cuit) {
  const buscarFila = () => [...monitorEl.tablaCuerpo.querySelectorAll('tr[data-cuit]')].find(tr => tr.dataset.cuit === cuit);
  let fila = buscarFila();
  if (!fila) {
    monitorFiltro = 'todos';
    monitorEl.buscar.value = '';
    monitorDibujarResultado();
    fila = buscarFila();
  }
  if (!fila) return;
  fila.scrollIntoView({ block: 'center', behavior: monitorMenosMovimiento.matches ? 'auto' : 'smooth' });
  clearTimeout(monitorSenalTimer);
  monitorEl.tablaCuerpo.querySelectorAll('.monitor-fila-senalada').forEach(tr => tr.classList.remove('monitor-fila-senalada'));
  void fila.offsetWidth;
  fila.classList.add('monitor-fila-senalada');
  monitorSenalTimer = setTimeout(() => fila.classList.remove('monitor-fila-senalada'), MONITOR_SENAL_MS);
}

monitorEl.avisos.addEventListener('click', e => {
  const mover = e.target.closest('[data-mover]');
  if (mover) {
    monitorMostrarAviso(monitorAvisoActual + Number(mover.dataset.mover));
    return;
  }
  if (e.target.closest('.monitor-aviso-cerrar')) {
    if (!monitorAvisoEnviando) monitorCerrarAviso(monitorAvisos[monitorAvisoActual]);
    return;
  }
  if (e.target.closest('.monitor-aviso-ir')) monitorIrACliente(monitorAvisos[monitorAvisoActual].cuit);
});

// ---------- Cerrar un aviso ----------
// Cerrado para todo el estudio: se guarda en Supabase (monotributo-aviso). Se saca de la vista al tocar la ✕;
// si el servidor no lo confirma, vuelve a su lugar y sale el mensaje. Mientras se envía, la ✕ queda desactivada
// (aria-disabled y no disabled, para que el foco pueda quedarse en ella).

const MONITOR_AVISO_ERROR = 'No se pudo cerrar el aviso. Probá de nuevo.';
const MONITOR_AVISO_ERROR_MS = 5000;
let monitorAvisoEnviando = false;

function monitorMarcarEnviandoAviso(enviando) {
  monitorAvisoEnviando = enviando;
  monitorEl.avisos.querySelector('.monitor-aviso-cerrar')?.toggleAttribute('aria-disabled', enviando);
}

async function monitorCerrarAviso(aviso) {
  const { u, texto } = aviso;
  monitorMarcarEnviandoAviso(true);

  // Se pasa al aviso siguiente: queda como "actual" y el redibujo lo conserva.
  monitorAvisoActual = (monitorAvisoActual + 1) % monitorAvisos.length;
  if (!Array.isArray(u.avisos_cerrados)) u.avisos_cerrados = [];
  u.avisos_cerrados.push(texto);
  monitorDibujarResultado();
  (monitorAvisos.length ? monitorEl.avisos.querySelector('.monitor-aviso-cerrar') : monitorEl.buscar).focus();

  let ok = false;
  try {
    const r = await monitorFetchConLimite(monitorUrl('aviso'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cliente_id: u.cliente_id, periodo: u.periodo_hasta, texto }),
    }, MONITOR_LIMITE_CLIENTE_MS, true);
    ok = r.resp.ok && r.data && r.data.ok === true;
  } catch (err) {
    ok = false;
  }
  monitorMarcarEnviandoAviso(false);
  if (ok) return;

  // Vuelve a su lugar y se muestra; si el foco estaba en los avisos (o se perdió al redibujar), queda en su ✕.
  const focoEnAvisos = monitorEl.avisos.contains(document.activeElement) || document.activeElement === document.body;
  u.avisos_cerrados = u.avisos_cerrados.filter(t => t !== texto);
  monitorDibujarResultado();
  const indice = monitorAvisos.findIndex(a => a.u === u && a.texto === texto);
  if (indice >= 0) monitorMostrarAviso(indice);
  if (focoEnAvisos) monitorEl.avisos.querySelector('.monitor-aviso-cerrar')?.focus();
  monitorMostrarMensaje(MONITOR_AVISO_ERROR);
  setTimeout(() => { if (monitorEl.mensaje.textContent === MONITOR_AVISO_ERROR) monitorMostrarMensaje(''); }, MONITOR_AVISO_ERROR_MS);
}

// ---------- Popup de avisos de un cliente ----------
// Tocar "⚠ N aviso(s)" en la fila muestra esos avisos al lado de la marca. Se cierra con ✕, Escape o tocando afuera.

let monitorAvisoPopupMarca = null;   // la marca que abrió el popup (el foco vuelve ahí)
let monitorAvisoPopupDeEsaMarca = false; // al apretar la marca, el popup ya estaba abierto por ella: el toque lo cierra y no lo reabre

function monitorAbrirAvisoPopup(marca) {
  const fila = marca.closest('tr[data-cuit]');
  const avisos = monitorAvisos.filter(a => a.cuit === fila.dataset.cuit);
  if (!avisos.length) return;
  const e = monitorEscapar;
  monitorEl.avisoPopupTitulo.textContent = avisos[0].cliente;
  monitorEl.avisoPopupLista.innerHTML = avisos.map(a => `<li>${e(a.texto)}</li>`).join('');
  monitorAvisoPopupMarca = marca;
  const popup = monitorEl.avisoPopup;
  popup.showPopover();
  // Debajo de la marca; si no entra, arriba. Siempre dentro de la pantalla.
  const m = marca.getBoundingClientRect();
  const p = popup.getBoundingClientRect();
  const borde = 8;
  const left = Math.max(borde, Math.min(m.left, window.innerWidth - p.width - borde));
  let top = m.bottom + 6;
  if (top + p.height > window.innerHeight - borde) top = Math.max(borde, m.top - p.height - 6);
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
  popup.focus();
}

// Se mira al apretar, antes de que tocar afuera cierre el popup.
monitorEl.tablaCuerpo.addEventListener('pointerdown', e => {
  const marca = e.target.closest('.monitor-aviso-marca');
  monitorAvisoPopupDeEsaMarca = !!marca && marca === monitorAvisoPopupMarca && monitorEl.avisoPopup.matches(':popover-open');
}, true);

monitorEl.tablaCuerpo.addEventListener('click', e => {
  const marca = e.target.closest('.monitor-aviso-marca');
  if (!marca) return;
  const deEsaMarca = monitorAvisoPopupDeEsaMarca;
  monitorAvisoPopupDeEsaMarca = false;
  if (deEsaMarca) {
    if (monitorEl.avisoPopup.matches(':popover-open')) monitorEl.avisoPopup.hidePopover();
    return;
  }
  monitorAbrirAvisoPopup(marca);
});

monitorEl.avisoPopup.addEventListener('toggle', e => {
  if (e.newState !== 'closed') return;
  const marca = monitorAvisoPopupMarca;
  if (marca && marca.isConnected && (!document.activeElement || document.activeElement === document.body || monitorEl.avisoPopup.contains(document.activeElement))) marca.focus();
});

// Si la página se mueve, el popup quedaría lejos de su marca: se cierra.
window.addEventListener('scroll', () => { if (monitorEl.avisoPopup.matches(':popover-open')) monitorEl.avisoPopup.hidePopover(); }, { passive: true });
window.addEventListener('resize', () => { if (monitorEl.avisoPopup.matches(':popover-open')) monitorEl.avisoPopup.hidePopover(); });

// Se frena mientras el mouse está encima o el foco del teclado está adentro.
monitorEl.avisos.addEventListener('mouseenter', () => { monitorAvisosMouse = true; });
monitorEl.avisos.addEventListener('mouseleave', () => { monitorAvisosMouse = false; });
monitorEl.avisos.addEventListener('focusin', () => { monitorAvisosFoco = true; });
monitorEl.avisos.addEventListener('focusout', e => { monitorAvisosFoco = monitorEl.avisos.contains(e.relatedTarget); });

function monitorFilaHtml({ c, u, estado, tope, porcentaje }) {
  const e = monitorEscapar;
  let sub = monitorCuit(c.cuit);
  if (u) sub += ` · ${monitorMes(u.desde)} a ${monitorMes(u.hasta)}`;
  let debajo = `<div class="monitor-sub">${e(sub)}</div>`;
  const ultimoPeriodo = monitorUltimoPeriodo(c);
  if (!u && ultimoPeriodo) {
    debajo += `<div class="monitor-sub">Último cálculo: ${e(monitorMes(ultimoPeriodo))}</div>`;
  }
  const avisosVisibles = monitorAvisosVisibles(u).length;
  if (avisosVisibles) {
    debajo += `<button type="button" class="monitor-aviso-marca" aria-haspopup="dialog">⚠ ${avisosVisibles === 1 ? '1 aviso' : `${avisosVisibles} avisos`}</button>`;
  }

  let facturado = '—';
  if (u) {
    facturado = u.anualizado
      ? `${e(monitorPesos(u.base_tope))}<div class="monitor-sub">Anualizado: ${e(monitorNumero(u.meses) ?? '—')} meses, ${e(monitorPesos(u.neto))} facturado</div>`
      : e(monitorPesos(u.neto));
  }

  let pct = '—';
  if (u && porcentaje !== null) {
    pct = `<div class="monitor-pct monitor-tono-${estado.tono}">
      <span class="monitor-num">${e(monitorPorcentaje(porcentaje))}</span>
      <span class="monitor-barra" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, porcentaje))}%"></span></span>
    </div>`;
  }

  let corresponde = '—';
  if (u) {
    const actual = u.categoria_actual || c.categoria;
    if (u.categoria_corresponde === null) corresponde = '<strong>Supera K</strong>';
    else if (u.categoria_corresponde) {
      corresponde = u.categoria_corresponde !== actual ? `<strong>${e(u.categoria_corresponde)}</strong>` : e(u.categoria_corresponde);
    }
  }

  return `<tr data-cuit="${e(c.cuit)}">
    <td class="monitor-col-cliente"><div class="monitor-nombre">${e(c.cliente)}</div>${debajo}</td>
    <td>${e(c.categoria || '—')}</td>
    <td class="monitor-num">${facturado}</td>
    <td class="monitor-num">${e(monitorPesos(tope))}</td>
    <td>${pct}</td>
    <td>${corresponde}</td>
    <td><span class="monitor-estado monitor-tono-${estado.tono}">${e(estado.texto)}</span></td>
  </tr>`;
}

monitorCargarDatos();
