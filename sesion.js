// ============================================================
// Ingreso al panel con clave única (todas las páginas).
// La clave la escribe la persona una vez por pestaña: vive en sessionStorage
// (nunca en este archivo: el repositorio es público) y viaja en el encabezado
// X-Holistor-Token. Se incluye en el <head>, antes del script de cada página.
// ============================================================

const SESION_CLAVE_STORAGE = 'holistor_token_v1';
const SESION_ENCABEZADO = 'X-Holistor-Token';
const SESION_URL_VERIFICAR = 'https://fede123.app.n8n.cloud/webhook/holistor-verificar-clave';
const SESION_LIMITE_MS = 20000;

// Misma regla que claveValida() de Facturas: la clave viaja en un encabezado HTTP.
function sesionClaveValida(t) {
  return !!t && t.length <= 500 && /^[\x20-\x7E\xA0-\xFF]+$/.test(t);
}

function sesionClave() {
  try {
    const t = sessionStorage.getItem(SESION_CLAVE_STORAGE) || '';
    return sesionClaveValida(t) ? t : '';
  } catch (e) { return ''; }
}

function sesionGuardar(t) {
  try {
    if (t) sessionStorage.setItem(SESION_CLAVE_STORAGE, t);
    else sessionStorage.removeItem(SESION_CLAVE_STORAGE);
  } catch (e) { /* sin sessionStorage la clave se pide en cada página */ }
}

function sesionEncabezados() {
  return { [SESION_ENCABEZADO]: sesionClave() };
}

// Hojas de estilo: sesion.css siempre; estilos-base.css (los colores) solo mientras se ve
// el ingreso en una página que no la cargue (hoy las 7 páginas la cargan: queda como resguardo).
// Versión: sesion.css y el resguardo de estilos-base.css llevan la misma marca ?v=… con la que
// la página cargó este archivo, así no hay un segundo número que mantener. Al cambiar un archivo
// compartido se sube la marca en todas las páginas (buscar y reemplazar "?v=20261217").
const sesionVersion = document.currentScript && document.currentScript.src
  ? new URL(document.currentScript.src).search : '';
// "*=" (contiene) y no "$=" (termina en): con la versión el href termina en "?v=…".
const sesionTraeBase = !!document.querySelector('link[href*="estilos-base.css"]');
function sesionHoja(href) {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = href;
  l.setAttribute('blocking', 'render');
  document.head.appendChild(l);
  return l;
}
let sesionHojaBase = null;
sesionHoja('sesion.css' + sesionVersion);

let sesionAlEntrar = null;     // qué hacer después de un ingreso correcto
let sesionInertes = [];        // elementos de la página que quedaron inertes
let sesionPantalla = null;

function sesionArmarPantalla() {
  const fondo = document.createElement('div');
  fondo.id = 'sesion-ingreso';
  fondo.className = 'sesion-fondo';
  fondo.setAttribute('role', 'dialog');
  fondo.setAttribute('aria-modal', 'true');
  fondo.setAttribute('aria-labelledby', 'sesion-titulo');
  fondo.innerHTML =
    '<form class="sesion-card" novalidate>' +
      '<p class="sesion-marca">Estudio Riorda</p>' +
      '<h1 id="sesion-titulo" class="sesion-titulo">Ingresar al panel</h1>' +
      '<input type="text" autocomplete="username" value="Estudio Riorda" hidden>' + // para los gestores de claves
      '<label for="sesion-clave" class="sesion-etiqueta">Clave de acceso</label>' +
      '<input type="password" id="sesion-clave" class="sesion-input" autocomplete="current-password" spellcheck="false">' +
      '<p id="sesion-error" class="sesion-error" role="alert" hidden></p>' +
      '<button type="submit" class="sesion-entrar">Entrar</button>' +
    '</form>';
  fondo.querySelector('form').addEventListener('submit', sesionEnviar);
  return fondo;
}

function sesionMensaje(texto) {
  const p = sesionPantalla.querySelector('#sesion-error');
  p.textContent = texto;
  p.hidden = !texto;
}

function sesionMostrar(mensaje) {
  document.documentElement.classList.add('sesion-bloqueada');
  if (!sesionTraeBase && !sesionHojaBase) sesionHojaBase = sesionHoja('estilos-base.css' + sesionVersion);
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => sesionMostrar(mensaje), { once: true });
    return;
  }
  if (!sesionPantalla) sesionPantalla = sesionArmarPantalla();
  for (const hijo of document.body.children) {
    if (hijo !== sesionPantalla && !hijo.inert) { hijo.inert = true; sesionInertes.push(hijo); }
  }
  document.body.appendChild(sesionPantalla);
  const campo = sesionPantalla.querySelector('#sesion-clave');
  campo.value = '';
  sesionMensaje(mensaje || '');
  campo.focus();
}

function sesionOcultar() {
  for (const hijo of sesionInertes) hijo.inert = false;
  sesionInertes = [];
  if (sesionPantalla) sesionPantalla.remove();
  if (sesionHojaBase) { sesionHojaBase.remove(); sesionHojaBase = null; }
  document.documentElement.classList.remove('sesion-bloqueada');
}

async function sesionEnviar(ev) {
  ev.preventDefault();
  const campo = sesionPantalla.querySelector('#sesion-clave');
  const boton = sesionPantalla.querySelector('.sesion-entrar');
  const clave = campo.value.trim();
  if (!clave) { sesionMensaje('Ingresá la clave.'); campo.focus(); return; }
  if (!sesionClaveValida(clave)) { sesionMensaje('Clave incorrecta.'); campo.select(); return; }

  boton.disabled = true;
  boton.textContent = 'Verificando…';
  sesionMensaje('');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SESION_LIMITE_MS);
  let estado = 0;
  try {
    const resp = await fetch(SESION_URL_VERIFICAR, {
      method: 'GET',
      headers: { [SESION_ENCABEZADO]: clave },
      signal: ctrl.signal,
    });
    estado = resp.status;
  } catch (e) {
    estado = 0;
  } finally {
    clearTimeout(timer);
    boton.disabled = false;
    boton.textContent = 'Entrar';
  }

  if (estado === 200) {
    sesionGuardar(clave);
    sesionOcultar();
    const seguir = sesionAlEntrar;
    sesionAlEntrar = null;
    if (seguir) seguir(clave);
    return;
  }
  if (estado === 401 || estado === 403) {
    sesionMensaje('Clave incorrecta.');
    campo.focus();
    campo.select();
    return;
  }
  sesionMensaje('No se pudo verificar la clave. Revisá la conexión y probá de nuevo.');
  campo.focus();
}

// Promesa con la clave: los pedidos de cada página la esperan antes de salir.
window.sesionLista = new Promise(resolver => {
  const clave = sesionClave();
  if (clave) { resolver(clave); return; }
  sesionGuardar('');
  sesionAlEntrar = resolver;
  sesionMostrar();
});

// El servidor rechazó la clave (401/403): se vuelve a pedir y, al entrar, se recarga
// la página. Devuelve una promesa que no termina, para que el pedido que falló no siga.
function sesionVencida() {
  if (!document.documentElement.classList.contains('sesion-bloqueada')) {
    sesionGuardar('');
    sesionAlEntrar = () => location.reload();
    sesionMostrar('La clave cambió o venció. Ingresala de nuevo.');
  }
  return new Promise(() => {});
}

// fetch con la clave: espera el ingreso, agrega el encabezado y atiende el 401/403.
async function sesionFetch(url, opciones = {}) {
  await window.sesionLista;
  const resp = await fetch(url, { ...opciones, headers: { ...(opciones.headers || {}), ...sesionEncabezados() } });
  if (resp.status === 401 || resp.status === 403) return sesionVencida();
  return resp;
}

// "Salir": borra la clave y vuelve a la pantalla de ingreso. Los pedidos que salgan mientras
// se ve el ingreso esperan la nueva clave y siguen solos (sesionFetch espera window.sesionLista).
// Facturas tiene su propio aviso (esperarNuevoIngreso) que corre después y la reemplaza.
document.addEventListener('click', ev => {
  const salir = ev.target.closest && ev.target.closest('.sesion-salir');
  if (!salir) return;
  ev.preventDefault();
  sesionGuardar('');
  window.sesionLista = new Promise(resolver => { sesionAlEntrar = resolver; });
  sesionMostrar();
});
