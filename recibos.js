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
  contador: document.getElementById('recibos-contador'),
  mensaje: document.getElementById('recibos-mensaje'),
  btnImprimir: document.getElementById('recibos-btn-imprimir'),
  progreso: document.getElementById('recibos-progreso'),
  progresoPaso: document.getElementById('recibos-progreso-paso'),
  progresoListos: document.getElementById('recibos-progreso-listos'),
  progresoRelleno: document.getElementById('recibos-progreso-relleno'),
};

// Cada elemento: { archivo, revisando, doc, paginas, error }. Con error, la burbuja va en rojo y no cuenta.
let recibosArchivos = [];
let recibosOcupado = false;
const recibosSinLibreria = typeof PDFLib === 'undefined';
let recibosPdf = null;        // { url } del PDF ya armado; se descarta cuando cambia la lista
let recibosMarco = null;      // <iframe> oculto para imprimir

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

// Con teclado: foco en la zona y Enter (o espacio), como en balances.js.
recibosEl.zonaDrop.addEventListener('keydown', e => {
  if (e.target !== recibosEl.zonaDrop || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  if (!recibosBloqueado()) recibosEl.inputArchivos.click();
});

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
  for (const archivo of Array.from(lista)) {
    const repetido = [...recibosArchivos, ...nuevos].some(r => r.archivo.name === archivo.name && r.archivo.size === archivo.size);
    if (!repetido) nuevos.push({ archivo, revisando: true });
  }
  if (!nuevos.length) return;
  recibosArchivos = [...recibosArchivos, ...nuevos]
    .sort((a, b) => a.archivo.name.localeCompare(b.archivo.name, 'es', { numeric: true }));
  recibosListaCambio();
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

function recibosListaCambio() {
  recibosDescartarPdf();
  recibosMostrarMensaje('');
  recibosMostrarProgreso('');
  recibosDibujar();
}

function recibosDibujar() {
  recibosEl.chips.innerHTML = recibosArchivos.map((r, i) => {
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
  recibosEl.contador.hidden = !validos.length;
  recibosEl.contador.textContent = validos.length
    ? `${validos.length} ${validos.length === 1 ? 'archivo' : 'archivos'} · ${hojas} ${hojas === 1 ? 'hoja' : 'hojas'}`
    : '';

  recibosEl.btnImprimir.disabled = recibosBloqueado() || recibosRevisando() || !validos.length;
  if (recibosRevisando()) {
    recibosMostrarProgreso('Revisando archivos', recibosArchivos.filter(r => !r.revisando).length, recibosArchivos.length);
  } else if (!recibosOcupado && !recibosPdf) {
    recibosMostrarProgreso('');
  }
  recibosEl.btnElegir.disabled = recibosBloqueado();
  recibosEl.zonaDrop.classList.toggle('recibos-dropzone-bloqueada', recibosBloqueado());
  recibosEl.zonaDrop.tabIndex = recibosBloqueado() ? -1 : 0;
}

// La fila de chips se mueve sola si no entra, igual que en monitor.js: ~40 px por segundo; al final espera 1,5 s,
// vuelve al principio y espera 1,5 s más. Se frena con el mouse encima o el foco adentro, y no se mueve con "reducir movimiento".
const RECIBOS_CHIPS_PX_POR_MS = 0.04;
const RECIBOS_CHIPS_ESPERA_MS = 1500;
const recibosMenosMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)');
let recibosChipsPausa = { mouse: false, foco: false };
let recibosChipsPosicion = 0;
let recibosChipsEsperaHasta = 0;
let recibosChipsVolver = false;
let recibosChipsUltimoT = 0;

function recibosMoverChips(t) {
  const fila = recibosEl.chips;
  const dt = recibosChipsUltimoT ? Math.min(t - recibosChipsUltimoT, 100) : 0;
  recibosChipsUltimoT = t;
  const max = fila.scrollWidth - fila.clientWidth;
  const quieta = recibosChipsPausa.mouse || recibosChipsPausa.foco || recibosMenosMovimiento.matches || max <= 0;
  if (quieta) {
    recibosChipsPosicion = fila.scrollLeft;
    recibosChipsVolver = false;
  } else if (t >= recibosChipsEsperaHasta) {
    if (recibosChipsVolver) {
      recibosChipsVolver = false;
      recibosChipsPosicion = 0;
      fila.scrollTo({ left: 0, behavior: 'smooth' });
      recibosChipsEsperaHasta = t + RECIBOS_CHIPS_ESPERA_MS;
    } else {
      // Si la fila se corrió por otro lado (rueda, chips nuevos), sigue desde ahí.
      if (Math.abs(fila.scrollLeft - recibosChipsPosicion) > 2) recibosChipsPosicion = fila.scrollLeft;
      recibosChipsPosicion = Math.min(recibosChipsPosicion + dt * RECIBOS_CHIPS_PX_POR_MS, max);
      fila.scrollLeft = recibosChipsPosicion;
      if (recibosChipsPosicion >= max) {
        recibosChipsVolver = true;
        recibosChipsEsperaHasta = t + RECIBOS_CHIPS_ESPERA_MS;
      }
    }
  }
  requestAnimationFrame(recibosMoverChips);
}
requestAnimationFrame(recibosMoverChips);

recibosEl.chips.addEventListener('mouseenter', () => { recibosChipsPausa.mouse = true; });
recibosEl.chips.addEventListener('mouseleave', () => { recibosChipsPausa.mouse = false; });
recibosEl.chips.addEventListener('focusin', e => {
  recibosChipsPausa.foco = true;
  // El chip con foco queda a la vista, fuera de los bordes desvanecidos (15 % de cada lado).
  const fila = recibosEl.chips;
  const chip = e.target.closest('.recibos-chip');
  if (!chip) return;
  const f = fila.getBoundingClientRect(), c = chip.getBoundingClientRect();
  const margen = fila.clientWidth * 0.15;
  if (c.left < f.left + margen) fila.scrollLeft -= f.left + margen - c.left;
  else if (c.right > f.right - margen) fila.scrollLeft += c.right - (f.right - margen);
});
recibosEl.chips.addEventListener('focusout', e => { recibosChipsPausa.foco = recibosEl.chips.contains(e.relatedTarget); });
// La rueda del mouse (vertical) corre la fila de costado.
recibosEl.chips.addEventListener('wheel', e => {
  const max = recibosEl.chips.scrollWidth - recibosEl.chips.clientWidth;
  if (max <= 0 || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  recibosEl.chips.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });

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
  if (recibosPdf) {
    URL.revokeObjectURL(recibosPdf.url);
    recibosPdf = null;
  }
}

async function recibosArmar() {
  if (recibosPdf) return recibosPdf;
  const validos = recibosValidos();
  const total = validos.reduce((s, r) => s + r.paginas, 0);
  recibosOcupado = true;
  recibosMostrarProgreso('Duplicando y apaisando', 0, total);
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
        hecho++;
        recibosMostrarProgreso('Duplicando y apaisando', hecho, total);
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
      }
    }
    const bytes = await salida.save();
    recibosPdf = { url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), hojas: total };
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

// Duplicar y apaisar: arma el PDF, lo carga en un <iframe> oculto y abre el diálogo de impresión.
// Si eso falla, se abre el PDF en una pestaña nueva para imprimirlo desde ahí.
recibosEl.btnImprimir.addEventListener('click', async () => {
  if (recibosBloqueado() || recibosRevisando()) return;
  const pdf = await recibosArmar();
  if (!pdf) return;
  recibosMostrarProgreso('Abriendo la impresión…', pdf.hojas, pdf.hojas);
  if (recibosMarco) {
    recibosImprimirMarco(pdf);
    return;
  }
  recibosMarco = document.createElement('iframe');
  recibosMarco.className = 'recibos-marco-impresion';
  recibosMarco.title = 'PDF para imprimir';
  recibosMarco.setAttribute('aria-hidden', 'true');
  recibosMarco.tabIndex = -1;
  recibosMarco.addEventListener('load', () => recibosImprimirMarco(pdf), { once: true });
  recibosMarco.src = pdf.url;
  document.body.appendChild(recibosMarco);
});

function recibosImprimirMarco(pdf) {
  try {
    recibosMarco.contentWindow.focus();
    recibosMarco.contentWindow.print();
  } catch (e) {
    window.open(pdf.url, '_blank');
  }
  recibosMostrarProgreso(`Listo: ${pdf.hojas === 1 ? 'se mandó 1 hoja' : `se mandaron ${pdf.hojas} hojas`} a imprimir`, pdf.hojas, pdf.hojas, false);
}

// ------------------------------------------------------------
// Arranque
// ------------------------------------------------------------

if (recibosSinLibreria) {
  recibosMostrarMensaje('No se pudo cargar el armador de PDF. Revisá la conexión y recargá la página.');
}
recibosDibujar();
