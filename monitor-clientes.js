// Clientes del monitor: agregar, editar, dar de baja y reactivar clientes del Monitor de topes.
// Lee y guarda por los mismos webhooks de n8n que monitor.js (datos y cliente).

const MONITOR_URL_BASE = 'https://fede123.app.n8n.cloud/webhook';
const MONITOR_RUTAS = { datos: 'monotributo-datos', calcular: 'monotributo-calcular', cliente: 'monotributo-cliente', aviso: 'monotributo-aviso' };

const MONITOR_LIMITE_DATOS_MS = 30000;
const MONITOR_LIMITE_CLIENTE_MS = 30000;
const MONITOR_CATEGORIAS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
const MONITOR_CLIENTES_OK_MS = 6000;

const monitorClientesEl = {
  cargando: document.getElementById('monitor-clientes-cargando'),
  errorCarga: document.getElementById('monitor-clientes-error-carga'),
  contenido: document.getElementById('monitor-clientes-contenido'),
  total: document.getElementById('monitor-clientes-total'),
  ok: document.getElementById('monitor-clientes-ok'),
  error: document.getElementById('monitor-clientes-error'),
  buscar: document.getElementById('monitor-clientes-buscar'),
  contador: document.getElementById('monitor-clientes-contador'),
  agregar: document.getElementById('monitor-clientes-agregar'),
  cuerpo: document.getElementById('monitor-clientes-cuerpo'),
  bajas: document.getElementById('monitor-clientes-bajas'),
  bajasTitulo: document.getElementById('monitor-clientes-bajas-titulo'),
  bajasLista: document.getElementById('monitor-clientes-bajas-lista'),
  dialogo: document.getElementById('monitor-clientes-dialogo'),
  form: document.getElementById('monitor-clientes-form'),
  titulo: document.getElementById('monitor-clientes-dialogo-titulo'),
  nombre: document.getElementById('monitor-clientes-nombre'),
  cuit: document.getElementById('monitor-clientes-cuit'),
  categoria: document.getElementById('monitor-clientes-categoria'),
  inicio: document.getElementById('monitor-clientes-inicio'),
  mensaje: document.getElementById('monitor-clientes-dialogo-mensaje'),
  pie: document.getElementById('monitor-clientes-pie'),
  baja: document.getElementById('monitor-clientes-baja'),
  cancelar: document.getElementById('monitor-clientes-cancelar'),
  guardar: document.getElementById('monitor-clientes-guardar'),
  confirmar: document.getElementById('monitor-clientes-confirmar'),
  confirmarTexto: document.getElementById('monitor-clientes-confirmar-texto'),
  noBaja: document.getElementById('monitor-clientes-no-baja'),
  siBaja: document.getElementById('monitor-clientes-si-baja'),
};

let monitorClientesActivos = [];   // clientes activos tal como llegan de n8n
let monitorClientesBajas = [];     // clientes dados de baja
let monitorClientesEditando = null; // cliente que se edita, o null si se agrega
let monitorClientesOrigen = null;   // botón que abrió el popup, para devolverle el foco
let monitorClientesEnviando = false;
let monitorClientesOkTimer = null;

// ------------------------------------------------------------
// Utilidades (mismas reglas que monitor.js)
// ------------------------------------------------------------

function monitorClientesEscapar(texto) {
  const d = document.createElement('div');
  d.textContent = texto == null ? '' : String(texto);
  return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// fetch con tiempo límite; data queda en null cuando la respuesta no es JSON.
async function monitorClientesFetch(url, opciones, limiteMs) {
  await window.sesionLista; // el tiempo límite corre recién después del ingreso
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limiteMs);
  try {
    const resp = await sesionFetch(url, { ...opciones, signal: ctrl.signal });
    let data = null;
    try {
      data = await resp.json();
    } catch (errJson) {
      if (errJson.name === 'AbortError') throw errJson;
      data = null;
    }
    return { resp, data };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Se agotó el tiempo de espera del servidor.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function monitorClientesUrl(ruta) {
  return `${MONITOR_URL_BASE}/${MONITOR_RUTAS[ruta]}`;
}

function monitorClientesCuit(cuit) {
  const s = String(cuit || '').replace(/\D/g, '');
  return s.length === 11 ? `${s.slice(0, 2)}-${s.slice(2, 10)}-${s.slice(10)}` : String(cuit || '');
}

// 11 números con dígito verificador correcto. Copia de balancesCuitValido (balances.js): misma regla que n8n.
function monitorClientesCuitValido(texto) {
  const n = String(texto || '').replace(/\D/g, '');
  if (n.length !== 11) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((acc, p, i) => acc + p * Number(n[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 11) dv = 0;
  if (dv === 10) dv = 9;
  return dv === Number(n[10]);
}

// "2026-11" o "2026-11-30" → "11/2026"
function monitorClientesMes(fecha) {
  const m = /^(\d{4})-(\d{2})/.exec(String(fecha || ''));
  return m ? `${m[2]}/${m[1]}` : '—';
}

// Minúsculas y sin tildes, para buscar sin distinguir.
function monitorClientesNormalizar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// La búsqueda mira el nombre y el CUIT; con 4 dígitos o más, también solo los dígitos del CUIT.
function monitorClientesCoincide(c, busqueda) {
  const texto = monitorClientesNormalizar(busqueda.trim());
  if (!texto) return true;
  const cuit = String(c.cuit || '');
  if (monitorClientesNormalizar(`${c.cliente} ${cuit} ${monitorClientesCuit(cuit)}`).includes(texto)) return true;
  const digitos = texto.replace(/\D/g, '');
  return digitos.length >= 4 && cuit.replace(/\D/g, '').includes(digitos);
}

const monitorClientesPorNombre = (a, b) => String(a.cliente || '').localeCompare(String(b.cliente || ''), 'es');

// Período más nuevo calculado de un cliente, 'AAAA-MM' o null.
function monitorClientesUltimoCalculo(c) {
  return Object.keys(c.calculos || {}).sort().pop() || null;
}

// ------------------------------------------------------------
// Cargar y dibujar
// ------------------------------------------------------------

async function monitorClientesCargar() {
  let ok = false;
  try {
    const { resp, data } = await monitorClientesFetch(monitorClientesUrl('datos'), { method: 'GET' }, MONITOR_LIMITE_DATOS_MS);
    if (resp.ok && data && Array.isArray(data.clientes)) {
      monitorClientesActivos = data.clientes.filter(c => c.activo !== false).sort(monitorClientesPorNombre);
      monitorClientesBajas = (Array.isArray(data.clientes_baja) ? data.clientes_baja : []).slice().sort(monitorClientesPorNombre);
      ok = true;
    }
  } catch (err) {
    ok = false;
  }

  monitorClientesEl.cargando.hidden = true;
  if (!ok) {
    monitorClientesActivos = [];
    monitorClientesBajas = [];
    monitorClientesEl.contenido.hidden = true;
    monitorClientesEl.errorCarga.innerHTML = 'No se pudieron cargar los clientes. <button type="button" class="monitor-reintentar">Reintentar</button>';
    monitorClientesEl.errorCarga.hidden = false;
    return false;
  }
  monitorClientesEl.errorCarga.hidden = true;
  monitorClientesEl.contenido.hidden = false;
  monitorClientesDibujar();
  return true;
}

// "Reintentar" del cartel de error: vuelve a pedir los datos (el listener se pone una sola vez).
monitorClientesEl.errorCarga.addEventListener('click', async e => {
  if (!e.target.closest('.monitor-reintentar')) return;
  monitorClientesEl.errorCarga.hidden = true;
  monitorClientesEl.cargando.hidden = false;
  const ok = await monitorClientesCargar();
  if (ok) monitorClientesEl.agregar.focus();
  else monitorClientesEl.errorCarga.querySelector('.monitor-reintentar')?.focus();
});

function monitorClientesDibujar() {
  const total = monitorClientesActivos.length;
  monitorClientesEl.total.textContent = total === 1 ? '1 activo' : `${total} activos`;

  const busqueda = monitorClientesEl.buscar.value;
  const filas = monitorClientesActivos.filter(c => monitorClientesCoincide(c, busqueda));
  monitorClientesEl.contador.textContent = busqueda.trim() ? `${filas.length} de ${total}` : '';

  if (!filas.length) {
    const texto = busqueda.trim() ? 'Ningún cliente coincide con la búsqueda.' : 'No hay clientes activos.';
    monitorClientesEl.cuerpo.innerHTML = `<tr><td colspan="5" class="monitor-vacio">${texto}</td></tr>`;
  } else {
    monitorClientesEl.cuerpo.innerHTML = filas.map(c => {
      const ultimo = monitorClientesUltimoCalculo(c);
      return `<tr>
        <td><div class="monitor-nombre">${monitorClientesEscapar(c.cliente)}</div><div class="monitor-sub">${monitorClientesEscapar(monitorClientesCuit(c.cuit))}</div></td>
        <td>${monitorClientesEscapar(c.categoria || '—')}</td>
        <td>${monitorClientesMes(c.fecha_inicio)}</td>
        <td>${ultimo ? monitorClientesMes(ultimo) : '—'}</td>
        <td class="monitor-clientes-col-editar"><button type="button" class="monitor-clientes-editar" data-cuit="${monitorClientesEscapar(c.cuit)}" aria-label="Editar ${monitorClientesEscapar(c.cliente)}" title="Editar cliente">✎</button></td>
      </tr>`;
    }).join('');
  }

  monitorClientesEl.bajas.hidden = !monitorClientesBajas.length;
  monitorClientesEl.bajasTitulo.textContent = `Dados de baja (${monitorClientesBajas.length})`;
  monitorClientesEl.bajasLista.innerHTML = monitorClientesBajas.map(c => `<li>
      <span class="monitor-no-calculado-archivo">${monitorClientesEscapar(c.cliente)} · ${monitorClientesEscapar(monitorClientesCuit(c.cuit))}</span>
      <button type="button" class="monitor-clientes-reactivar" data-cuit="${monitorClientesEscapar(c.cuit)}">Reactivar</button>
    </li>`).join('');
}

// fijo: el mensaje no se va solo (hay algo para hacer, como recalcular).
function monitorClientesMostrarOk(texto, fijo = false) {
  clearTimeout(monitorClientesOkTimer);
  monitorClientesEl.error.hidden = true;
  monitorClientesEl.ok.textContent = texto;
  monitorClientesEl.ok.hidden = false;
  if (!fijo) monitorClientesOkTimer = setTimeout(() => { monitorClientesEl.ok.hidden = true; }, MONITOR_CLIENTES_OK_MS);
}

function monitorClientesMostrarError(texto) {
  clearTimeout(monitorClientesOkTimer);
  monitorClientesEl.ok.hidden = true;
  monitorClientesEl.error.textContent = texto;
  monitorClientesEl.error.hidden = false;
}

// Después de guardar: volver a pedir los datos y dejar el foco en un lugar que siga existiendo.
async function monitorClientesRecargar(textoOk, cuitFoco, fijo = false) {
  const ok = await monitorClientesCargar();
  if (!ok) return;
  monitorClientesMostrarOk(textoOk, fijo);
  const boton = cuitFoco
    ? [...monitorClientesEl.cuerpo.querySelectorAll('.monitor-clientes-editar')].find(b => b.dataset.cuit === String(cuitFoco))
    : null;
  (boton || monitorClientesEl.agregar).focus();
}

// Guarda un cliente en n8n. Devuelve { ok: true } o { ok: false, mensaje }.
async function monitorClientesEnviar(cuerpo) {
  try {
    const { resp, data } = await monitorClientesFetch(monitorClientesUrl('cliente'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    }, MONITOR_LIMITE_CLIENTE_MS);
    if (resp.ok && data && data.ok === true) return { ok: true };
    if (data && data.ok === false && data.mensaje) return { ok: false, mensaje: String(data.mensaje) };
  } catch (err) {
    // cae al mensaje genérico
  }
  return { ok: false, mensaje: 'No se pudo guardar. Probá de nuevo.' };
}

// Datos actuales de un cliente, para darlo de baja o reactivarlo sin cambiar nada más.
function monitorClientesDatosActuales(c) {
  return { cliente: c.cliente, cuit: String(c.cuit), categoria: c.categoria, fecha_inicio: c.fecha_inicio || null };
}

monitorClientesEl.buscar.addEventListener('input', monitorClientesDibujar);

// ------------------------------------------------------------
// Popup agregar / editar / dar de baja
// ------------------------------------------------------------

MONITOR_CATEGORIAS.forEach(cat => monitorClientesEl.categoria.add(new Option(cat, cat)));

function monitorClientesAbrir(cliente, origen) {
  monitorClientesEditando = cliente;
  monitorClientesOrigen = origen;
  const editar = !!cliente;
  monitorClientesEl.titulo.textContent = editar ? 'Editar cliente' : 'Agregar cliente';
  monitorClientesEl.nombre.value = editar ? cliente.cliente || '' : '';
  monitorClientesEl.cuit.value = editar ? monitorClientesCuit(cliente.cuit) : '';
  monitorClientesEl.cuit.readOnly = editar;
  monitorClientesEl.cuit.tabIndex = editar ? -1 : 0;
  monitorClientesEl.cuit.title = editar ? 'El CUIT no se cambia.' : '';
  monitorClientesEl.categoria.value = editar ? cliente.categoria || '' : '';
  monitorClientesEl.inicio.value = editar && cliente.fecha_inicio ? String(cliente.fecha_inicio).slice(0, 7) : '';
  monitorClientesEl.baja.hidden = !editar;
  monitorClientesEl.pie.hidden = false;
  monitorClientesEl.confirmar.hidden = true;
  monitorClientesDialogoMensaje('');
  monitorClientesBloquear(false);
  monitorClientesEl.dialogo.showModal();
  monitorClientesEl.nombre.focus();
}

function monitorClientesCerrar() {
  if (monitorClientesEl.dialogo.open) monitorClientesEl.dialogo.close();
}

function monitorClientesDialogoMensaje(texto) {
  monitorClientesEl.mensaje.textContent = texto;
  monitorClientesEl.mensaje.hidden = !texto;
}

function monitorClientesBloquear(bloquear) {
  monitorClientesEnviando = bloquear;
  [monitorClientesEl.guardar, monitorClientesEl.cancelar, monitorClientesEl.baja, monitorClientesEl.noBaja, monitorClientesEl.siBaja]
    .forEach(b => { b.disabled = bloquear; });
  monitorClientesEl.guardar.textContent = bloquear && !monitorClientesEl.pie.hidden ? 'Guardando…' : 'Guardar';
  monitorClientesEl.siBaja.textContent = bloquear && !monitorClientesEl.confirmar.hidden ? 'Dando de baja…' : 'Dar de baja';
}

monitorClientesEl.agregar.addEventListener('click', () => monitorClientesAbrir(null, monitorClientesEl.agregar));

monitorClientesEl.cuerpo.addEventListener('click', e => {
  const boton = e.target.closest('.monitor-clientes-editar');
  if (!boton) return;
  const cliente = monitorClientesActivos.find(c => String(c.cuit) === boton.dataset.cuit);
  if (cliente) monitorClientesAbrir(cliente, boton);
});

monitorClientesEl.cancelar.addEventListener('click', monitorClientesCerrar);

// Esc cierra, salvo mientras se guarda.
monitorClientesEl.dialogo.addEventListener('cancel', e => {
  if (monitorClientesEnviando) e.preventDefault();
});

monitorClientesEl.dialogo.addEventListener('close', () => {
  const origen = monitorClientesOrigen;
  monitorClientesOrigen = null;
  if (origen && origen.isConnected) origen.focus();
});

monitorClientesEl.form.addEventListener('submit', async e => {
  e.preventDefault();
  if (monitorClientesEnviando) return;

  const editar = !!monitorClientesEditando;
  const cliente = monitorClientesEl.nombre.value.trim();
  const cuit = editar ? String(monitorClientesEditando.cuit) : monitorClientesEl.cuit.value.replace(/[\s-]/g, '');
  const categoria = monitorClientesEl.categoria.value;

  if (!cliente) { monitorClientesDialogoMensaje('Falta el nombre del cliente.'); monitorClientesEl.nombre.focus(); return; }
  if (!/^\d{11}$/.test(cuit)) { monitorClientesDialogoMensaje('El CUIT tiene que tener 11 números.'); monitorClientesEl.cuit.focus(); return; }
  // Solo en el alta: al editar, el CUIT no se cambia (y puede haber alguno viejo cargado sin esta regla).
  if (!editar && !monitorClientesCuitValido(cuit)) { monitorClientesDialogoMensaje('El dígito verificador no coincide. Revisá el número.'); monitorClientesEl.cuit.focus(); return; }
  if (!categoria) { monitorClientesDialogoMensaje('Elegí la categoría.'); monitorClientesEl.categoria.focus(); return; }
  if (!editar) {
    if (monitorClientesActivos.some(c => String(c.cuit) === cuit)) {
      monitorClientesDialogoMensaje('Ese CUIT ya está cargado. Buscalo en la tabla y editalo.');
      return;
    }
    if (monitorClientesBajas.some(c => String(c.cuit) === cuit)) {
      monitorClientesDialogoMensaje('Ese CUIT está dado de baja. Reactivalo desde "Dados de baja".');
      return;
    }
  }

  const cuerpo = {
    cliente,
    cuit,
    categoria,
    fecha_inicio: monitorClientesEl.inicio.value ? `${monitorClientesEl.inicio.value}-01` : null,
  };
  if (!editar) cuerpo.activo = true;

  monitorClientesDialogoMensaje('');
  monitorClientesBloquear(true);
  const r = await monitorClientesEnviar(cuerpo);
  monitorClientesBloquear(false);
  if (!r.ok) { monitorClientesDialogoMensaje(r.mensaje); return; }

  // Al editar, solo si cambió algo que entra en la cuenta hace falta recalcular: ese mensaje queda fijo.
  const recalcular = editar && (
    categoria !== (monitorClientesEditando.categoria || '')
    || monitorClientesEl.inicio.value !== String(monitorClientesEditando.fecha_inicio || '').slice(0, 7)
  );
  monitorClientesOrigen = null;
  monitorClientesCerrar();
  await monitorClientesRecargar(
    !editar ? 'Cliente agregado.' : recalcular ? 'Cliente actualizado: recalculá su Excel en Control de topes.' : 'Cliente actualizado.',
    cuit,
    recalcular,
  );
});

monitorClientesEl.baja.addEventListener('click', () => {
  if (!monitorClientesEditando) return;
  monitorClientesEl.confirmarTexto.innerHTML = `¿Dar de baja a <strong>${monitorClientesEscapar(monitorClientesEditando.cliente)}</strong>? Deja de aparecer en Control de topes y no se calcula más. Sus cálculos quedan guardados y se puede reactivar.`;
  monitorClientesDialogoMensaje('');
  monitorClientesEl.pie.hidden = true;
  monitorClientesEl.confirmar.hidden = false;
  monitorClientesEl.siBaja.focus();
});

monitorClientesEl.noBaja.addEventListener('click', () => {
  monitorClientesEl.confirmar.hidden = true;
  monitorClientesEl.pie.hidden = false;
  monitorClientesEl.baja.focus();
});

monitorClientesEl.siBaja.addEventListener('click', async () => {
  if (monitorClientesEnviando || !monitorClientesEditando) return;
  const c = monitorClientesEditando;
  monitorClientesDialogoMensaje('');
  monitorClientesBloquear(true);
  const r = await monitorClientesEnviar({ ...monitorClientesDatosActuales(c), activo: false });
  monitorClientesBloquear(false);
  if (!r.ok) { monitorClientesDialogoMensaje(r.mensaje); monitorClientesEl.siBaja.focus(); return; }

  monitorClientesOrigen = null;
  monitorClientesCerrar();
  await monitorClientesRecargar(`${c.cliente} quedó dado de baja.`, null);
});

// ------------------------------------------------------------
// Reactivar
// ------------------------------------------------------------

monitorClientesEl.bajasLista.addEventListener('click', async e => {
  const boton = e.target.closest('.monitor-clientes-reactivar');
  if (!boton || boton.disabled) return;
  const c = monitorClientesBajas.find(x => String(x.cuit) === boton.dataset.cuit);
  if (!c) return;
  monitorClientesEl.bajasLista.querySelectorAll('.monitor-clientes-reactivar').forEach(b => { b.disabled = true; });
  const r = await monitorClientesEnviar({ ...monitorClientesDatosActuales(c), activo: true });
  if (!r.ok) {
    monitorClientesEl.bajasLista.querySelectorAll('.monitor-clientes-reactivar').forEach(b => { b.disabled = false; });
    monitorClientesMostrarError(r.mensaje);
    boton.focus();
    return;
  }
  await monitorClientesRecargar(`${c.cliente} está activo otra vez.`, c.cuit);
});

monitorClientesCargar();
