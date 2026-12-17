// ============================================================
// Recibos de sueldo — arma un solo PDF con una hoja A4 apaisada por recibo:
// el original a la izquierda y el duplicado a la derecha.
// Todo pasa en el navegador: los archivos no se mandan a ningún lado.
// ============================================================

const RECIBOS_ANCHO = 841.89, RECIBOS_ALTO = 595.28;   // A4 apaisada, en puntos
const RECIBOS_MARGEN = 8, RECIBOS_ALTO_TITULO = 14;

const recibosEl = {
  zonaDrop: document.getElementById('recibos-zona-drop'),
  btnElegir: document.getElementById('recibos-btn-elegir'),
  inputArchivos: document.getElementById('recibos-input-archivos'),
  chips: document.getElementById('recibos-chips'),
  chipsMas: document.getElementById('recibos-chips-mas'),
  contador: document.getElementById('recibos-contador'),
  mensaje: document.getElementById('recibos-mensaje'),
  btnImprimir: document.getElementById('recibos-btn-imprimir'),
  descargar: document.getElementById('recibos-descargar'),
  repetidos: document.getElementById('recibos-repetidos'),
  progreso: document.getElementById('recibos-progreso'),
  progresoPaso: document.getElementById('recibos-progreso-paso'),
  progresoListos: document.getElementById('recibos-progreso-listos'),
  progresoRelleno: document.getElementById('recibos-progreso-relleno'),
};

// Cada elemento: { archivo, revisando, doc, paginas, error }. Con error, la burbuja va en rojo y no cuenta.
let recibosArchivos = [];
let recibosOcupado = false;
const recibosSinLibreria = typeof PDFLib === 'undefined';
let recibosPdf = null;        // { url, hojas, nombre } del PDF ya armado; se descarta cuando cambia la lista
let recibosMarco = null;      // <iframe> oculto para imprimir
let recibosMarcoListo = false; // el marco ya cargó el PDF (llegó su "load")

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------

function recibosEscapar(texto) {
  const d = document.createElement('div');
  d.textContent = texto == null ? '' : String(texto);
  return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function recibosMostrarMensaje(texto) {
  recibosEl.mensaje.textContent = texto || '';
  recibosEl.mensaje.hidden = !texto;
}

// Bloque de progreso debajo del botón, como en monitor.js. paso vacío = se oculta; trabajando = brillo en la barra.
function recibosMostrarProgreso(paso, listos = 0, total = 0, trabajando = true) {
  recibosEl.progreso.hidden = !paso;
  recibosEl.progresoRelleno.classList.remove('recibos-progreso-aviso');
  recibosEl.progresoRelleno.classList.toggle('recibos-progreso-trabajando', Boolean(paso) && trabajando);
  if (!paso) return;
  recibosEl.progresoPaso.textContent = paso;
  recibosEl.progresoListos.textContent = `${listos} de ${total}`;
  recibosEl.progresoRelleno.style.width = `${total ? listos / total * 100 : 0}%`;
}

const recibosValidos = () => recibosArchivos.filter(r => !r.error && !r.revisando);
const recibosRevisando = () => recibosArchivos.some(r => r.revisando);

// ------------------------------------------------------------
// Carga de archivos (arrastrar o elegir)
// ------------------------------------------------------------

recibosEl.btnElegir.addEventListener('click', e => {
  e.stopPropagation();
  if (!recibosBloqueado()) recibosEl.inputArchivos.click();
});

recibosEl.zonaDrop.addEventListener('click', () => {
  if (!recibosBloqueado()) recibosEl.inputArchivos.click();
});

// Con teclado se usa el botón "Elegir archivos": la zona no es otra parada de Tab que haga lo mismo.

recibosEl.inputArchivos.addEventListener('change', () => {
  recibosAgregarArchivos(recibosEl.inputArchivos.files);
  recibosEl.inputArchivos.value = ''; // permite volver a elegir el mismo archivo si lo saca y lo vuelve a poner
});

['dragenter', 'dragover'].forEach(tipo => recibosEl.zonaDrop.addEventListener(tipo, e => {
  e.preventDefault();
  if (!recibosBloqueado()) recibosEl.zonaDrop.classList.add('recibos-dropzone-activa');
}));
['dragleave', 'drop'].forEach(tipo => recibosEl.zonaDrop.addEventListener(tipo, e => {
  e.preventDefault();
  recibosEl.zonaDrop.classList.remove('recibos-dropzone-activa');
}));
recibosEl.zonaDrop.addEventListener('drop', e => {
  recibosAgregarArchivos(e.dataTransfer?.files || []);
});

function recibosBloqueado() {
  return recibosOcupado || recibosSinLibreria;
}

// Las burbujas aparecen enseguida ("revisando…") y cada una se completa cuando termina de leerse su archivo:
// la primera lectura de un PDF de 2 MB desde el disco puede tardar más de un segundo.
function recibosAgregarArchivos(lista) {
  if (recibosBloqueado()) return;
  const nuevos = [];
  let repetidos = 0;
  for (const archivo of Array.from(lista)) {
    const repetido = [...recibosArchivos, ...nuevos].some(r => r.archivo.name === archivo.name && r.archivo.size === archivo.size);
    if (repetido) repetidos++;
    else nuevos.push({ archivo, revisando: true });
  }
  if (nuevos.length) {
    recibosArchivos = [...recibosArchivos, ...nuevos]
      .sort((a, b) => a.archivo.name.localeCompare(b.archivo.name, 'es', { numeric: true }));
    recibosListaCambio();
  }
  // Nota neutra (no es un error): el archivo repetido no se suma dos veces.
  recibosMostrarRepetidos(repetidos);
  if (!nuevos.length) return;
  nuevos.forEach(async r => {
    Object.assign(r, await recibosLeer(r.archivo), { revisando: false });
    recibosDibujar();
  });
}

async function recibosLeer(archivo) {
  if (!/\.pdf$/i.test(archivo.name)) return { archivo, error: 'no es un PDF' };
  try {
    const doc = await PDFLib.PDFDocument.load(await archivo.arrayBuffer());
    const paginas = doc.getPageCount();
    if (!paginas) return { archivo, error: 'no se puede abrir' };
    return { archivo, doc, paginas };
  } catch (e) {
    // En pdf-lib 1.17.1 el EncryptedPDFError llega como Error común (sin ese nombre ni su clase): se reconoce por el texto.
    const conClave = e?.name === 'EncryptedPDFError' || /\bis encrypted\b/.test(e?.message || '');
    return { archivo, error: conClave ? 'tiene contraseña' : 'no se puede abrir' };
  }
}

// ------------------------------------------------------------
// Burbujas, contador y botones
// ------------------------------------------------------------

function recibosMostrarRepetidos(n) {
  recibosEl.repetidos.textContent = !n ? '' : n === 1 ? '1 archivo ya estaba en la lista' : `${n} archivos ya estaban en la lista`;
  recibosEl.repetidos.hidden = !n;
}

function recibosListaCambio() {
  recibosDescartarPdf();
  recibosMostrarRepetidos(0);
  recibosMostrarMensaje('');
  recibosMostrarProgreso('');
  recibosDibujar();
}

function recibosDibujar() {
  // Primero los que tienen error, como en el Monitor: un recibo con contraseña no queda escondido en el medio.
  // Mientras se revisa, se deja el orden de carga para que las burbujas no salten bajo el dedo.
  const ordenar = !recibosRevisando();
  const enOrden = recibosArchivos.map((r, i) => ({ r, i })).sort((a, b) => (ordenar ? Boolean(b.r.error) - Boolean(a.r.error) : 0) || a.i - b.i);
  recibosEl.chips.innerHTML = enOrden.map(({ r, i }) => {
    const nombre = recibosEscapar(r.archivo.name);
    const texto = r.error ? `<span class="recibos-chip-archivo">${nombre}</span> ${recibosEscapar(r.error)}`
      : r.revisando ? `${nombre} · revisando…` : nombre;
    const clase = r.error ? ' recibos-chip-error' : r.revisando ? ' recibos-chip-revisando' : '';
    return `<li class="recibos-chip${clase}" title="${nombre}">
      <span>${texto}</span>
      <button type="button" class="recibos-chip-quitar" data-indice="${i}" aria-label="Sacar ${nombre}"${recibosOcupado ? ' disabled' : ''}>✕</button>
    </li>`;
  }).join('');

  const validos = recibosValidos();
  const hojas = validos.reduce((s, r) => s + r.paginas, 0);
  // Una sola línea de estado: lo que sale y, si hay, cuántos tienen problema y qué hacer con ellos.
  const conError = recibosArchivos.filter(r => r.error);
  const partes = [];
  if (validos.length) partes.push(`${validos.length} ${validos.length === 1 ? 'archivo' : 'archivos'} · ${hojas} ${hojas === 1 ? 'hoja' : 'hojas'}`);
  if (conError.length) {
    const uno = conError.length === 1;
    const conClave = conError.some(r => r.error === 'tiene contraseña');
    const que = validos.length ? `${conError.length} con problema` : `${conError.length} ${uno ? 'archivo' : 'archivos'} con problema`;
    partes.push(`${que}: ${uno ? 'sacalo' : 'sacalos'}${conClave ? ` o ${uno ? 'reemplazalo' : 'reemplazalos'} por el PDF sin contraseña` : ''}`);
  }
  recibosEl.contador.hidden = !partes.length;
  recibosEl.contador.textContent = partes.join(' · ');
  recibosChipsMas();

  recibosEl.btnImprimir.disabled = recibosBloqueado() || recibosRevisando() || !validos.length;
  if (recibosRevisando()) {
    recibosMostrarProgreso('Revisando archivos', recibosArchivos.filter(r => !r.revisando).length, recibosArchivos.length);
  } else if (!recibosOcupado && !recibosPdf) {
    recibosMostrarProgreso('');
  }
  recibosEl.btnElegir.disabled = recibosBloqueado();
  recibosEl.zonaDrop.classList.toggle('recibos-dropzone-bloqueada', recibosBloqueado());
}

// Con muchas burbujas la caja se desplaza: se avisa cuántas quedan abajo sin ver.
function recibosChipsMas() {
  const abajo = recibosEl.chips.getBoundingClientRect().bottom;
  const n = [...recibosEl.chips.children].filter(li => {
    const r = li.getBoundingClientRect();
    return r.bottom > abajo + 1;   // cortada a medias también cuenta
  }).length;
  recibosEl.chipsMas.textContent = n ? `y ${n} más, desplazá la lista` : '';
  recibosEl.chipsMas.hidden = !n;
}
recibosEl.chips.addEventListener('scroll', recibosChipsMas, { passive: true });
window.addEventListener('resize', recibosChipsMas);

recibosEl.chips.addEventListener('click', e => {
  const boton = e.target.closest('.recibos-chip-quitar');
  if (!boton || recibosOcupado) return;
  const lugar = [...recibosEl.chips.querySelectorAll('.recibos-chip-quitar')].indexOf(boton);
  recibosArchivos.splice(Number(boton.dataset.indice), 1);
  recibosListaCambio();
  // El foco va a la burbuja que quedó en el mismo lugar, o al botón de elegir si no quedan.
  const botones = recibosEl.chips.querySelectorAll('.recibos-chip-quitar');
  (botones[Math.min(lugar, botones.length - 1)] || recibosEl.btnElegir).focus();
});

// ------------------------------------------------------------
// Armar el PDF
// ------------------------------------------------------------

function recibosDescartarPdf() {
  if (recibosMarco) {
    recibosMarco.remove();
    recibosMarco = null;
  }
  recibosMarcoListo = false;
  if (recibosPdf) {
    URL.revokeObjectURL(recibosPdf.url);
    recibosPdf = null;
  }
  recibosEl.descargar.hidden = true;
  recibosEl.descargar.removeAttribute('href');
}

async function recibosArmar() {
  if (recibosPdf) return recibosPdf;
  const validos = recibosValidos();
  const total = validos.reduce((s, r) => s + r.paginas, 0);
  recibosOcupado = true;
  recibosMostrarProgreso('Armando el PDF', 0, total);
  recibosMostrarMensaje('');
  recibosDibujar();
  try {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const salida = await PDFDocument.create();
    const fuente = await salida.embedFont(StandardFonts.HelveticaBold);
    const anchoMitad = RECIBOS_ANCHO / 2 - 2 * RECIBOS_MARGEN;
    const altoUtil = RECIBOS_ALTO - 2 * RECIBOS_MARGEN - RECIBOS_ALTO_TITULO;
    let hecho = 0;
    for (const origen of validos) {
      const paginas = await salida.embedPdf(origen.doc, origen.doc.getPageIndices());
      for (const p of paginas) {
        await new Promise(r => setTimeout(r));
        const hoja = salida.addPage([RECIBOS_ANCHO, RECIBOS_ALTO]);
        // Nunca se recorta ni se gira: solo se achica para que entre en la mitad.
        const esc = Math.min(anchoMitad / p.width, altoUtil / p.height);
        const w = p.width * esc, h = p.height * esc;
        ['ORIGINAL', 'DUPLICADO'].forEach((t, i) => {
          hoja.drawPage(p, { x: i * RECIBOS_ANCHO / 2 + (RECIBOS_ANCHO / 2 - w) / 2,
                             y: RECIBOS_MARGEN + (altoUtil - h) / 2, width: w, height: h });
          const tw = fuente.widthOfTextAtSize(t, 8);
          hoja.drawText(t, { x: i * RECIBOS_ANCHO / 2 + (RECIBOS_ANCHO / 2 - tw) / 2,
                             y: RECIBOS_ALTO - RECIBOS_MARGEN - 8, size: 8, font: fuente });
        });
        hoja.drawLine({ start: { x: RECIBOS_ANCHO / 2, y: 8 }, end: { x: RECIBOS_ANCHO / 2, y: RECIBOS_ALTO - 8 },
                        thickness: 0.5, dashArray: [3, 3], color: rgb(0.4, 0.4, 0.4) });
        // El número sube cuando la hoja ya está armada, no antes.
        hecho++;
        recibosMostrarProgreso('Armando el PDF', hecho, total);
      }
    }
    const bytes = await salida.save();
    recibosPdf = { url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), hojas: total,
                   nombre: recibosNombreDescarga(validos[0].archivo.name) };
    return recibosPdf;
  } catch (e) {
    recibosMostrarProgreso('');
    recibosMostrarMensaje('No se pudo armar el PDF. Probá de nuevo.');
    return null;
  } finally {
    recibosOcupado = false;
    recibosDibujar();
  }
}

// Nombre del PDF bajado: fecha de hoy y el primer recibo, para no juntar "recibos-duplicados (1).pdf", "(2)"…
function recibosNombreDescarga(primero) {
  const hoy = new Date();
  const fecha = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  // Solo letras sin acento, números, guion y guion bajo: nada de espacios, controles ni emojis cortados.
  const base = primero.replace(/\.pdf$/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/, '');
  return `recibos-duplicados-${fecha}${base ? `-${base}` : ''}.pdf`;
}

// Armar e imprimir: arma el PDF, lo carga en un <iframe> oculto y abre el diálogo de impresión.
// Si eso falla, se abre el PDF en una pestaña nueva para imprimirlo desde ahí.
recibosEl.btnImprimir.addEventListener('click', async () => {
  if (recibosBloqueado() || recibosRevisando()) return;
  recibosMostrarRepetidos(0);
  const pdf = await recibosArmar();
  if (!pdf) return;
  // El PDF armado también se puede bajar, para guardarlo o mandarlo sin pasar por la impresión.
  recibosEl.descargar.href = pdf.url;
  recibosEl.descargar.download = pdf.nombre;
  recibosEl.descargar.hidden = false;
  recibosMostrarProgreso('Abriendo la impresión…', pdf.hojas, pdf.hojas);
  if (recibosMarco && recibosMarcoListo) {
    recibosImprimirMarco(pdf);
    return;
  }
  // Un marco que nunca terminó de cargar se descarta y se prueba de nuevo.
  if (recibosMarco) recibosMarco.remove();
  const marco = document.createElement('iframe');
  recibosMarco = marco;
  marco.className = 'recibos-marco-impresion';
  marco.title = 'PDF para imprimir';
  marco.setAttribute('aria-hidden', 'true');
  marco.tabIndex = -1;
  // Si el navegador no abre el PDF (lo descarga, o no tiene visor), el "load" no llega: a los 4 s se avisa.
  // Si llega tarde, igual se imprime y el texto pasa a "Listo".
  const plazo = setTimeout(() => {
    if (recibosMarco === marco && !recibosMarcoListo) {
      recibosMostrarProgreso('No se abrió la impresión: usá Descargar PDF', pdf.hojas, pdf.hojas, false);
      recibosEl.progresoRelleno.classList.add('recibos-progreso-aviso');
    }
  }, 4000);
  marco.addEventListener('load', () => {
    clearTimeout(plazo);
    if (recibosMarco !== marco) return;   // marco viejo, ya descartado
    recibosMarcoListo = true;
    recibosImprimirMarco(pdf);
  }, { once: true });
  marco.src = pdf.url;
  document.body.appendChild(marco);
});

function recibosImprimirMarco(pdf) {
  try {
    recibosMarco.contentWindow.focus();
    recibosMarco.contentWindow.print();
  } catch (e) {
    window.open(pdf.url, '_blank');
  }
  recibosMostrarProgreso(`Listo: se abrió la impresión (${pdf.hojas === 1 ? '1 hoja' : `${pdf.hojas} hojas`})`, pdf.hojas, pdf.hojas, false);
}

// ------------------------------------------------------------
// Arranque
// ------------------------------------------------------------

if (recibosSinLibreria) {
  recibosMostrarMensaje('No se pudo cargar el armador de PDF. Revisá la conexión y recargá la página.');
}
recibosDibujar();
