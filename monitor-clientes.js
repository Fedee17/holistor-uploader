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
    const texto = busqueda.trim() ? 'Ningún cliente coincide con la búsqueda.' : 'No hay clientes activos. Agregá el primero con «+ Agregar cliente».';
    monitorClientesEl.cuerpo.innerHTML = `<tr><td colspan="5" class="monitor-vacio">${texto}</td></tr>`;
  } else {
    monitorClientesEl.cuerpo.innerHTML = filas.map(c => {
      const ultimo = monitorClientesUltimoCalculo(c);
      return `<tr>
        <td><button type="button" class="monitor-clientes-nombre-editar" data-cuit="${monitorClientesEscapar(c.cuit)}" title="Editar cliente"><span class="monitor-nombre">${monitorClientesEscapar(c.cliente)}</span></button><div class="monitor-sub">${monitorClientesEscapar(monitorClientesCuit(c.cuit))}</div></td>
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
      <div><div class="monitor-nombre">${monitorClientesEscapar(c.cliente)}</div><div class="monitor-sub">${monitorClientesEscapar(monitorClientesCuit(c.cuit))}</div></div>
      <button type="button" class="monitor-clientes-reactivar" data-cuit="${monitorClientesEscapar(c.cuit)}">Reactivar</button>
    </li>`).join('');
}

// fijo: el mensaje no se va solo (hay algo para hacer, como recalcular).
// html: texto ya armado como HTML (los datos del cliente tienen que venir escapados).
function monitorClientesMostrarOk(texto, fijo = false, html = false) {
  clearTimeout(monitorClientesOkTimer);
  monitorClientesEl.error.hidden = true;
  if (html) monitorClientesEl.ok.innerHTML = texto;
  else monitorClientesEl.ok.textContent = texto;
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
async function monitorClientesRecargar(textoOk, cuitFoco, fijo = false, html = false) {
  const ok = await monitorClientesCargar();
  if (!ok) return;
  monitorClientesMostrarOk(textoOk, fijo, html);
  const boton = cuitFoco
    // El nombre y no el lápiz: en el celular el lápiz está fuera de la vista y el foco correría la tabla de costado.
    ? [...monitorClientesEl.cuerpo.querySelectorAll('.monitor-clientes-nombre-editar')].find(b => b.dataset.cuit === String(cuitFoco))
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

// Mes actual 'AAAA-MM' en hora local: el inicio no puede ser posterior.
function monitorClientesMesActual() {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
}

// Campos del popup que se marcan en rojo cuando falta o está mal el dato.
const monitorClientesCampos = [monitorClientesEl.nombre, monitorClientesEl.cuit, monitorClientesEl.categoria, monitorClientesEl.inicio];

function monitorClientesMarcar(campos) {
  monitorClientesCampos.forEach(i => {
    if (campos.includes(i)) i.setAttribute('aria-invalid', 'true');
    else i.removeAttribute('aria-invalid');
  });
}

// Mientras se confirma la baja, los campos no se editan: la baja no guarda cambios.
function monitorClientesCamposEditables(editables) {
  [monitorClientesEl.nombre, monitorClientesEl.categoria, monitorClientesEl.inicio].forEach(i => { i.disabled = !editables; });
}

function monitorClientesAbrir(cliente, origen) {
  monitorClientesEditando = cliente;
  monitorClientesOrigen = origen;
  const editar = !!cliente;
  monitorClientesEl.titulo.textContent = editar ? 'Editar cliente' : 'Agregar cliente';
  monitorClientesEl.nombre.value = editar ? cliente.cliente || '' : '';
  monitorClientesEl.cuit.value = editar ? monitorClientesCuit(cliente.cuit) : '';
  // Alta después de una búsqueda sin resultados: se trae lo buscado (CUIT completo o un nombre sin números).
  const busqueda = monitorClientesEl.buscar.value.trim();
  if (!editar && busqueda && !monitorClientesActivos.some(c => monitorClientesCoincide(c, busqueda))) {
    const digitos = busqueda.replace(/[\s.-]/g, '');
    if (/^\d{11}$/.test(digitos)) monitorClientesEl.cuit.value = monitorClientesCuit(digitos);
    else if (!/\d/.test(busqueda)) monitorClientesEl.nombre.value = busqueda;
  }
  monitorClientesEl.cuit.readOnly = editar;
  monitorClientesEl.cuit.tabIndex = editar ? -1 : 0;
  monitorClientesEl.cuit.title = editar ? 'El CUIT no se cambia.' : '';
  monitorClientesEl.categoria.value = editar ? cliente.categoria || '' : '';
  monitorClientesEl.inicio.value = editar && cliente.fecha_inicio ? String(cliente.fecha_inicio).slice(0, 7) : '';
  monitorClientesEl.inicio.max = monitorClientesMesActual();
  monitorClientesEl.baja.hidden = !editar;
  monitorClientesEl.pie.hidden = false;
  monitorClientesEl.confirmar.hidden = true;
  monitorClientesDialogoMensaje('');
  monitorClientesMarcar([]);
  monitorClientesCamposEditables(true);
  monitorClientesBloquear(false);
  if (!monitorClientesEl.dialogo.open) monitorClientesEl.dialogo.showModal();
  monitorClientesEl.nombre.focus();
}

function monitorClientesCerrar() {
  if (monitorClientesEl.dialogo.open) monitorClientesEl.dialogo.close();
}

// tono 'info' para avisos que no son error. html: con datos ya escapados.
function monitorClientesDialogoMensaje(texto, { tono = 'error', html = false } = {}) {
  if (html) monitorClientesEl.mensaje.innerHTML = texto;
  else monitorClientesEl.mensaje.textContent = texto;
  monitorClientesEl.mensaje.classList.toggle('balances-mensaje-error', tono === 'error');
  monitorClientesEl.mensaje.classList.toggle('balances-mensaje-info', tono === 'info');
  monitorClientesEl.mensaje.hidden = !texto;
}

// Al corregir un campo marcado, se le saca la marca.
monitorClientesCampos.forEach(i => i.addEventListener('input', () => i.removeAttribute('aria-invalid')));

function monitorClientesBloquear(bloquear) {
  monitorClientesEnviando = bloquear;
  [monitorClientesEl.guardar, monitorClientesEl.cancelar, monitorClientesEl.baja, monitorClientesEl.noBaja, monitorClientesEl.siBaja]
    .forEach(b => { b.disabled = bloquear; });
  monitorClientesEl.guardar.textContent = bloquear && !monitorClientesEl.pie.hidden ? 'Guardando…' : 'Guardar';
  monitorClientesEl.siBaja.textContent = bloquear && !monitorClientesEl.confirmar.hidden ? 'Dando de baja…' : 'Dar de baja';
}

monitorClientesEl.agregar.addEventListener('click', () => monitorClientesAbrir(null, monitorClientesEl.agregar));

// Se edita con el lápiz o tocando el nombre (en el celular el lápiz queda fuera de la pantalla).
monitorClientesEl.cuerpo.addEventListener('click', e => {
  const boton = e.target.closest('.monitor-clientes-editar, .monitor-clientes-nombre-editar');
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

  const error = (texto, campo) => {
    monitorClientesDialogoMensaje(texto);
    monitorClientesMarcar([campo]);
    campo.focus();
  };

  // Todo lo que falta, en un solo mensaje.
  const faltan = [
    !cliente && ['nombre', monitorClientesEl.nombre],
    !cuit && ['CUIT', monitorClientesEl.cuit],
    !categoria && ['categoría', monitorClientesEl.categoria],
  ].filter(Boolean);
  if (faltan.length) {
    const nombres = faltan.map(f => f[0]);
    const lista = nombres.length === 1 ? nombres[0] : `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
    monitorClientesDialogoMensaje(`${faltan.length === 1 ? 'Falta' : 'Faltan'}: ${lista}.`);
    monitorClientesMarcar(faltan.map(f => f[1]));
    faltan[0][1].focus();
    return;
  }
  if (!/^\d{11}$/.test(cuit)) { error('El CUIT tiene que tener 11 números.', monitorClientesEl.cuit); return; }
  // Solo en el alta: al editar, el CUIT no se cambia (y puede haber alguno viejo cargado sin esta regla).
  if (!editar && !monitorClientesCuitValido(cuit)) { error('El dígito verificador no coincide. Revisá el número.', monitorClientesEl.cuit); return; }
  if (monitorClientesEl.inicio.value && monitorClientesEl.inicio.value > monitorClientesMesActual()) {
    error('El inicio no puede ser un mes futuro.', monitorClientesEl.inicio);
    return;
  }
  if (!editar) {
    const existente = monitorClientesActivos.find(c => String(c.cuit) === cuit);
    if (existente) {
      monitorClientesAbrir(existente, monitorClientesOrigen);
      monitorClientesDialogoMensaje('Ese CUIT ya estaba cargado: lo abrimos para editar.', { tono: 'info' });
      return;
    }
    const deBaja = monitorClientesBajas.find(c => String(c.cuit) === cuit);
    if (deBaja) {
      monitorClientesDialogoMensaje(
        `<strong>${monitorClientesEscapar(deBaja.cliente)}</strong> está dado de baja con ese CUIT. Se reactiva con sus datos anteriores. <button type="button" class="monitor-clientes-reactivar-dialogo" data-cuit="${monitorClientesEscapar(deBaja.cuit)}">Reactivar</button>`,
        { html: true },
      );
      // El foco queda en el CUIT, no en "Reactivar": un segundo Enter no tiene que reactivar sin decidirlo.
      monitorClientesMarcar([monitorClientesEl.cuit]);
      monitorClientesEl.cuit.focus();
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
  monitorClientesMarcar([]);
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
  if (recalcular) {
    await monitorClientesRecargar(
      `<strong>${monitorClientesEscapar(cliente)}</strong> quedó actualizado: recalculalo en <a href="monitor.html">Control de topes</a>.`,
      cuit,
      true,
      true,
    );
    return;
  }
  await monitorClientesRecargar(editar ? 'Cliente actualizado.' : 'Cliente agregado.', cuit);
});

monitorClientesEl.baja.addEventListener('click', () => {
  if (!monitorClientesEditando) return;
  monitorClientesEl.confirmarTexto.innerHTML = `¿Dar de baja a <strong>${monitorClientesEscapar(monitorClientesEditando.cliente)}</strong>? Deja de aparecer en Control de topes y no se calcula más. Sus cálculos quedan guardados y se puede reactivar.`;
  monitorClientesDialogoMensaje('');
  monitorClientesMarcar([]);
  monitorClientesCamposEditables(false);
  monitorClientesEl.pie.hidden = true;
  monitorClientesEl.confirmar.hidden = false;
  monitorClientesEl.siBaja.focus();
});

monitorClientesEl.noBaja.addEventListener('click', () => {
  monitorClientesEl.confirmar.hidden = true;
  monitorClientesEl.pie.hidden = false;
  monitorClientesCamposEditables(true);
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
  boton.textContent = 'Reactivando…';
  const r = await monitorClientesEnviar({ ...monitorClientesDatosActuales(c), activo: true });
  if (!r.ok) {
    monitorClientesEl.bajasLista.querySelectorAll('.monitor-clientes-reactivar').forEach(b => { b.disabled = false; });
    boton.textContent = 'Reactivar';
    monitorClientesMostrarError(r.mensaje);
    // El error está arriba de la tarjeta: en el celular, con la lista larga, queda fuera de la vista.
    monitorClientesEl.error.scrollIntoView({ block: 'nearest' });
    boton.focus({ preventScroll: true });
    return;
  }
  await monitorClientesRecargar(`${c.cliente} está activo otra vez.`, c.cuit);
});

// "Reactivar" del popup de alta, cuando el CUIT tipeado es de un cliente dado de baja.
monitorClientesEl.mensaje.addEventListener('click', async e => {
  const boton = e.target.closest('.monitor-clientes-reactivar-dialogo');
  if (!boton || monitorClientesEnviando) return;
  const c = monitorClientesBajas.find(x => String(x.cuit) === boton.dataset.cuit);
  if (!c) return;
  monitorClientesBloquear(true);
  boton.disabled = true;
  boton.textContent = 'Reactivando…';
  const r = await monitorClientesEnviar({ ...monitorClientesDatosActuales(c), activo: true });
  monitorClientesBloquear(false);
  if (!r.ok) {
    // El botón queda para volver a intentar.
    monitorClientesDialogoMensaje(`${monitorClientesEscapar(r.mensaje)} <button type="button" class="monitor-clientes-reactivar-dialogo" data-cuit="${monitorClientesEscapar(c.cuit)}">Reactivar</button>`, { html: true });
    monitorClientesEl.mensaje.querySelector('button').focus();
    return;
  }

  monitorClientesOrigen = null;
  monitorClientesCerrar();
  await monitorClientesRecargar(`${c.cliente} está activo otra vez.`, c.cuit);
});

monitorClientesCargar();
