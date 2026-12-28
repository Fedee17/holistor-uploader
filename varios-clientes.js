// Facturas · "Varios clientes" (24/12/2026): cada cliente corre en su propia copia de esta página (un marco con ?copia=N).
// Acá está solo la lista: quién corre, quién espera, quién necesita una respuesta y qué resultado se ve.
// Lo que pasa dentro de cada copia es la página de siempre; se consulta con estadoCopia() (index.html).
// IMPORTANTE: un marco nunca se cambia de lugar en la página (al moverlo se recarga y se pierde la corrida): se muestra y se oculta con CSS.
(function () {
  'use strict';
  if (EN_COPIA) return;

  const MAXIMO = 3;          // corridas a la vez
  const items = [];          // { id, marco, enLista, espera, resolver, pedido, tieneTurno, corrio, cuit, periodo, cliente, visto, tipo }
  let numero = 0, pedidos = 0;
  let elegido = null;        // copia que se ve
  let alPasar = false;       // se abrió por "Responder" o "Ver aviso": al cerrar su ventana se vuelve a la lista
  let avisos = [];
  // CUIT -> { mes: orden } de los que corrieron fuera de la lista (se quitaron sin resolver, o corrieron en "Subir facturas"):
  // pueden quedar PDF suyos en Drive.
  const porRevisar = new Map();
  const arranques = new Map();   // CUIT|mes -> último orden que ya estaba revisado cuando arrancó
  let ordenRevisar = 0;
  let enPrincipal = null;    // lo que corre ahora en "Subir facturas" de esta pestaña
  let tapado = false;        // el resto de la página está inerte por una copia a pantalla completa

  const css = document.createElement('style');
  css.textContent = `
    #vistaVarios [hidden] { display: none !important; }
    .vc-cabeza { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
    .vc-cabeza h2 { font-size: 15px; font-weight: 500; overflow-wrap: anywhere; min-width: 0; }
    .vc-cabeza h2:focus { outline: none; }
    .vc-cabeza h2 span { font-weight: 400; color: var(--balances-color-texto-secundario); }
    .vc-lista { list-style: none; display: flex; flex-direction: column; gap: 8px; }
    .vc-lista li:focus { outline: none; }
    .vc-fila { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 58px; padding: 9px 14px; border: 1px solid var(--balances-color-borde); border-radius: 10px;
      background: var(--balances-color-superficie); color: var(--balances-color-texto); font: inherit; font-size: 14px; text-align: left; }
    button.vc-fila, .vc-ver { cursor: pointer; }
    button.vc-fila:hover, .vc-fila:has(> .vc-ver:hover) { background: var(--tabla-hover); }
    .vc-ver { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; }
    button.vc-fila[aria-pressed="true"], .vc-fila:has(> .vc-ver[aria-pressed="true"]) { border-color: var(--balances-color-primario); box-shadow: inset 0 0 0 1px var(--balances-color-primario); background: var(--tabla-hover); }
    #vistaVarios button:focus-visible { outline: 2px solid var(--balances-color-primario); outline-offset: 2px; }
    .vc-fila.alerta { border-color: var(--fac-borde-alerta); }
    .vc-fila.corre { display: block; background: var(--fac-lila-fondo); border-color: var(--fac-borde-lila); }
    .vc-datos { flex: 1; min-width: 0; }
    .vc-nombre { display: block; font-weight: 500; overflow-wrap: anywhere; }
    .vc-fila.nuevo .vc-nombre, .vc-fila.corre .vc-nombre { font-weight: 600; }
    .vc-detalle { display: block; font-size: 12px; font-weight: 400; color: var(--balances-color-texto-secundario); }
    .vc-nombre .vc-detalle { display: inline; }
    .vc-sinver { font-size: 12px; font-weight: 600; color: var(--balances-color-primario); white-space: nowrap; }
    .vc-chip { font-size: 12px; font-weight: 600; padding: 2px 9px; border-radius: 6px; white-space: nowrap; }
    .vc-chip.exito { background: var(--balances-color-exito-fondo); color: var(--balances-color-exito); }
    .vc-chip.alerta { background: var(--balances-color-alerta-fondo); color: var(--balances-color-alerta); }
    .vc-chip.error { background: var(--balances-color-error-fondo); color: var(--balances-color-error); }
    .vc-chip.gris { background: var(--balances-color-info-fondo); color: var(--balances-color-info); }
    .vc-renglon { display: flex; justify-content: space-between; gap: 12px; }
    .vc-tanda, .vc-paso { font-size: 12px; color: var(--fac-lila); white-space: nowrap; }
    .vc-barra { height: 6px; margin: 9px 0 6px; border-radius: 3px; background: var(--balances-color-superficie); overflow: hidden; }
    .vc-barra div { height: 100%; width: 0; border-radius: 3px; background: var(--fac-lila); transition: width .4s ease; }
    #vistaVarios .btn-primary, #vistaVarios .btn-secondary { min-height: 38px; padding: 0 16px; }
    .vc-pie { margin-top: 12px; font-size: 12px; color: var(--balances-color-texto-secundario); }
    .vc-vacia { padding: 1.5rem 0; text-align: center; font-size: 13px; color: var(--balances-color-texto-secundario); }
    .vc-aviso { font-size: 13px; color: var(--balances-color-alerta); }
    .vc-aviso:not(:empty) { margin-bottom: 12px; }
    .vc-oculto { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .vc-marco { display: none; width: 100%; border: 0; }
    .vc-marco.ver { display: block; }
    .vc-marco.grande { position: fixed; inset: 0; z-index: 10050; width: 100%; height: 100% !important; background: var(--balances-color-fondo); }
    html.vc-sin-barra { overflow: hidden; }
    @media (max-width: 560px), (pointer: coarse) { #vistaVarios .btn-primary, #vistaVarios .btn-secondary { min-height: 44px; } }
    @media (max-width: 560px) {
      #vcPanel .vc-cabeza .btn-primary { width: 100%; }
      .vc-fila:not(.corre) { flex-wrap: wrap; row-gap: 8px; }
      .vc-fila:not(.corre) .vc-datos, .vc-ver { flex-basis: 100%; }
      .vc-ver { flex-wrap: wrap; row-gap: 8px; }
      .vc-fila .btn-primary, .vc-fila .btn-secondary { margin-left: auto; }
      #vistaVarios .vc-fila .btn-secondary { padding: 0 12px; }
    }
    @media (prefers-reduced-motion: reduce) { .vc-barra div { transition: none; } }`;
  document.head.appendChild(css);

  const vista = document.getElementById('vistaVarios');
  vista.innerHTML = `
    <section class="card" id="vcPanel" aria-labelledby="vcTitulo">
      <div class="vc-cabeza"><h2 id="vcTitulo" tabindex="-1">Clientes <span id="vcResumen"></span></h2>
        <button type="button" class="btn-primary" id="vcAgregar">+ Agregar cliente</button></div>
      <div id="vcAviso" class="vc-aviso" role="status"></div>
      <div id="vcVacia" class="vc-vacia">Todavía no hay clientes.</div>
      <ul id="vcLista" class="vc-lista"></ul>
      <p id="vcPie" class="vc-pie" hidden>No cierres esta pestaña hasta que terminen todos.</p>
      <div id="vcAnuncio" class="vc-oculto" role="status"></div>
    </section>
    <section id="vcCopias" aria-labelledby="vcCopiaTitulo">
      <div class="vc-cabeza" id="vcCopiaCabeza" hidden><h2 id="vcCopiaTitulo" tabindex="-1"></h2>
        <button type="button" class="btn-secondary" id="vcCancelar">Cancelar</button></div>
    </section>`;
  const $ = id => document.getElementById(id);

  const ventana = i => i.marco.contentWindow;
  const estado = i => { try { return ventana(i).estadoCopia(); } catch (e) { return null; } };   // null: la copia todavía está cargando
  const borrador = () => items.find(i => !i.enLista);
  const facturas = n => `${n} ${pluralizar(n, 'factura')}`;
  const mes = (p, otro) => { const [m, a] = periodoLegible(p).toLowerCase().split(' '); return p.slice(0, 4) === otro.slice(0, 4) ? m : `${m} ${a}`; };

  // ---------- Qué dice cada fila ----------
  // Cómo quedó la última corrida de la copia (sin mirar si ahora espera turno).
  function comoQuedo(i, e) {
    if (e.pregunta) return 'pregunta';
    if (i.tieneTurno || e.corre) return 'corre';
    if (e.sinConfirmar) return 'sinconfirmar';
    if (!e.completo || e.fallidos || e.sinSubir) return 'incompleto';
    if (e.rubro) return 'rubro';
    if (e.manuales) return 'manual';
    return 'listo';
  }
  const SE_QUITA = ['incompleto', 'sinconfirmar'];
  const TERMINADOS = ['rubro', 'manual', 'listo'];
  function tipoDe(i, e) {
    if (e.pregunta) return 'pregunta';
    if (e.aviso) return 'aviso';
    if (i.espera) return 'espera';
    return comoQuedo(i, e);
  }
  // Otro período del mismo CUIT sin resolver: el servidor toma todos los PDF del CUIT sin mirar el mes.
  // Uno que todavía no corrió no traba (el orden de llegada alcanza); uno que falló y espera para reintentar, sí.
  // También cuenta lo que corre en "Subir facturas" de esta misma pestaña.
  const enSubir = i => _copiaCorre() && !!clienteSeleccionado && clienteSeleccionado.cuit === i.cuit;
  function trabadoPor(i) {
    return items.find(o => {
      if (o === i || !o.enLista || o.cuit !== i.cuit || o.periodo === i.periodo || (o.espera && !o.corrio)) return false;
      const e = estado(o);
      return !e || !TERMINADOS.includes(comoQuedo(o, e));
    });
  }
  const TEXTO_DRIVE = {
    revisando: () => 'revisando si quedan PDF en Drive…',
    quedan: n => `${n === 1 ? 'Queda' : 'Quedan'} ${n} PDF de este cliente en Drive`,
    procesando: m => `${m} todavía se está procesando`,
    error: () => 'No se pudo revisar si quedan PDF en Drive',
    libre: () => 'espera su turno',
  };
  function filaDe(i, e) {
    const tipo = tipoDe(i, e), per = periodoLegible(i.periodo);
    const f = { tipo, detalle: per, chip: '', tono: 'gris' };
    if (tipo === 'pregunta') Object.assign(f, { chip: 'Tiene una pregunta', tono: 'alerta', detalle: per + (e.cantidad ? ' · ' + facturas(e.cantidad) : '') });
    else if (tipo === 'aviso') Object.assign(f, { chip: 'Tiene un aviso', tono: 'alerta' });
    else if (tipo === 'espera') {
      const otro = trabadoPor(i);
      const eo = otro && estado(otro);
      const sigue = otro && (!eo || ['corre', 'pregunta'].includes(comoQuedo(otro, eo)));
      f.chip = 'En espera';
      f.revisar = !otro && !enSubir(i) && !!i.drive && ['quedan', 'procesando', 'error'].includes(i.drive.estado);
      if ((otro && !sigue) || f.revisar) f.tono = 'alerta';
      f.detalle = per + (e.cantidad ? ' · ' + facturas(e.cantidad) : '') +
        (enSubir(i) ? ' · empieza al terminar "Subir facturas"' : !otro && i.drive ? ' · ' + TEXTO_DRIVE[i.drive.estado](i.drive.n) : otro ? (sigue ? ` · empieza al terminar ${mes(otro.periodo, i.periodo)}` : ` · espera a que se resuelva ${mes(otro.periodo, i.periodo)}`) : '');
    } else if (tipo === 'corre') {
      const a = e.avance, cuenta = a.total > 0 && a.paso !== 'prn';
      f.tanda = a.tandas > 1 ? `Tanda ${a.tanda} de ${a.tandas}` : '';
      f.paso = (_AVANCE_TEXTOS[a.paso] || '') + (cuenta ? ` · ${a.hechos} de ${a.total}` : '');
      f.ancho = a.paso === 'prn' ? 100 : cuenta ? Math.min(100, Math.round(a.hechos / a.total * 100)) : 0;
    } else if (tipo === 'sinconfirmar') Object.assign(f, { chip: 'Sin confirmar', tono: 'alerta' });
    else {
      const partes = [per], sinSubir = e.sinSubir + e.rechazados;
      if (e.prnReal && e.facturas) partes.push(facturas(e.facturas) + ' en el PRN');
      if (e.fallidos) partes.push(`${e.fallidos} con error`);
      // Terminó pero le quedaron archivos sin subir: va en la etiqueta, en naranja (el PRN se descarga igual).
      const faltan = sinSubir > 0 && e.completo && !e.fallidos && !['rubro', 'manual'].includes(tipo);
      if (sinSubir && !faltan) partes.push(`${sinSubir} sin subir`);
      f.detalle = partes.join(' · ');
      if (faltan) Object.assign(f, { chip: `${sinSubir} sin subir`, tono: 'alerta' });
      else if (tipo === 'incompleto') Object.assign(f, { chip: 'No se completó', tono: 'error' });
      else if (tipo === 'rubro') Object.assign(f, { chip: `Falta rubro en ${e.rubro}`, tono: 'alerta' });
      else if (tipo === 'manual') Object.assign(f, { chip: `${e.manuales} para cargar a mano`, tono: 'alerta' });
      else if (e.descargado) f.chip = 'PRN descargado';
      else if (e.prnReal) Object.assign(f, { chip: 'PRN listo', tono: 'exito' });
      else if (e.omitidas) Object.assign(f, { chip: 'No se generó PRN', tono: 'alerta' });
      else f.chip = 'Sin facturas nuevas';
    }
    return f;
  }
  function htmlFila(i, f) {
    const nombre = escapeHtml(i.cliente), quien = `${nombre}, ${escapeHtml(periodoLegible(i.periodo))}`;
    const datos = `<span class="vc-datos"><span class="vc-nombre">${nombre}</span><span class="vc-detalle">${escapeHtml(f.detalle)}</span></span>`;
    const chip = `<span class="vc-chip ${f.tono}">${escapeHtml(f.chip)}</span>`;
    if (f.tipo === 'corre') return `<div class="vc-fila corre"><div class="vc-renglon"><span class="vc-nombre">${nombre} <span class="vc-detalle">· ${escapeHtml(f.detalle)}</span></span><span class="vc-tanda"></span></div>
      <div class="vc-barra"><div></div></div><div class="vc-paso"></div></div>`;
    if (f.tipo === 'pregunta') return `<div class="vc-fila alerta">${datos}${chip}<button type="button" class="btn-primary" data-accion="responder" aria-label="Responder la pregunta de ${quien}">Responder</button></div>`;
    if (f.tipo === 'aviso') return `<div class="vc-fila alerta">${datos}${chip}<button type="button" class="btn-primary" data-accion="aviso" aria-label="Ver el aviso de ${quien}">Ver</button></div>`;
    const quitarBoton = `<button type="button" class="btn-secondary" data-accion="quitar" aria-label="Quitar ${quien}, de la lista">Quitar</button>`;
    if (f.tipo === 'espera') return `<div class="vc-fila">${datos}${chip}${f.revisar ? `<button type="button" class="btn-secondary" data-accion="revisar" aria-label="Volver a revisar si quedan PDF en Drive de ${quien}">Volver a revisar</button>` : ''}${quitarBoton}</div>`;
    const nuevo = i.visto ? '' : ' nuevo', apretado = `data-accion="ver" aria-pressed="${elegido === i && !alPasar}"`;
    const adentro = `${datos}${i.visto ? '' : '<span class="vc-sinver">Sin ver</span>'}${chip}`;
    if (SE_QUITA.includes(f.tipo)) return `<div class="vc-fila${nuevo}"><button type="button" class="vc-ver" ${apretado}>${adentro}</button>${quitarBoton}</div>`;
    return `<button type="button" class="vc-fila${nuevo}" ${apretado}>${adentro}</button>`;
  }

  function pintar() {
    const lista = $('vcLista'), enLista = items.filter(i => i.enLista);
    let terminados = 0;
    for (const i of enLista) {
      const e = estado(i);
      if (!e) continue;
      const f = filaDe(i, e);
      if (TERMINADOS.includes(f.tipo)) terminados++;
      if (f.tipo !== i.tipo) {
        if (TERMINADOS.includes(f.tipo)) resuelto(i);
        // Un solo anuncio por cambio de estado (el avance no se anuncia).
        if (['espera', 'corre'].includes(f.tipo)) i.visto = false;
        else if (i.tipo) avisos.push(`${i.cliente}, ${periodoLegible(i.periodo)}: ${f.chip}.`);
        i.tipo = f.tipo;
      }
      // La fila se vuelve a escribir solo si cambió lo que dice (así no se pierde el foco cada segundo).
      const html = htmlFila(i, f);
      if (i.html !== html) {
        const a = document.activeElement, conFoco = i.fila.contains(a) && a !== i.fila, accion = a.dataset.accion;
        i.fila.innerHTML = i.html = html;
        // Si el botón enfocado ya no está, el foco va a la fila y no a otro botón (un segundo Enter no puede quitar al cliente).
        if (conFoco) (i.fila.querySelector(`[data-accion="${accion}"]`) || i.fila).focus({ preventScroll: true });
      }
      if (f.tipo === 'corre') {
        i.fila.querySelector('.vc-tanda').textContent = f.tanda;
        i.fila.querySelector('.vc-paso').textContent = f.paso;
        i.fila.querySelector('.vc-barra div').style.width = f.ancho + '%';
      }
    }
    for (const li of [...lista.children]) if (!enLista.some(i => i.fila === li)) li.remove();
    if (avisos.length) { $('vcAnuncio').textContent = avisos.join(' '); avisos = []; }
    $('vcResumen').textContent = enLista.length ? `· ${terminados} de ${enLista.length} ${pluralizar(enLista.length, 'terminado')}` : '';
    $('vcVacia').hidden = enLista.length > 0;
    $('vcPie').hidden = !enCurso();
    const b = borrador();
    $('vcAgregar').hidden = !!b && b === elegido;
    const eb = b && estado(b);
    $('vcCancelar').disabled = !!(eb && eb.corre);   // "Solo subir" en marcha: no se corta por la mitad
  }

  // ---------- Turnos ----------
  function pedirTurno(w) {
    const i = items.find(x => ventana(x) === w), e = i && estado(i);
    if (!e) return Promise.resolve(false);
    const repetido = items.some(o => {
      if (o === i || !o.enLista || o.cuit !== e.cuit || o.periodo !== e.periodo) return false;
      const eo = estado(o);
      return !eo || o.espera || !TERMINADOS.includes(comoQuedo(o, eo));
    });
    if (repetido) { $('vcAviso').textContent = 'Ese cliente y período ya está en la lista.'; $('vcAviso').scrollIntoView({ block: 'center' }); return Promise.resolve(false); }
    $('vcAviso').textContent = '';
    Object.assign(i, { cliente: e.cliente, cuit: e.cuit, periodo: e.periodo, espera: true, pedido: ++pedidos });
    if (!i.enLista) {
      i.enLista = true;
      i.fila = document.createElement('li');
      i.fila.tabIndex = -1;
      i.fila.dataset.id = i.id;
      $('vcLista').appendChild(i.fila);
    }
    const turno = new Promise(resolver => { i.resolver = resolver; });
    if (elegido === i) ocultar();
    repartir();
    i.fila.focus({ preventScroll: true });
    i.fila.scrollIntoView({ block: 'nearest' });
    return turno;
  }
  function soltarTurno(w) {
    const i = items.find(x => ventana(x) === w);
    if (i) i.tieneTurno = false;
    setTimeout(revisar, 0);   // cuando la copia ya anotó cómo terminó
  }
  // El servidor toma todos los PDF del CUIT. Si de otro mes del mismo cliente pudo quedar algo en Drive, este no empieza hasta
  // comprobar que no hay ninguno sin período o de su propio mes. Si no se puede saber, no empieza.
  function anotarPorRevisar(cuit, periodo) {
    if (!porRevisar.has(cuit)) porRevisar.set(cuit, {});
    porRevisar.get(cuit)[periodo] = ++ordenRevisar;
    items.forEach(o => { if (o.cuit === cuit) o.drive = null; });
  }
  function resuelto(i) {   // terminó bien: de ese mes ya no queda nada, y los que esperan se vuelven a revisar
    if (!porRevisar.has(i.cuit)) return;
    delete porRevisar.get(i.cuit)[i.periodo];
    items.forEach(o => { if (o.cuit === i.cuit) o.drive = null; });
  }
  // Los otros meses que corrieron después del último arranque de este. Los de antes ya se revisaron en ese arranque: lo que haya
  // quedado desde entonces es de este mismo mes, y no puede frenarlo cuando se vuelve a cargar.
  const mesesPorRevisar = i => Object.entries(porRevisar.get(i.cuit) || {}).filter(([m, orden]) => m !== i.periodo && orden > (arranques.get(`${i.cuit}|${i.periodo}`) || 0)).map(([m]) => m);
  const driveLibre = i => !!i.drive && i.drive.estado === 'libre' && Date.now() - i.drive.hora < 15000;   // la respuesta vale solo para arrancar en el momento
  function mirarPrincipal() {
    const ahora = _copiaCorre() && clienteSeleccionado ? { cuit: clienteSeleccionado.cuit, periodo: periodoStr() } : null;
    if (enPrincipal && !ahora) anotarPorRevisar(enPrincipal.cuit, enPrincipal.periodo);
    enPrincipal = ahora;
  }
  async function revisarDrive(i, primera) {
    const esta = i.drive = { estado: 'revisando' };
    pintar();
    let nuevo = { estado: 'error' };
    const pedir = async url => { const res = await fetchConTimeout(url, {}, 20000); const data = res.ok ? await jsonSeguro(res) : null; if (!data || data.ok !== true) throw new Error('respuesta con error'); return data; };
    try {
      if (primera) await sleep(DRIVE_INDEX_DELAY_MS);   // Drive tarda en mostrar lo recién subido
      const cuit = encodeURIComponent(i.cuit);
      let ocupado = '';
      for (const m of mesesPorRevisar(i)) if ((await pedir(`${WEBHOOK.candado()}?cliente_cuit=${cuit}&periodo=${encodeURIComponent(m)}`)).bloqueado !== false) ocupado = m;
      if (ocupado) nuevo = { estado: 'procesando', n: mes(ocupado, i.periodo) };
      else {
        const { archivos } = await pedir(`${WEBHOOK.esperando()}?cliente_cuit=${cuit}`);
        if (!Array.isArray(archivos)) throw new Error('respuesta sin la lista de archivos');
        const n = archivos.filter(x => !x || !x.periodo || x.periodo === i.periodo).length;
        nuevo = n ? { estado: 'quedan', n } : { estado: 'libre', hora: Date.now() };
      }
    } catch (e) { logProceso(`No se pudo revisar si quedan PDF en Drive (${e.message}).`); }
    if (i.drive !== esta) return;   // cambió otro mes mientras tanto: vale la revisión nueva
    i.drive = nuevo;
    revisar();
  }
  function repartir() {
    mirarPrincipal();
    if (_esperandoClave) { pintar(); return; }   // sin clave no se entrega ningún turno: la cola espera el ingreso
    const activos = () => items.filter(i => { const e = i.enLista && estado(i); return e && (i.tieneTurno || e.corre) && !e.pregunta; }).length + (_copiaCorre() ? 1 : 0);
    for (const i of items.filter(x => x.espera).sort((a, b) => a.pedido - b.pedido)) {
      if (activos() >= MAXIMO) break;
      if (enSubir(i) || trabadoPor(i)) continue;   // pasa el que sigue
      if (mesesPorRevisar(i).length && !driveLibre(i)) { if (!i.drive || i.drive.estado === 'libre') revisarDrive(i, !i.drive); continue; }
      Object.assign(i, { espera: false, tieneTurno: true, corrio: true, drive: null });
      arranques.set(`${i.cuit}|${i.periodo}`, ordenRevisar);
      i.resolver(true);
    }
    pintar();
  }
  function revisar() { mirarPrincipal(); if (items.length) { repartir(); ajustar(); } }
  function enCurso() {
    return items.some(i => { const e = estado(i); return i.espera || i.tieneTurno || !!(e && (e.corre || e.pregunta)); });
  }

  // ---------- Copias: crear, mostrar, ocultar ----------
  async function agregar() {
    $('vcAviso').textContent = '';
    if (borrador()) { mostrar(borrador()); return; }
    await window.sesionLista;   // con la clave puesta, la copia no la vuelve a pedir
    if (borrador()) return;
    mostrar(crear());
  }
  function crear() {
    const i = { id: ++numero, marco: document.createElement('iframe'), enLista: false, visto: false };
    i.marco.className = 'vc-marco';
    i.marco.title = 'Cliente nuevo';
    i.marco.allow = 'camera';
    i.marco.src = `${location.pathname}?copia=${i.id}`;
    i.marco.addEventListener('load', () => {
      // La clave venció mientras la copia cargaba: se descarta (está vacía) para no pedir la clave dos veces.
      if (estado(i) && ventana(i).document.documentElement.classList.contains('sesion-bloqueada')) { quitar(i); $('vcAviso').textContent = 'Ingresá la clave y volvé a tocar "Agregar cliente".'; return; }
      if (!estado(i)) { quitar(i); $('vcAviso').textContent = 'No se pudo abrir la carga del cliente. Revisá la conexión y probá de nuevo.'; return; }
      const w = ventana(i), d = w.document;
      new w.ResizeObserver(ajustar).observe(d.documentElement);
      new w.MutationObserver(ajustar).observe(d.body, { childList: true });   // se abrió o se cerró una ventana de la copia
      // Escape en la pregunta: vuelve a la lista sin contestar (la página sola no hace nada con Escape ahí).
      w.addEventListener('keydown', ev => { const v = ev.key === 'Escape' && w._ventanaArriba(); if (v && v.fondo.id === 'modalEscaneoFondo') { ev.stopPropagation(); volver(); } }, true);
      ajustar();
      if (elegido === i) { i.marco.focus(); d.getElementById('selCliente').focus({ preventScroll: true }); }
    });
    items.push(i);
    $('vcCopias').appendChild(i.marco);
    return i;
  }
  // Lo que ya estaba cargado en "Subir facturas" pasa a una copia nueva y espera su turno. Devuelve true recién cuando está en la lista.
  async function recibir(datos) {
    await window.sesionLista;
    const i = crear();
    for (let n = 0; n < 150 && items.includes(i); n++) {   // hasta 30 s: que abra la copia y su lista de clientes
      await sleep(200);
      const w = ventana(i);
      if (!estado(i) || w.document.getElementById('selCliente').options.length < 2) continue;
      if (w.copiaRecibir(datos) && i.enLista) return true;
      break;
    }
    if (items.includes(i)) quitar(i);
    return false;
  }
  // El mes de este CUIT que está en la lista sin terminar (w: quien pregunta, no se cuenta a sí mismo).
  function ocupado(cuit, w) {
    const sinTerminar = items.filter(i => { if (!i.enLista || i.cuit !== cuit || ventana(i) === w) return false; const e = estado(i); return !e || i.espera || !TERMINADOS.includes(comoQuedo(i, e)); });
    const i = sinTerminar.find(x => !x.espera) || sinTerminar[0], e = i && estado(i);
    return i ? { id: i.id, periodo: i.periodo, pregunta: !!(e && e.pregunta), trabado: !!e && !i.espera && SE_QUITA.includes(comoQuedo(i, e)) } : null;
  }
  function abrir(id) {
    irAVista('varios');
    const i = items.find(x => x.id === id), e = i && estado(i);
    if (!e) return;
    if (e.pregunta || e.aviso) mostrar(i, true); else if (!i.espera && !e.corre && !i.tieneTurno) { i.visto = true; mostrar(i); } else i.fila.focus();
  }
  function quitar(i) {
    if (i.resolver && i.espera) i.resolver(false);
    if (elegido === i) ocultar();
    items.splice(items.indexOf(i), 1);
    i.marco.remove();
    revisar();
    pintar();
    if (vista.style.display !== 'none') $('vcAgregar').focus({ preventScroll: true });
  }
  // Quitar uno que corrió y no quedó resuelto.
  async function quitarSinResolver(i) {
    const quien = `${i.cliente}, ${periodoLegible(i.periodo)}`;
    const aviso = t => { $('vcAviso').textContent = t; if (t) $('vcAviso').scrollIntoView({ block: 'center' }); };
    if (i.quitando) return;
    i.quitando = true;
    aviso('');
    try {
      const candado = await ventana(i).consultarCandado();   // también si "No se completó": la orden pudo llegar y perderse la respuesta
      if (!candado || candado.ok !== true || typeof candado.bloqueado !== 'boolean') { aviso(`No se quitó ${quien}: no se pudo saber si se sigue procesando. Probá de nuevo en un minuto.`); return; }
      if (candado.bloqueado) { aviso(`No se quitó ${quien}: todavía se está procesando. Probá de nuevo cuando termine.`); return; }
      const e = estado(i);
      if (!items.includes(i) || !e || !SE_QUITA.includes(tipoDe(i, e))) { aviso(`No se quitó ${quien}: cambió mientras se consultaba. Mirá la fila y probá de nuevo.`); return; }
      if (!confirm(`¿Quitar ${quien}, de la lista?`)) return;
      anotarPorRevisar(i.cuit, i.periodo);
      quitar(i);
    } finally { i.quitando = false; }
  }
  function mostrar(i, paso) {
    if (elegido && elegido !== i) ocultar();
    elegido = i;
    alPasar = !!paso;
    i.marco.classList.add('ver');
    if (i.enLista) i.marco.title = `${i.cliente}, ${periodoLegible(i.periodo)}`;
    $('vcCopiaTitulo').textContent = i.enLista ? `${i.cliente} · ${periodoLegible(i.periodo)}` : 'Cliente nuevo';
    $('vcCancelar').hidden = i.enLista;
    ajustar();
    pintar();
  }
  function ocultar() {
    if (!elegido) return;
    elegido.marco.classList.remove('ver', 'grande');
    elegido = null;
    alPasar = false;
    ajustar();
  }
  function volver() {
    const i = elegido;
    ocultar();
    pintar();
    if (i && i.fila) (i.fila.querySelector('[data-accion]') || i.fila).focus({ preventScroll: true });
  }
  // La copia que se ve: con una ventana abierta ocupa toda la pantalla; si no, va debajo de la lista con el alto de su contenido.
  function ajustar() {
    const i = elegido, e = i && estado(i);
    if (i && e && alPasar && !e.ventana) { volver(); return; }
    const grande = !!(e && e.ventana);
    $('vcCopiaCabeza').hidden = !i || alPasar;
    document.documentElement.classList.toggle('vc-sin-barra', grande && vista.style.display !== 'none');
    // Solo al cambiar: la pantalla de la clave y las ventanas de la página manejan sus propios "inert".
    const tapar = grande && vista.style.display !== 'none';
    if (tapar !== tapado) {
      tapado = tapar;
      for (const el of [document.querySelector('.balances-header'), $('vcPanel'), $('vcCopiaCabeza')]) el.inert = tapar;
    }
    if (!i || !e) return;
    const w = ventana(i), entra = grande && !i.marco.classList.contains('grande');
    i.marco.classList.toggle('grande', grande);
    w.document.documentElement.classList.toggle('copia-grande', grande);
    if (!grande) {
      const alto = Math.ceil(w.document.documentElement.getBoundingClientRect().height);
      if (alto && i.marco.style.height !== alto + 'px') i.marco.style.height = alto + 'px';
    }
    if (grande) rotular(i, w);
    if (entra && vista.style.display !== 'none') { i.marco.focus(); w._focoEnVentana(w._ventanaArriba()); }
  }
  // En las ventanas de una copia de la lista se agrega de qué cliente son y, en la pregunta, la × para contestar después.
  function rotular(i, w) {
    const v = i.enLista && w._ventanaArriba(), tarjeta = v && v.fondo.querySelector('.card');
    if (!tarjeta || v.fondo.dataset.rotulo) return;
    v.fondo.dataset.rotulo = '1';
    const r = w.document.createElement('div');
    r.style.cssText = 'padding:1rem 1.25rem 0;font-size:12px;color:var(--balances-color-texto-secundario);display:flex;justify-content:space-between;align-items:center;gap:12px;overflow-wrap:anywhere;';
    r.append(`${i.cliente} · ${periodoLegible(i.periodo)}`);
    if (v.fondo.id === 'modalEscaneoFondo') {
      const x = w.document.createElement('button');
      x.type = 'button';
      x.setAttribute('aria-label', 'Cerrar y responder después');
      x.style.cssText = 'width:44px;height:44px;margin:-10px -12px -10px 0;flex-shrink:0;border:0;background:none;color:inherit;font-size:18px;cursor:pointer;';
      x.textContent = '×';
      x.addEventListener('click', volver);
      r.append(x);
    }
    tarjeta.prepend(r);
  }

  // ---------- Acciones ----------
  $('vcAgregar').addEventListener('click', agregar);
  $('vcCancelar').addEventListener('click', () => { $('vcAviso').textContent = ''; const b = borrador(); if (b) quitar(b); });
  $('vcLista').addEventListener('click', ev => {
    const boton = ev.target.closest('[data-accion]');
    const i = boton && items.find(x => x.fila === boton.closest('li'));
    if (!i) return;
    if (boton.dataset.accion === 'revisar') { revisarDrive(i); return; }
    if (boton.dataset.accion === 'quitar') {
      if (!i.espera) { quitarSinResolver(i); return; }
      // Uno que ya corrió y pidió reintentar vuelve a como estaba; uno que nunca empezó sale de la lista.
      if (!i.corrio) { quitar(i); return; }
      i.espera = false;
      i.resolver(false);
      revisar();
      return;
    }
    if (boton.dataset.accion !== 'ver') { mostrar(i, true); return; }
    i.visto = true;
    mostrar(i);
    const titulo = $('vcCopiaTitulo');
    if (!i.marco.classList.contains('grande')) { titulo.focus({ preventScroll: true }); titulo.scrollIntoView({ behavior: _scrollSuave(), block: 'nearest' }); }
    if (i.tipo === 'sinconfirmar') ventana(i).revisarCopia().then(revisar);
  });
  setInterval(revisar, 1000);
  new MutationObserver(ajustar).observe(vista, { attributes: true, attributeFilter: ['style'] });   // al entrar o salir de esta vista

  const copias = f => items.forEach(i => { try { f(ventana(i)); } catch (e) {} });   // una copia que todavía carga se saltea
  window.VariosClientes = {
    pedirTurno, soltarTurno, enCurso, recibir, ocupado, abrir,
    pausarClave: () => copias(w => w.copiaEsperarClave()),
    claveLista: clave => { copias(w => w.copiaClaveLista(clave)); setTimeout(revisar, 0); },
  };
  pintar();
})();
