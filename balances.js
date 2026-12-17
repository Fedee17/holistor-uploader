// ============================================================
// Balances Bancarios — lógica de la página
// Todo el código de este archivo usa nombres con prefijo
// "balances" para no chocar nunca con el JS de Holistor.
// ============================================================

const BALANCES_URL_BASE = 'https://fede123.app.n8n.cloud/webhook';

// Tiempos del seguimiento y de los pedidos (fáciles de cambiar acá)
// Cada consulta de balances-estado cuenta como una ejecución de n8n: se consulta rápido al
// principio y después más espaciado.
const BALANCES_POLLING_RAPIDO_MS = 3000;              // espera entre consultas durante los primeros instantes
const BALANCES_POLLING_RAPIDO_DURANTE_MS = 30 * 1000; // cuánto dura ese ritmo rápido, desde que arranca el seguimiento
const BALANCES_POLLING_LENTO_MS = 10 * 1000;          // espera entre consultas pasado ese tiempo
const BALANCES_ESTADO_LIMITE_PEDIDO_MS = 30 * 1000;   // límite de cada consulta de estado
// Espera después de cada fallo seguido, antes de reintentar. Al fallo número (largo + 1) se rinde.
const BALANCES_REINTENTOS_ESPERA_MS = [5 * 1000, 15 * 1000, 40 * 1000];
const BALANCES_RETRY_AFTER_MAXIMO_MS = 60 * 1000;     // tope de la espera pedida por el servidor (429/503 con Retry-After)
const BALANCES_TIMEOUT_MINIMO_MS = 5 * 60 * 1000;     // tiempo máximo de seguimiento, como mínimo
const BALANCES_TIMEOUT_POR_PDF_MS = 60 * 1000;        // minutos extra de seguimiento por cada PDF subido
const BALANCES_LIMITE_RESET_MS = 60 * 1000;
const BALANCES_LIMITE_UPLOAD_MS = 180 * 1000;
const BALANCES_LIMITE_PROCESAR_MS = 60 * 1000;
const BALANCES_ESPERA_SUBIDA_MS = 15 * 1000;          // tope para que el servidor confirme que guardó los PDFs subidos
const BALANCES_ESPERA_SUBIDA_CONSULTA_MS = 500;       // cada cuánto se consulta mientras se espera esa confirmación

// Estado en memoria de esta pestaña (se pierde al recargar, es normal)
const balancesEstado = {
  clientes: [],           // [{cliente, bancos: [...]}, ...]
  archivos: [],           // File[] elegidos por el usuario, pendientes de procesar
  ultimoProceso: null,    // {cliente, totalPdfs} del último proceso iniciado, para poder volver a consultar su estado
  archivosCorrida: [],    // File[] de la última corrida, para poder reenviar uno protegido sin que lo vuelvan a elegir
  procesando: false,      // true mientras corre un proceso (o se retoma su estado): traba el Paso 1 y el Paso 2
  ignorados: { noPdf: 0, repetidos: 0 }, // archivos descartados en el último agregado, para avisarlo en el contador
  paraReprocesar: new Map(), // File → 'otroCliente' | 'banco': los que quedaron en la lista para volver a procesar
  clienteDeLaUrl: new URLSearchParams(location.search).get('cliente') || '', // ?cliente=<CUIT> (desde Saldos por cuenta)
};

// Códigos de fallo que devuelve balances-estado cuando un PDF está protegido
const BALANCES_CODIGO_PDF_CON_CLAVE = 'PDF_CON_CLAVE';
const BALANCES_CODIGO_CLAVE_INCORRECTA = 'CLAVE_INCORRECTA';
// Código de fallo cuando "procesar" no encontró ningún PDF subido (no corresponde a un archivo en particular)
const BALANCES_CODIGO_SIN_PDFS = 'SIN_PDFS';

// Grupos de fallos de la tarjeta "No se guardaron", en este orden. `queHacer(n)`: una línea corta con
// la acción, en singular o plural según la cantidad de archivos (los de banco y otro cliente se arman
// con el cliente, en balancesQueHacer). Un fallo sin código o con un código que no está acá va a
// "Otros problemas" (el último).
const BALANCES_GRUPOS_FALLOS = [
  { id: 'otroCliente', codigos: ['CUIT_OTRO_CLIENTE'], titulo: 'Resumen de otro cliente' },
  { id: 'banco', codigos: ['BANCO_NO_HABILITADO'], titulo: 'Banco no habilitado para este cliente' },
  { id: 'sinTexto', codigos: ['PDF_SIN_TEXTO'], titulo: 'PDF sin texto',
    queHacer: n => `${n === 1 ? 'bajalo' : 'bajalos'} de nuevo del home banking (no ${n === 1 ? 'lo imprimas' : 'los imprimas'} a PDF)` },
  { id: 'formato', codigos: ['FORMATO_NO_ADMITIDO'], titulo: 'Formato no admitido',
    queHacer: n => `${n === 1 ? 'es el listado' : 'son el listado'} «Últimos Movimientos»: subí el resumen mensual de la cuenta` },
  { id: 'sinLectura', codigos: ['BANCO_RECHAZADO'], titulo: 'Banco sin lectura',
    queHacer: () => 'por ahora se leen Galicia, Nación, Santander, Macro y Credicoop' },
  { id: 'clave', codigos: [BALANCES_CODIGO_PDF_CON_CLAVE, BALANCES_CODIGO_CLAVE_INCORRECTA], titulo: 'PDF con contraseña',
    queHacer: n => `si omitiste la contraseña, ${n === 1 ? 'volvé a subirlo' : 'volvé a subirlos'}` },
  // Lo leído no cierra con los saldos del resumen. n8n no manda código: se detecta por el texto del motivo
  { id: 'noConcilia', codigos: ['NO_CONCILIA'], texto: /no concilia/i, titulo: 'No concilia',
    queHacer: () => 'revisá el PDF' },
  { id: 'otros', codigos: [], titulo: 'Otros problemas',
    queHacer: () => 'mirá el detalle de cada archivo' },
];
// Archivo con el que el servidor informa que no pudo actualizar la hoja de resultados (no es un PDF)
const BALANCES_ARCHIVO_HOJA = 'Hoja RESULTADOS';
const BALANCES_RENGLONES_VISIBLES = 3; // renglones por grupo antes del botón "y N más"

// Bancos que el sistema sabe leer (los únicos que acepta el servidor al dar de alta)
const BALANCES_BANCOS = ['Galicia', 'Macro', 'Nación', 'Santander', 'Credicoop'];

// ------------------------------------------------------------
// Referencias a elementos del DOM (se buscan una sola vez al cargar)
// ------------------------------------------------------------

const el = {
  selectCliente: document.getElementById('balances-select-cliente'),
  cuitCliente: document.getElementById('balances-cuit-cliente'),
  bancosHabilitados: document.getElementById('balances-bancos-habilitados'),
  btnAltaCliente: document.getElementById('balances-btn-alta-cliente'),
  btnAltaBanco: document.getElementById('balances-btn-alta-banco'),
  clientesError: document.getElementById('balances-clientes-error'),
  btnReintentarClientes: document.getElementById('balances-btn-reintentar-clientes'),

  altaCliente: document.getElementById('balances-alta-cliente'),
  altaNombre: document.getElementById('balances-alta-nombre'),
  altaCuit: document.getElementById('balances-alta-cuit'),
  altaCuitEstado: document.getElementById('balances-alta-cuit-estado'),
  altaClienteBancos: document.getElementById('balances-alta-cliente-bancos'),
  btnConfirmarCliente: document.getElementById('balances-btn-confirmar-cliente'),
  btnCancelarCliente: document.getElementById('balances-btn-cancelar-cliente'),

  altaBanco: document.getElementById('balances-alta-banco'),
  altaBancoCliente: document.getElementById('balances-alta-banco-cliente'),
  altaBancoBancos: document.getElementById('balances-alta-banco-bancos'),
  btnConfirmarBanco: document.getElementById('balances-btn-confirmar-banco'),
  btnCancelarBanco: document.getElementById('balances-btn-cancelar-banco'),

  altaMensaje: document.getElementById('balances-alta-mensaje'),

  seccionCliente: document.getElementById('balances-seccion-cliente'),
  seccionUpload: document.getElementById('balances-seccion-upload'),
  zonaDrop: document.getElementById('balances-zona-drop'),
  inputArchivos: document.getElementById('balances-input-archivos'),
  listaArchivos: document.getElementById('balances-lista-archivos'),
  btnProcesar: document.getElementById('balances-btn-procesar'),
  listaCabecera: document.getElementById('balances-lista-cabecera'),
  contadorArchivos: document.getElementById('balances-contador-archivos'),
  btnQuitarTodos: document.getElementById('balances-btn-quitar-todos'),

  seccionEstado: document.getElementById('balances-seccion-estado'),
  estadoSubtitulo: document.getElementById('balances-estado-subtitulo'),
  estadoQue: document.getElementById('balances-estado-que'),
  barraProgreso: document.getElementById('balances-barra-progreso-relleno'),
  estadoTexto: document.getElementById('balances-estado-texto'),

  seccionResultados: document.getElementById('balances-seccion-resultados'),
  resultadoSubtitulo: document.getElementById('balances-resultado-subtitulo'),
  resultadoResumen: document.getElementById('balances-resultado-resumen'),
  resultadoAvisos: document.getElementById('balances-resultado-avisos'),
  resultadoFallos: document.getElementById('balances-resultado-fallos'),
  linkTabla: document.getElementById('balances-link-tabla'),
  btnReconsultar: document.getElementById('balances-btn-reconsultar'),
  btnNuevaCarga: document.getElementById('balances-btn-nueva-carga'),

  dialogoClave: document.getElementById('balances-dialogo-clave'),
  dialogoForm: document.getElementById('balances-dialogo-form'),
  dialogoArchivo: document.getElementById('balances-dialogo-archivo'),
  dialogoInput: document.getElementById('balances-dialogo-clave-input'),
  dialogoMostrar: document.getElementById('balances-dialogo-mostrar'),
  dialogoParaTodos: document.getElementById('balances-dialogo-para-todos'),
  dialogoParaTodosInput: document.getElementById('balances-dialogo-para-todos-input'),
  dialogoMensaje: document.getElementById('balances-dialogo-mensaje'),
  dialogoDesbloquear: document.getElementById('balances-dialogo-desbloquear'),
  dialogoOmitir: document.getElementById('balances-dialogo-omitir'),
};

// ------------------------------------------------------------
// Paso 1: cargar la lista de clientes desde el webhook
// ------------------------------------------------------------

async function balancesCargarClientes() {
  el.selectCliente.innerHTML = '<option value="">Cargando clientes…</option>';
  el.cuitCliente.value = ''; // se vuelve a llenar cuando se elige un cliente
  balancesMostrarErrorClientes(false);

  try {
    const resp = await sesionFetch(`${BALANCES_URL_BASE}/balances-clientes`);
    if (!resp.ok) throw new Error('El servidor respondió con un error');
    const data = await resp.json();

    balancesEstado.clientes = data.clientes || [];

    if (balancesEstado.clientes.length === 0) {
      el.selectCliente.innerHTML = '<option value="">No hay clientes cargados todavía</option>';
      return;
    }

    el.selectCliente.innerHTML = '<option value="" disabled selected hidden>Elegí un cliente</option>' +
      balancesEstado.clientes
        .map(c => `<option value="${balancesEscapar(c.cliente)}">${balancesEscapar(c.cliente)}</option>`)
        .join('');

    // Si se llega desde Saldos por cuenta (balances.html?cliente=<CUIT>), ese cliente queda elegido.
    // Se compara solo por CUIT (sin guiones ni espacios). Solo en la primera carga; si no coincide, no se elige nada.
    const pedido = balancesEstado.clienteDeLaUrl;
    balancesEstado.clienteDeLaUrl = '';
    if (pedido) {
      const cuitPedido = balancesSoloNumerosCuit(pedido);
      const info = cuitPedido.length === 11 && balancesEstado.clientes.find(c => balancesSoloNumerosCuit(c.cuit) === cuitPedido);
      if (info) {
        el.selectCliente.value = info.cliente;
        el.selectCliente.dispatchEvent(new Event('change'));
      }
    }

  } catch (err) {
    balancesEstado.clientes = [];
    el.selectCliente.innerHTML = '<option value="">No se pudo cargar la lista</option>';
    balancesMostrarErrorClientes(true);
    console.error('Error cargando clientes:', err);
  }
}

// Cartel "No se pudieron cargar los clientes. Reintentar". Con la lista sin cargar no se ofrecen
// las altas: los controles de CUIT y nombre repetidos no tendrían contra qué comparar.
function balancesMostrarErrorClientes(mostrar) {
  el.clientesError.hidden = !mostrar;
  el.btnAltaCliente.disabled = mostrar;
  el.btnAltaBanco.disabled = mostrar;
  if (mostrar) balancesAbrirAlta(null);
}

el.btnReintentarClientes.addEventListener('click', balancesCargarClientes);

// "Procesar" se puede tocar si no hay un proceso en curso, hay PDFs en la lista y hay un cliente elegido
function balancesPuedeProcesar() {
  return !balancesEstado.procesando && balancesEstado.archivos.length > 0 && !!el.selectCliente.value;
}

const BALANCES_TEXTO_ZONA = el.zonaDrop.querySelector('p').textContent;

// Traba (o destraba) el cliente y el Paso 2 mientras hay un proceso en curso, y los oculta:
// durante el proceso solo queda a la vista el avance. Al destrabar vuelven a verse siempre.
// No se usa `inert`: con la zona inerte el navegador no avisa del archivo soltado y lo abriría
// en la pestaña, perdiendo el proceso. La zona sigue recibiendo el arrastre y lo descarta.
function balancesBloquearCarga(bloquear) {
  balancesEstado.procesando = bloquear;
  el.selectCliente.disabled = bloquear;
  el.seccionUpload.classList.toggle('balances-procesando', bloquear);
  el.seccionCliente.hidden = bloquear;
  el.seccionUpload.hidden = bloquear;
  el.zonaDrop.setAttribute('aria-disabled', String(bloquear));
  el.zonaDrop.tabIndex = bloquear ? -1 : 0;
  el.zonaDrop.querySelector('p').textContent = bloquear ? 'Esperá a que termine el proceso' : BALANCES_TEXTO_ZONA;
  balancesBloquearBotonesLista();
}

// ✕ y "Quitar todos" deshabilitados mientras se procesa (también si la lista se vuelve a dibujar)
function balancesBloquearBotonesLista() {
  el.btnQuitarTodos.disabled = balancesEstado.procesando;
  el.listaArchivos.querySelectorAll('.balances-archivo-quitar').forEach(b => { b.disabled = balancesEstado.procesando; });
}

// Mientras se procesa, un archivo soltado en cualquier lugar de la página se descarta
// (si no, Chrome lo abre en la pestaña y se pierde el proceso)
['dragover', 'drop'].forEach(tipo => window.addEventListener(tipo, ev => {
  if (!balancesEstado.procesando) return;
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
}));

// Escapa texto para que no rompa el HTML si un nombre de cliente
// tuviera caracteres especiales (< > & " ' etc.), también dentro de atributos
function balancesEscapar(texto) {
  const d = document.createElement('div');
  d.textContent = texto;
  return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Chip de banco con el color de cada banco (mismos tokens --tabla-* que Saldos por cuenta).
// Un banco desconocido va con el color de acento.
function balancesClaveBanco(banco) {
  const limpio = String(banco || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return ['galicia', 'macro', 'nacion', 'santander', 'credicoop'].includes(limpio) ? limpio : null;
}

// `cantidad` (opcional) se agrega después del nombre, por ejemplo "Galicia 9"
function balancesChipBanco(banco, cantidad) {
  const clave = balancesClaveBanco(banco);
  const color = clave ? `var(--tabla-${clave})` : 'var(--tabla-acento)';
  const extra = cantidad === undefined ? '' : ` <span class="balances-num">${Number(cantidad) || 0}</span>`;
  return `<span class="tabla-chip" style="--c:${color}">${balancesEscapar(banco)}${extra}</span>`;
}

// Cuando cambia el cliente elegido, mostramos qué bancos tiene habilitados
// y habilitamos/deshabilitamos el botón de procesar según haya archivos.
el.selectCliente.addEventListener('change', () => {
  const nombre = el.selectCliente.value;
  const info = balancesEstado.clientes.find(c => c.cliente === nombre);
  el.cuitCliente.value = info ? balancesFormatearCuit(info.cuit) : '';

  el.bancosHabilitados.innerHTML = info
    ? '<span class="balances-nota">Bancos habilitados</span>' + info.bancos.map(b => balancesChipBanco(b)).join('')
    : '';

  el.btnProcesar.disabled = !balancesPuedeProcesar();

  // Si está abierto "Agregar banco a un cliente", se redibuja para el cliente nuevo
  if (!el.altaBanco.hidden) balancesRedibujarAltaBanco();
});

// ------------------------------------------------------------
// Alta de cliente / alta de banco a un cliente (un formulario por vez)
// ------------------------------------------------------------

el.btnAltaCliente.addEventListener('click', () => balancesAbrirAlta(el.altaCliente.hidden ? 'cliente' : null));
el.btnAltaBanco.addEventListener('click', () => balancesAbrirAlta(el.altaBanco.hidden ? 'banco' : null));
el.btnCancelarCliente.addEventListener('click', () => balancesAbrirAlta(null));
el.btnCancelarBanco.addEventListener('click', () => balancesAbrirAlta(null));

// Abre el formulario pedido ('cliente' o 'banco') y cierra el otro; con null cierra los dos. Siempre limpia.
function balancesAbrirAlta(cual) {
  el.altaCliente.hidden = cual !== 'cliente';
  el.altaBanco.hidden = cual !== 'banco';
  el.btnAltaCliente.setAttribute('aria-expanded', String(cual === 'cliente'));
  el.btnAltaBanco.setAttribute('aria-expanded', String(cual === 'banco'));
  balancesMostrarMensajeAlta('', 'nota');

  el.altaNombre.value = '';
  el.altaCuit.value = '';
  el.altaCuitEstado.textContent = '';
  balancesDibujarCasillas(el.altaClienteBancos, 'balances-alta-cliente-banco', []);
  if (cual === 'banco') balancesRedibujarAltaBanco();

  if (cual === 'cliente') el.altaNombre.focus();
}

// Una casilla por banco de BALANCES_BANCOS. Los de `yaTiene` van tildados, deshabilitados y con "(ya habilitado)".
function balancesDibujarCasillas(contenedor, nombreGrupo, yaTiene) {
  contenedor.innerHTML = BALANCES_BANCOS.map(banco => {
    const ya = yaTiene.includes(banco);
    return `
      <label class="balances-banco${ya ? ' balances-banco-ya' : ''}">
        <input type="checkbox" name="${nombreGrupo}" value="${balancesEscapar(banco)}"${ya ? ' checked disabled' : ''}>
        ${balancesEscapar(banco)}${ya ? ' (ya habilitado)' : ''}
      </label>`;
  }).join('');
}

function balancesBancosTildados(contenedor) {
  return [...contenedor.querySelectorAll('input:not([disabled]):checked')].map(i => i.value);
}

// Para comparar nombres de cliente sin que importen mayúsculas ni espacios de más
function balancesNormalizarNombre(nombre) {
  return String(nombre || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// CUIT: solo los números
function balancesSoloNumerosCuit(texto) {
  return String(texto || '').replace(/\D/g, '');
}

// 11 números con dígito verificador correcto (misma regla que n8n, "Validar y Preparar Alta")
function balancesCuitValido(texto) {
  const n = balancesSoloNumerosCuit(texto);
  if (n.length !== 11) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((acc, p, i) => acc + p * Number(n[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 11) dv = 0;
  if (dv === 10) dv = 9;
  return dv === Number(n[10]);
}

// "20123456786" → "20-12345678-6". Si no son 11 números, devuelve ''
function balancesFormatearCuit(texto) {
  const n = balancesSoloNumerosCuit(texto);
  return n.length === 11 ? `${n.slice(0, 2)}-${n.slice(2, 10)}-${n.slice(10)}` : '';
}

// Aviso en vivo debajo del CUIT del alta (el control que frena el alta se hace al confirmar)
el.altaCuit.addEventListener('input', () => {
  const n = balancesSoloNumerosCuit(el.altaCuit.value);
  let texto = '';
  let clase = 'balances-nota';
  if (n.length > 11) {
    texto = 'Tiene más de 11 números.';
    clase += ' balances-cuit-error';
  } else if (n.length === 11 && balancesCuitValido(n)) {
    texto = '✓ CUIT válido';
    clase += ' balances-cuit-ok';
    el.altaCuit.value = balancesFormatearCuit(n);
  } else if (n.length === 11) {
    texto = 'El dígito verificador no coincide. Revisá el número.';
    clase += ' balances-cuit-error';
  }
  el.altaCuitEstado.textContent = texto;
  el.altaCuitEstado.className = clase;
});

function balancesBancosDe(cliente) {
  const info = balancesEstado.clientes.find(c => c.cliente === cliente);
  return info ? info.bancos : [];
}

// Redibuja "Agregar banco a un cliente" según el cliente elegido en el selector
function balancesRedibujarAltaBanco() {
  const cliente = el.selectCliente.value;
  const tiene = balancesBancosDe(cliente);
  const faltan = BALANCES_BANCOS.filter(b => !tiene.includes(b));

  if (!cliente) {
    el.altaBancoCliente.textContent = 'Elegí primero un cliente arriba';
  } else {
    // El CUIT se muestra, no se edita: el servidor usa el que ya tiene el cliente
    const info = balancesEstado.clientes.find(c => c.cliente === cliente);
    const cuit = balancesFormatearCuit(info && info.cuit);
    el.altaBancoCliente.innerHTML = `${balancesEscapar(cliente)} · ` +
      (cuit ? `CUIT <span class="balances-num">${cuit}</span>` : 'sin CUIT cargado');
  }
  balancesDibujarCasillas(el.altaBancoBancos, 'balances-alta-banco-banco', tiene);
  el.btnConfirmarBanco.disabled = !cliente || faltan.length === 0;

  // El aviso es de este cliente: al cambiar de cliente se saca o se vuelve a poner
  balancesMostrarMensajeAlta(cliente && faltan.length === 0 ? 'Este cliente ya tiene todos los bancos habilitados.' : '', 'alerta');
}

// Manda un pedido por banco, uno después del otro (el servidor guarda estado entre pedidos).
// `cuit` (opcional) va solo en el alta de cliente; al agregar bancos el servidor usa el que ya tiene.
// Devuelve { guardados, yaEstaban, fallidos: [{banco, error}] }.
async function balancesAgregarBancos(cliente, bancos, cuit) {
  const resultado = { guardados: [], yaEstaban: [], fallidos: [] };
  for (const banco of bancos) {
    try {
      const resp = await sesionFetch(`${BALANCES_URL_BASE}/balances-agregar-cliente-banco`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuit ? { cliente, banco, cuit } : { cliente, banco }),
      });
      const data = await resp.json();
      if (!data.ok) {
        // Si el servidor rechaza (por ejemplo, por el CUIT), los demás bancos fallarían por lo mismo: se corta acá
        resultado.fallidos.push({ banco, error: data.mensaje || data.error || 'no se pudo guardar' });
        break;
      } else if (data.yaExistia) {
        resultado.yaEstaban.push(banco);
      } else {
        resultado.guardados.push(banco);
      }
    } catch (err) {
      console.error('Error agregando cliente/banco:', err);
      resultado.fallidos.push({ banco, error: 'no se pudo conectar con el servidor' });
    }
  }
  return resultado;
}

// Texto del error parcial: qué se guardó y qué no
function balancesTextoErrorParcial(resultado) {
  const partes = [];
  const ok = [...resultado.guardados, ...resultado.yaEstaban];
  // No se guardó nada y hubo un solo rechazo: alcanza con el texto del servidor
  if (ok.length === 0 && resultado.fallidos.length === 1) return resultado.fallidos[0].error;
  if (ok.length) partes.push(`Se ${ok.length === 1 ? 'agregó' : 'agregaron'} ${ok.join(', ')}.`);
  resultado.fallidos.forEach(f => partes.push(`No se pudo agregar ${f.banco}: ${f.error}.`));
  return partes.join(' ');
}

el.btnConfirmarCliente.addEventListener('click', async () => {
  const cliente = el.altaNombre.value.trim();
  const bancos = balancesBancosTildados(el.altaClienteBancos);

  if (!cliente) {
    balancesMostrarMensajeAlta('Escribí el nombre del cliente.', 'error');
    el.altaNombre.focus();
    return;
  }
  const cuit = balancesSoloNumerosCuit(el.altaCuit.value);
  if (!cuit) {
    balancesMostrarMensajeAlta('Escribí el CUIT del cliente.', 'error');
    el.altaCuit.focus();
    return;
  }
  if (!balancesCuitValido(cuit)) {
    balancesMostrarMensajeAlta('El CUIT no es válido: revisá el número.', 'error');
    el.altaCuit.focus();
    return;
  }
  const duenioCuit = balancesEstado.clientes.find(c => balancesSoloNumerosCuit(c.cuit) === cuit);
  if (duenioCuit) {
    balancesMostrarMensajeAlta(`Ese CUIT ya es del cliente ${duenioCuit.cliente}.`, 'error');
    el.altaCuit.focus();
    return;
  }
  if (bancos.length === 0) {
    balancesMostrarMensajeAlta('Tildá al menos un banco.', 'error');
    return;
  }
  const normalizado = balancesNormalizarNombre(cliente);
  if (balancesEstado.clientes.some(c => balancesNormalizarNombre(c.cliente) === normalizado)) {
    balancesMostrarMensajeAlta('Ese cliente ya existe. Usá «Agregar banco a un cliente».', 'error');
    return;
  }

  el.btnConfirmarCliente.disabled = true;
  el.btnCancelarCliente.disabled = true;
  balancesMostrarMensajeAlta('Guardando…', 'nota');

  const resultado = await balancesAgregarBancos(cliente, bancos, cuit);

  // Se refresca la lista para que el cliente nuevo aparezca en el desplegable y quede elegido
  await balancesCargarClientes();
  if (balancesEstado.clientes.some(c => c.cliente === cliente)) {
    el.selectCliente.value = cliente;
    el.selectCliente.dispatchEvent(new Event('change'));
  }

  el.btnConfirmarCliente.disabled = false;
  el.btnCancelarCliente.disabled = false;

  if (resultado.fallidos.length === 0) {
    balancesAbrirAlta(null);
    balancesMostrarMensajeAlta(`Cliente "${cliente}" agregado con ${[...resultado.guardados, ...resultado.yaEstaban].join(', ')}.`, 'exito');
  } else {
    balancesMostrarMensajeAlta(balancesTextoErrorParcial(resultado), 'error');
  }
});

el.btnConfirmarBanco.addEventListener('click', async () => {
  const cliente = el.selectCliente.value;
  if (!cliente) return;
  const bancos = balancesBancosTildados(el.altaBancoBancos);

  if (bancos.length === 0) {
    balancesMostrarMensajeAlta('Tildá al menos un banco.', 'error');
    return;
  }

  el.btnConfirmarBanco.disabled = true;
  el.btnCancelarBanco.disabled = true;
  balancesMostrarMensajeAlta('Guardando…', 'nota');

  const resultado = await balancesAgregarBancos(cliente, bancos);

  // Se refresca la lista manteniendo el cliente elegido; el change redibuja chips y casillas
  await balancesCargarClientes();
  el.selectCliente.value = cliente;
  el.selectCliente.dispatchEvent(new Event('change'));

  el.btnCancelarBanco.disabled = false;

  if (resultado.fallidos.length === 0) {
    // Un "ya estaba" no es error (puede pasar si dos personas cargan a la vez): se informa nomás
    const yaEstaban = resultado.yaEstaban.length ? ` (${resultado.yaEstaban.join(', ')} ya ${resultado.yaEstaban.length === 1 ? 'estaba' : 'estaban'})` : '';
    const tieneTodos = BALANCES_BANCOS.every(b => balancesBancosDe(cliente).includes(b));
    balancesMostrarMensajeAlta(
      `Listo: ${cliente} ahora tiene ${balancesBancosDe(cliente).join(', ')}${yaEstaban}.${tieneTodos ? ' Ya tiene todos los bancos habilitados.' : ''}`,
      'exito'
    );
  } else {
    balancesMostrarMensajeAlta(balancesTextoErrorParcial(resultado), 'error');
  }
});

function balancesMostrarMensajeAlta(texto, tipo) {
  el.altaMensaje.textContent = texto;
  el.altaMensaje.className = tipo === 'error' ? 'balances-mensaje balances-mensaje-error'
    : tipo === 'exito' ? 'balances-mensaje balances-mensaje-exito'
    : tipo === 'alerta' ? 'balances-mensaje balances-mensaje-alerta'
    : 'balances-nota';
}

// ------------------------------------------------------------
// Carga de archivos (drag & drop + selector)
// ------------------------------------------------------------

el.zonaDrop.addEventListener('click', () => {
  if (!balancesEstado.procesando) el.inputArchivos.click();
});

el.zonaDrop.addEventListener('keydown', (ev) => {
  if (balancesEstado.procesando) return;
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    el.inputArchivos.click();
  }
});

el.inputArchivos.addEventListener('change', () => {
  balancesAgregarArchivos(el.inputArchivos.files);
  el.inputArchivos.value = ''; // permite volver a elegir el mismo archivo si lo saca y lo vuelve a poner
});

el.zonaDrop.addEventListener('dragover', (ev) => {
  ev.preventDefault();
  if (balancesEstado.procesando) return; // lo descarta el manejador de window
  el.zonaDrop.classList.add('balances-dropzone-activa');
});

el.zonaDrop.addEventListener('dragleave', () => {
  el.zonaDrop.classList.remove('balances-dropzone-activa');
});

el.zonaDrop.addEventListener('drop', (ev) => {
  ev.preventDefault();
  el.zonaDrop.classList.remove('balances-dropzone-activa');
  if (balancesEstado.procesando) return;
  balancesAgregarArchivos(ev.dataTransfer.files);
});

function balancesAgregarArchivos(fileList) {
  const ignorados = { noPdf: 0, repetidos: 0 };
  for (const archivo of fileList) {
    if (archivo.type !== 'application/pdf') { ignorados.noPdf++; continue; } // se avisa en el contador

    const yaEstaba = balancesEstado.archivos.some(a => a.name === archivo.name && a.size === archivo.size);
    if (yaEstaba) { ignorados.repetidos++; continue; }

    balancesEstado.archivos.push(archivo);
  }
  balancesEstado.ignorados = ignorados;
  balancesRenderizarListaArchivos();
}

function balancesQuitarArchivo(indice) {
  balancesEstado.archivos.splice(indice, 1);
  balancesEstado.ignorados = { noPdf: 0, repetidos: 0 };
  balancesRenderizarListaArchivos();
}

function balancesQuitarTodos() {
  balancesEstado.archivos = [];
  balancesEstado.ignorados = { noPdf: 0, repetidos: 0 };
  el.inputArchivos.value = ''; // para poder volver a elegir los mismos PDFs
  balancesRenderizarListaArchivos();
}

el.btnQuitarTodos.addEventListener('click', balancesQuitarTodos);

function balancesRenderizarListaArchivos() {
  const cantidad = balancesEstado.archivos.length;
  const { noPdf, repetidos } = balancesEstado.ignorados;
  const avisos = [];
  if (noPdf) avisos.push(`<span class="balances-num">${noPdf}</span> ${noPdf === 1 ? 'ignorado (no es PDF)' : 'ignorados (no son PDF)'}`);
  if (repetidos) avisos.push(`<span class="balances-num">${repetidos}</span> ${repetidos === 1 ? 'repetido' : 'repetidos'}`);
  el.listaCabecera.hidden = cantidad === 0 && avisos.length === 0;
  el.btnQuitarTodos.hidden = cantidad === 0;
  // Los que quedaron del resultado para volver a procesar (otro cliente o banco no habilitado) se cuentan aparte
  const conservados = balancesEstado.archivos.filter(a => balancesEstado.paraReprocesar.has(a));
  const motivos = new Set(conservados.map(a => balancesEstado.paraReprocesar.get(a)));
  const porQue = [motivos.has('otroCliente') && 'otro cliente', motivos.has('banco') && 'banco no habilitado'].filter(Boolean).join(' o ');
  const n = conservados.length;
  const textoConservados = `${n === 1 ? 'PDF' : 'PDFs'} para volver a procesar (${porQue})`;
  const principal = n === 0
    ? `<span class="balances-num">${cantidad}</span> ${cantidad === 1 ? 'PDF cargado' : 'PDFs cargados'}`
    : n === cantidad
      ? `<span class="balances-num">${n}</span> ${textoConservados}`
      : `<span class="balances-num">${cantidad}</span> PDFs cargados · <span class="balances-num">${n}</span> ${n === 1 ? 'es' : 'son'} para volver a procesar (${porQue})`;
  el.contadorArchivos.innerHTML = [principal, ...avisos].join(' · ');

  el.listaArchivos.innerHTML = balancesEstado.archivos
    .map((archivo, i) => `
      <li>
        <span>${balancesEscapar(archivo.name)}</span>
        <button type="button" class="balances-archivo-quitar" data-indice="${i}" aria-label="Quitar ${balancesEscapar(archivo.name)}">✕</button>
      </li>
    `).join('');

  el.listaArchivos.querySelectorAll('.balances-archivo-quitar').forEach(boton => {
    boton.addEventListener('click', () => balancesQuitarArchivo(Number(boton.dataset.indice)));
  });
  balancesBloquearBotonesLista();

  el.btnProcesar.disabled = !balancesPuedeProcesar();
}

// ------------------------------------------------------------
// Convertir un archivo a base64 (lo que espera n8n)
// ------------------------------------------------------------

function balancesArchivoABase64(archivo) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => {
      // readAsDataURL devuelve algo como "data:application/pdf;base64,JVBERi0..."
      // n8n solo necesita la parte de después de la coma
      const base64 = lector.result.split(',')[1];
      resolve(base64);
    };
    lector.onerror = () => reject(new Error(`No se pudo leer el archivo ${archivo.name}`));
    lector.readAsDataURL(archivo);
  });
}

// ------------------------------------------------------------
// Pedido con límite de tiempo. Si leerJson es true, la lectura del cuerpo
// también cuenta dentro del límite. Devuelve { resp, data }: data es null
// si la respuesta no era JSON válido (o si no se pidió leerlo).
// ------------------------------------------------------------

async function balancesFetchConLimite(url, opciones, limiteMs, leerJson = false) {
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

// ------------------------------------------------------------
// Procesar: reset → upload → procesar (async) → polling de estado
// ------------------------------------------------------------

el.btnProcesar.addEventListener('click', balancesProcesarTodo);

async function balancesProcesarTodo() {
  const cliente = el.selectCliente.value;
  if (!balancesPuedeProcesar()) return; // también frena una segunda corrida mientras hay una en curso

  balancesEstado.archivosCorrida = [...balancesEstado.archivos];
  balancesEstado.paraReprocesar = new Map(); // los conservados de una corrida anterior van en esta: ya no se marcan aparte

  let siguiendoEstado = false; // true cuando ya pasaron reset/upload/procesar y solo queda consultar el estado
  let rehabilitarProcesar = false; // true si al terminar se puede volver a tocar "Procesar" con los mismos archivos

  try {
    // Desde acá, pase lo que pase, el finally vuelve a mostrar los pasos 1 y 2
    balancesBloquearCarga(true);
    balancesMostrarQueSeProcesa(cliente, balancesEstado.archivosCorrida.length);
    balancesMostrarSeccionEstado(true);
    balancesActualizarProgreso(10, 'Preparando…');

    // 1. Reset del proceso de este cliente
    const { resp: respReset } = await balancesFetchConLimite(`${BALANCES_URL_BASE}/balances-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cliente }),
    }, BALANCES_LIMITE_RESET_MS);
    if (!respReset.ok) {
      throw new Error(`No se pudo preparar el proceso: el servidor respondió con un error (código ${respReset.status}).`);
    }

    // 2. Convertir todos los PDFs a base64
    balancesActualizarProgreso(20, 'Leyendo los archivos…');
    const archivosBase64 = [];
    for (const archivo of balancesEstado.archivos) {
      const base64 = await balancesArchivoABase64(archivo);
      archivosBase64.push({ nombre: archivo.name, base64 });
    }

    // 3. Subir los PDFs
    balancesActualizarProgreso(35, 'Subiendo los resúmenes…');
    const { resp: respUpload, data: dataUpload } = await balancesFetchConLimite(`${BALANCES_URL_BASE}/balances-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cliente, archivos: archivosBase64 }),
    }, BALANCES_LIMITE_UPLOAD_MS, true);
    if (!respUpload.ok || !dataUpload || !dataUpload.ok) {
      throw new Error((dataUpload && dataUpload.error) || 'No se pudieron subir los archivos.');
    }

    // 3b. El "ok" de la subida llega antes de que el servidor termine de guardar los PDFs:
    // si se pide "procesar" enseguida puede encontrar 0 archivos. Se espera la confirmación.
    balancesActualizarProgreso(38, 'Confirmando la subida…');
    await balancesEsperarSubidaGuardada(cliente, archivosBase64.length);

    // 4. Disparar el procesamiento — responde al toque, sigue en segundo plano
    const { resp: respProcesar } = await balancesFetchConLimite(`${BALANCES_URL_BASE}/balances-procesar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cliente }),
    }, BALANCES_LIMITE_PROCESAR_MS);
    if (!respProcesar.ok) {
      throw new Error(`No se pudo iniciar el procesamiento: el servidor respondió con un error (código ${respProcesar.status}).`);
    }

    // 5. Polling contra balances-estado hasta que termine
    siguiendoEstado = true;
    balancesEstado.ultimoProceso = { cliente, totalPdfs: archivosBase64.length };
    balancesActualizarProgreso(40, 'Leyendo los resúmenes con IA…');
    rehabilitarProcesar = await balancesSeguirProceso(cliente, archivosBase64.length);

  } catch (err) {
    balancesMostrarError(err);
    // Falló antes de que el proceso arrancara: se puede volver a intentar
    if (!siguiendoEstado) rehabilitarProcesar = true;
  } finally {
    balancesTerminarProceso(rehabilitarProcesar);
  }
}

// Destraba la página al terminar (bien o mal). `rehabilitar`: se puede volver a tocar "Procesar".
function balancesTerminarProceso(rehabilitar) {
  balancesBloquearCarga(false);
  if (rehabilitar) el.btnProcesar.disabled = !balancesPuedeProcesar();
  // Los pasos volvieron a aparecer arriba y empujaron el resultado: se lo vuelve a traer a la vista
  if (!el.seccionResultados.hidden) balancesTraerAVista(el.seccionResultados);
}

// Línea fija arriba del avance: "Cliente · N resúmenes"
function balancesMostrarQueSeProcesa(cliente, cantidad) {
  el.estadoQue.textContent = `${cliente} · ${cantidad} ${cantidad === 1 ? 'resumen' : 'resúmenes'}`;
}

// Espera el resultado y lo muestra. Si falla, el error lo maneja quien llama.
// Devuelve true si el servidor no encontró los PDFs (se puede volver a procesar la misma lista).
async function balancesSeguirProceso(cliente, totalPdfs) {
  const resultadoFinal = await balancesEsperarResultado(cliente, totalPdfs);
  balancesActualizarProgreso(100, 'Listo.');
  if (balancesEsResultadoSinPdfs(resultadoFinal)) {
    // El servidor no encontró los PDFs subidos: no hay nada procesado ni ningún archivo al que pedirle clave
    balancesMostrarSinPdfs(resultadoFinal);
    return true;
  }
  balancesMostrarResultado(resultadoFinal);
  balancesLimpiarListaTrasResultado(resultadoFinal);
  await balancesResolverPdfsConClave(cliente, resultadoFinal);
  return false;
}

// Después del resultado, en la lista del Paso 2 quedan solo los PDFs que conviene volver a procesar
// con otro cliente o después de habilitar el banco (otro cliente / banco no habilitado). Los demás
// ya se guardaron o tienen su propio camino (los protegidos se reenvían desde archivosCorrida).
// Los PDF agregados después de la corrida (por ejemplo, antes de "Volver a consultar") no se tocan.
function balancesLimpiarListaTrasResultado(data) {
  const paraReprocesar = new Map();
  (data.fallos || []).forEach(f => {
    const motivo = f.codigo === 'CUIT_OTRO_CLIENTE' ? 'otroCliente' : f.codigo === 'BANCO_NO_HABILITADO' ? 'banco' : '';
    if (motivo) paraReprocesar.set(balancesNombreComparable(f.archivo), motivo);
  });
  balancesEstado.archivos = balancesEstado.archivos.filter(a =>
    !balancesEstado.archivosCorrida.includes(a) || paraReprocesar.has(balancesNombreComparable(a.name)));
  // Se recuerda por qué quedó cada uno, para el contador del Paso 2
  balancesEstado.paraReprocesar = new Map(balancesEstado.archivos
    .filter(a => balancesEstado.archivosCorrida.includes(a))
    .map(a => [a, paraReprocesar.get(balancesNombreComparable(a.name))]));
  balancesEstado.ignorados = { noPdf: 0, repetidos: 0 };
  balancesRenderizarListaArchivos();
}

// Consulta el estado hasta que el servidor confirme que guardó los PDFs de la última subida
// (pdfs_en_memoria). Un fallo de red no corta la espera: se vuelve a consultar hasta el tope.
async function balancesEsperarSubidaGuardada(cliente, cantidad) {
  const inicio = Date.now();
  while (true) {
    try {
      const { resp, data } = await balancesFetchConLimite(
        `${BALANCES_URL_BASE}/balances-estado?cliente=${encodeURIComponent(cliente)}`,
        {},
        BALANCES_ESTADO_LIMITE_PEDIDO_MS,
        true
      );
      if (resp.ok && data && data.pdfs_en_memoria === cantidad) return;
    } catch (err) {
      console.error('Falló la consulta mientras se confirmaba la subida:', err.message);
    }
    if (Date.now() - inicio > BALANCES_ESPERA_SUBIDA_MS) {
      throw new Error('La subida no terminó de guardarse en el servidor. Esperá unos segundos y volvé a intentar.');
    }
    await new Promise(resolve => setTimeout(resolve, BALANCES_ESPERA_SUBIDA_CONSULTA_MS));
  }
}

// Nombre de archivo para comparar sin que importen espacios de los bordes, mayúsculas ni la forma
// de escribir los acentos (un archivo de Mac puede traer "Nación" con el acento como carácter aparte)
function balancesNombreComparable(nombre) {
  return String(nombre || '').trim().normalize('NFC').toLowerCase();
}

// true si "procesar" corrió sin encontrar ningún PDF subido
function balancesEsResultadoSinPdfs(data) {
  return (data.total_pdfs || 0) === 0 && (data.fallos || []).some(f => f.codigo === BALANCES_CODIGO_SIN_PDFS);
}

// Un solo mensaje de alerta en vez de "0 de 0" y el desplegable de problemas. Los archivos siguen
// en la lista de la página, así que se vuelve a habilitar "Procesar" para reintentar sin elegirlos de nuevo.
function balancesMostrarSinPdfs(data) {
  balancesMostrarSeccionResultados(true);
  const fallo = (data.fallos || []).find(f => f.codigo === BALANCES_CODIGO_SIN_PDFS);
  el.resultadoSubtitulo.textContent = '';
  el.resultadoResumen.innerHTML = `
    <div class="balances-mensaje balances-mensaje-alerta">
      ${balancesEscapar(fallo.motivo || 'No se encontraron los archivos subidos en el servidor. Volvé a subirlos y procesá de nuevo.')}
    </div>
  `;
  el.resultadoFallos.innerHTML = '';
  el.resultadoAvisos.innerHTML = '';
  el.linkTabla.hidden = true;
  // "Procesar" se vuelve a habilitar al terminar (balancesTerminarProceso)
}

// ------------------------------------------------------------
// PDFs protegidos con contraseña: una ventana por archivo, de a una.
// La contraseña nunca se guarda: solo viaja en el cuerpo del pedido y se borra apenas se envía.
// Si tildan "Usar esta contraseña para los demás…", queda solo en una variable de este ciclo
// (se prueba en los siguientes PDF protegidos) y se borra al terminar.
// ------------------------------------------------------------

async function balancesResolverPdfsConClave(cliente, data) {
  let actual = data;
  const yaVistos = new Set();
  const pendientes = [];

  for (const fallo of (data.fallos || [])) {
    if (fallo.codigo !== BALANCES_CODIGO_PDF_CON_CLAVE && fallo.codigo !== BALANCES_CODIGO_CLAVE_INCORRECTA) continue;

    const nombre = String(fallo.archivo || '').trim();
    if (yaVistos.has(nombre)) continue;
    yaVistos.add(nombre);

    const archivo = balancesEstado.archivosCorrida.find(a => a.name === nombre);
    if (!archivo) continue; // no está en memoria (por ejemplo, se recargó la página): queda en "No se guardaron"
    pendientes.push(archivo);
  }

  let claveCompartida = '';
  try {
    for (let i = 0; i < pendientes.length; i++) {
      const { resultado: nuevo, clave } = await balancesPedirClave(cliente, pendientes[i], actual, {
        claveCompartida,
        quedanOtros: pendientes.length - i - 1,
      });
      if (clave) claveCompartida = clave;
      if (nuevo) {
        actual = nuevo;
        balancesMostrarResultado(actual);
      }
    }
  } finally {
    claveCompartida = ''; // se borra al terminar el ciclo, pase lo que pase
  }
}

// Abre la ventana y espera. Devuelve { resultado, clave }: resultado es el combinado si se reenvió el
// archivo (null si lo omitieron); clave, la contraseña que sirvió si tildaron usarla para los demás ('' si no).
// Con `claveCompartida` la ventana se abre probándola sola; si no sirve, queda para escribir la de este archivo.
function balancesPedirClave(cliente, archivo, resultadoActual, opciones = {}) {
  const { claveCompartida = '', quedanOtros = 0 } = opciones;
  return new Promise(resolve => {
    let resultado = null;
    let claveParaLosDemas = '';
    let enviando = false;

    el.dialogoArchivo.textContent = archivo.name;
    el.dialogoInput.value = '';
    el.dialogoInput.type = 'password';
    el.dialogoMostrar.checked = false;
    el.dialogoParaTodos.hidden = quedanOtros === 0;
    el.dialogoParaTodosInput.checked = true;
    el.dialogoMensaje.innerHTML = '';

    const mostrarMensajeDialogo = texto => {
      el.dialogoMensaje.innerHTML = `<div class="balances-mensaje balances-mensaje-error">${balancesEscapar(texto)}</div>`;
    };

    const ponerEnviando = si => {
      enviando = si;
      el.dialogoDesbloquear.disabled = si;
      el.dialogoOmitir.disabled = si;
      el.dialogoDesbloquear.textContent = si ? 'Desbloqueando…' : 'Desbloquear';
    };

    // `esCompartida`: es la clave de un PDF anterior, que se prueba sin que la escriban
    const intentar = async (clave, esCompartida) => {
      el.dialogoMensaje.innerHTML = '';
      ponerEnviando(true);

      try {
        const respuesta = await balancesReenviarConClave(cliente, archivo, clave);
        const claveMala = (respuesta.fallos || []).some(f =>
          String(f.archivo || '').trim() === archivo.name &&
          (f.codigo === BALANCES_CODIGO_CLAVE_INCORRECTA || f.codigo === BALANCES_CODIGO_PDF_CON_CLAVE));

        if (claveMala) {
          mostrarMensajeDialogo(esCompartida
            ? 'La misma contraseña no sirvió para este archivo. Escribí la suya.'
            : 'La contraseña es incorrecta. Probá de nuevo.');
        } else {
          resultado = balancesCombinarResultados(resultadoActual, respuesta, archivo.name);
          if (!esCompartida && quedanOtros > 0 && el.dialogoParaTodosInput.checked) claveParaLosDemas = clave;
          clave = ''; // se borra de la memoria
          el.dialogoClave.close();
          return;
        }
      } catch (err) {
        mostrarMensajeDialogo(`No se pudo desbloquear: ${err.message}`);
        console.error('Error reenviando el PDF protegido:', err.message);
      }
      clave = ''; // se borra de la memoria

      ponerEnviando(false);
      el.dialogoInput.focus();
    };

    const alEnviar = ev => {
      ev.preventDefault();
      if (enviando) return;

      const clave = el.dialogoInput.value;
      el.dialogoInput.value = ''; // se borra del campo apenas se toma
      if (!clave) {
        el.dialogoInput.focus();
        return;
      }
      intentar(clave, false);
    };

    const alMostrar = () => { el.dialogoInput.type = el.dialogoMostrar.checked ? 'text' : 'password'; };
    const alOmitir = () => { if (!enviando) el.dialogoClave.close(); };
    const alCancelar = ev => { if (enviando) ev.preventDefault(); }; // Esc mientras se desbloquea no cierra
    const alCerrar = () => {
      el.dialogoForm.removeEventListener('submit', alEnviar);
      el.dialogoMostrar.removeEventListener('change', alMostrar);
      el.dialogoOmitir.removeEventListener('click', alOmitir);
      el.dialogoClave.removeEventListener('cancel', alCancelar);
      el.dialogoClave.removeEventListener('close', alCerrar);
      el.dialogoInput.value = '';
      el.dialogoInput.type = 'password';
      const clave = claveParaLosDemas;
      claveParaLosDemas = '';
      resolve({ resultado, clave });
    };

    el.dialogoForm.addEventListener('submit', alEnviar);
    el.dialogoMostrar.addEventListener('change', alMostrar);
    el.dialogoOmitir.addEventListener('click', alOmitir);
    el.dialogoClave.addEventListener('cancel', alCancelar);
    el.dialogoClave.addEventListener('close', alCerrar);

    ponerEnviando(false);
    el.dialogoClave.showModal();
    if (claveCompartida) {
      intentar(claveCompartida, true);
    } else {
      el.dialogoInput.focus();
    }
  });
}

// Mismo camino de siempre (reset → subir → procesar → consultar estado), pero con un solo archivo y su clave.
async function balancesReenviarConClave(cliente, archivo, clave) {
  const { resp: respReset } = await balancesFetchConLimite(`${BALANCES_URL_BASE}/balances-reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cliente }),
  }, BALANCES_LIMITE_RESET_MS);
  if (!respReset.ok) {
    throw new Error(`el servidor respondió con un error (código ${respReset.status}).`);
  }

  const base64 = await balancesArchivoABase64(archivo);
  const cuerpoUpload = JSON.stringify({ cliente, archivos: [{ nombre: archivo.name, base64, clave }] });
  const { resp: respUpload, data: dataUpload } = await balancesFetchConLimite(`${BALANCES_URL_BASE}/balances-upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: cuerpoUpload,
  }, BALANCES_LIMITE_UPLOAD_MS, true);
  if (!respUpload.ok || !dataUpload || !dataUpload.ok) {
    throw new Error((dataUpload && dataUpload.error) || 'No se pudo subir el archivo.');
  }

  // Misma espera que en el camino normal: que el servidor confirme que guardó el archivo antes de procesar
  await balancesEsperarSubidaGuardada(cliente, 1);

  const { resp: respProcesar } = await balancesFetchConLimite(`${BALANCES_URL_BASE}/balances-procesar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cliente }),
  }, BALANCES_LIMITE_PROCESAR_MS);
  if (!respProcesar.ok) {
    throw new Error(`el servidor respondió con un error (código ${respProcesar.status}).`);
  }

  const resultado = await balancesEsperarResultado(cliente, 1);
  if (balancesEsResultadoSinPdfs(resultado)) {
    // No se combina: ese fallo ("Todos los archivos") no corresponde a ningún PDF. La ventana queda abierta para reintentar.
    throw new Error('el servidor no recibió el archivo. Probá de nuevo.');
  }
  return resultado;
}

// Cada corrida reemplaza el estado del servidor, así que lo que ya se mostró se conserva acá:
// se saca lo viejo de ese archivo y se suma lo que devolvió el reintento.
function balancesCombinarResultados(anterior, reintento, nombre) {
  const esOtroArchivo = item => String(item.archivo || '').trim() !== nombre;
  const fallos = [...(anterior.fallos || []).filter(esOtroArchivo)];
  (reintento.fallos || []).forEach(nuevo => {
    const repetido = fallos.some(f => f.archivo === nuevo.archivo && f.motivo === nuevo.motivo);
    if (!repetido) fallos.push(nuevo);
  });
  const avisos = [...(anterior.avisos || []).filter(esOtroArchivo), ...(reintento.avisos || [])];
  const total = anterior.total_pdfs || 0;

  return {
    ...anterior,
    fallos,
    avisos,
    pdfs_procesados: fallos.length === 0 ? total : (anterior.pdfs_procesados || 0),
  };
}

function balancesMostrarError(err) {
  balancesActualizarProgreso(100, '');
  balancesMostrarSeccionEstado(false);
  balancesMostrarSeccionResultados(true);
  el.resultadoSubtitulo.textContent = '';
  // Tiempo agotado o conexión perdida durante el seguimiento: el servidor puede seguir procesando.
  // No es un fallo: va en tono alerta y la acción principal pasa a ser "Volver a consultar el estado".
  const sigue = !!err.puedeReconsultar;
  el.resultadoResumen.innerHTML = sigue
    ? `<div class="balances-mensaje balances-mensaje-alerta">${balancesEscapar(err.message)}</div>`
    : `<div class="balances-mensaje balances-mensaje-error">No se pudo completar el proceso: ${balancesEscapar(err.message)}</div>`;
  el.resultadoAvisos.innerHTML = '';
  el.resultadoFallos.innerHTML = '';
  el.linkTabla.hidden = true;
  el.btnReconsultar.hidden = !sigue; // se ofrece volver a consultar si falló el seguimiento (tiempo agotado o conexión perdida)
  el.btnReconsultar.classList.toggle('balances-boton-primario', sigue);
  el.btnNuevaCarga.classList.toggle('balances-boton-primario', !sigue);
  console.error('Error procesando:', err);
}

// Segundos pedidos por el servidor en el encabezado Retry-After, en milisegundos (con tope).
// Solo vale para 429 y 503. Devuelve null si no hay encabezado o no se entiende.
// (Desde otro dominio el navegador solo deja leer este encabezado si el servidor lo expone con Access-Control-Expose-Headers.)
function balancesEsperaRetryAfter(resp) {
  if (resp.status !== 429 && resp.status !== 503) return null;
  const valor = resp.headers.get('Retry-After');
  if (!valor) return null;
  const segundos = Number(valor);
  const ms = Number.isFinite(segundos) ? segundos * 1000 : Date.parse(valor) - Date.now();
  if (!Number.isFinite(ms)) return null;
  return Math.min(Math.max(ms, 0), BALANCES_RETRY_AFTER_MAXIMO_MS);
}

// Consulta balances-estado hasta que el proceso termine. La siguiente consulta
// se programa recién cuando termina la anterior (así nunca se superponen).
// Ritmo normal: cada BALANCES_POLLING_RAPIDO_MS durante BALANCES_POLLING_RAPIDO_DURANTE_MS desde que
// arranca el seguimiento y después cada BALANCES_POLLING_LENTO_MS. Tras un fallo (red, límite de
// tiempo, error HTTP o respuesta que no es JSON) reintenta esperando lo que dice
// BALANCES_REINTENTOS_ESPERA_MS (o el Retry-After del servidor) y se rinde al fallo seguido
// número (largo de esa lista + 1). Una consulta buena vuelve al ritmo normal. Corta si pasa el
// tiempo máximo (esperas incluidas), que es el mayor entre el mínimo y un tiempo por cada PDF subido.
function balancesEsperarResultado(cliente, totalPdfsSubidos) {
  const timeoutMs = Math.max(BALANCES_TIMEOUT_MINIMO_MS, totalPdfsSubidos * BALANCES_TIMEOUT_POR_PDF_MS);
  const inicio = Date.now();
  let fallosSeguidos = 0;

  return new Promise((resolve, reject) => {
    const consultar = async () => {
      let esperaPedidaMs = null; // espera pedida por el servidor (Retry-After) tras un fallo
      try {
        const { resp, data } = await balancesFetchConLimite(
          `${BALANCES_URL_BASE}/balances-estado?cliente=${encodeURIComponent(cliente)}`,
          {},
          BALANCES_ESTADO_LIMITE_PEDIDO_MS,
          true
        );
        if (!resp.ok) {
          const errHttp = new Error(`El servidor respondió con un error (código ${resp.status}).`);
          errHttp.esperaMs = balancesEsperaRetryAfter(resp);
          throw errHttp;
        }
        if (data === null) throw new Error('La respuesta del servidor no es válida.');

        fallosSeguidos = 0;

        if (data.total_pdfs > 0) {
          const porcentaje = 40 + Math.round((data.pdfs_procesados / data.total_pdfs) * 55);
          balancesActualizarProgreso(porcentaje, 'Leyendo los resúmenes…', { hecho: data.pdfs_procesados, total: data.total_pdfs });
        }

        if (data.listo) {
          resolve(data);
          return;
        }
      } catch (err) {
        fallosSeguidos++;
        esperaPedidaMs = (err.esperaMs ?? null);
        console.error(`Falló la consulta de estado (${fallosSeguidos} seguidas):`, err);
        if (fallosSeguidos > BALANCES_REINTENTOS_ESPERA_MS.length) {
          const errConexion = new Error('Se perdió la conexión mientras se consultaba el estado. El servidor puede seguir procesando: consultá el estado en unos minutos.');
          errConexion.puedeReconsultar = true;
          reject(errConexion);
          return;
        }
      }

      if (Date.now() - inicio > timeoutMs) {
        const errTimeout = new Error('El servidor sigue procesando. Consultá el estado en unos minutos.');
        errTimeout.puedeReconsultar = true;
        reject(errTimeout);
        return;
      }

      let esperaMs;
      if (fallosSeguidos > 0) {
        esperaMs = esperaPedidaMs ?? BALANCES_REINTENTOS_ESPERA_MS[fallosSeguidos - 1];
      } else {
        esperaMs = (Date.now() - inicio < BALANCES_POLLING_RAPIDO_DURANTE_MS) ? BALANCES_POLLING_RAPIDO_MS : BALANCES_POLLING_LENTO_MS;
      }
      setTimeout(consultar, esperaMs);
    };

    setTimeout(consultar, BALANCES_POLLING_RAPIDO_MS);
  });
}

function balancesMostrarSeccionEstado(mostrar) {
  el.btnReconsultar.hidden = true;
  el.btnReconsultar.classList.remove('balances-boton-primario');
  el.btnNuevaCarga.classList.add('balances-boton-primario');
  el.seccionEstado.hidden = !mostrar;
  el.seccionResultados.hidden = true;
  el.btnProcesar.disabled = true;
  if (mostrar) balancesTraerAVista(el.seccionEstado);
}

// Desplaza la pantalla lo justo para que se vea la tarjeta (sin animación si piden menos movimiento)
function balancesTraerAVista(elemento) {
  const suave = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  elemento.scrollIntoView({ block: 'nearest', behavior: suave ? 'smooth' : 'auto' });
}

// `avance` (opcional): { hecho, total } para "N de M leídos", al lado del texto de estado; sin eso queda vacío
function balancesActualizarProgreso(porcentaje, texto, avance) {
  el.barraProgreso.style.width = `${porcentaje}%`;
  el.estadoTexto.textContent = texto;
  el.estadoSubtitulo.innerHTML = avance
    ? `<span class="balances-num">${Number(avance.hecho) || 0}</span> de <span class="balances-num">${Number(avance.total) || 0}</span> leídos`
    : '';
}

function balancesMostrarSeccionResultados(mostrar) {
  el.seccionResultados.hidden = !mostrar;
  el.seccionEstado.hidden = true;
  if (mostrar) balancesTraerAVista(el.seccionResultados);
}

function balancesMostrarResultado(data) {
  balancesMostrarSeccionResultados(true);

  const fallos = data.fallos || [];
  // El fallo de la hoja RESULTADOS no es de un PDF: va en su propia tarjeta, arriba, aunque haya otros problemas
  const esDeHoja = fallo => String(fallo.archivo || '').trim() === BALANCES_ARCHIVO_HOJA;
  const fallosHoja = fallos.filter(esDeHoja);
  const fallosPdf = fallos.filter(fallo => !esDeHoja(fallo));

  // "Con problemas" = archivos distintos en la lista de fallos (no la cantidad de renglones)
  const totalPdfs = data.total_pdfs || 0;
  const conProblemas = balancesContarArchivos(fallos);
  const guardados = Math.max(totalPdfs - conProblemas, 0);
  const gruposFallos = balancesAgruparFallos(fallosPdf);

  // Tipos de aviso según el comienzo del mensaje; los no reconocidos van a "otros" (nunca se descartan)
  const gruposAvisos = {
    totales: [],
    sinMovimientos: [],
    otros: [],
    reemplazados: []
  };
  (data.avisos || []).forEach(aviso => {
    const mensaje = String(aviso.mensaje || '').trim();
    let tipo = 'otros';
    if (mensaje.startsWith('Ya había un resumen cargado')) tipo = 'reemplazados';
    else if (mensaje.startsWith('Sin movimientos')) tipo = 'sinMovimientos';
    else if (mensaje.startsWith(BALANCES_PREFIJO_TOTALES)) tipo = 'totales';
    gruposAvisos[tipo].push(aviso);
  });

  // "Sin movimientos": un renglón por cuenta (banco + cuenta + moneda) con la cantidad de resúmenes
  // y la lista de archivos; se agrupa acá, al pintar, sin guardar nada nuevo
  const renglonesSinMovimientos = balancesCompactarSinMovimientos(gruposAvisos.sinMovimientos);

  // Arriba: las tres cifras, el fallo de la hoja y los totales que no coinciden (siempre a la vista)
  el.resultadoSubtitulo.textContent = '';
  el.resultadoResumen.innerHTML = `
    <div class="balances-cifras">
      <div class="balances-cifra balances-cifra-exito"><div class="balances-cifra-etiqueta">Guardados</div><div class="balances-cifra-valor">${guardados}</div></div>
      <div class="balances-cifra balances-cifra-alerta"><div class="balances-cifra-etiqueta">Con problemas</div><div class="balances-cifra-valor">${conProblemas}</div></div>
      <div class="balances-cifra"><div class="balances-cifra-etiqueta">Reemplazados</div><div class="balances-cifra-valor">${gruposAvisos.reemplazados.length}</div></div>
    </div>
  ` + balancesArmarTarjetaHoja(fallosHoja, guardados) + balancesArmarTarjetaTotales(gruposAvisos.totales);

  // Enlace a Saldos por cuenta del mismo cliente, si se guardó algo
  const cliente = (balancesEstado.ultimoProceso && balancesEstado.ultimoProceso.cliente) || el.selectCliente.value;
  el.linkTabla.href = `tabla-datos.html?cliente=${encodeURIComponent(cliente)}`;
  el.linkTabla.hidden = guardados === 0 || !cliente;

  // "No se guardaron": una sola tarjeta con cada causa, qué hacer y sus archivos
  el.resultadoFallos.innerHTML = balancesArmarNoSeGuardaron(gruposFallos, guardados, conProblemas || fallosPdf.length);
  // Abajo, cerrados: "Sin movimientos" y "Otros avisos". Los reemplazados quedan solo como cifra.
  el.resultadoAvisos.innerHTML =
    balancesArmarDesplegable('Sin movimientos', renglonesSinMovimientos, 'info') +
    balancesArmarDesplegable('Otros avisos', gruposAvisos.otros, 'info', false,
      `<div class="balances-desplegable-filas">${gruposAvisos.otros.map(aviso => balancesFila({
        banco: aviso.banco, cuenta: aviso.cuenta, moneda: aviso.moneda, archivo: aviso.archivo, texto: aviso.mensaje,
      })).join('')}</div>`);
}

// Comienzo del mensaje de los avisos de totales que no coinciden (lo arma el servidor)
const BALANCES_PREFIJO_TOTALES = 'Los totales impresos por el banco no coinciden';

// Cantidad de archivos distintos en una lista de fallos. "Hoja RESULTADOS" no es un PDF: no cuenta,
// pero su fallo se muestra en su propia tarjeta.
function balancesContarArchivos(fallos) {
  return new Set(
    fallos.map(fallo => String(fallo.archivo || '').trim()).filter(archivo => archivo !== BALANCES_ARCHIVO_HOJA)
  ).size;
}

// Reparte los fallos en los grupos de BALANCES_GRUPOS_FALLOS (cada grupo con sus fallos y su cantidad de archivos)
function balancesAgruparFallos(fallos) {
  const grupos = BALANCES_GRUPOS_FALLOS.map(grupo => ({ ...grupo, fallos: [] }));
  const otros = grupos[grupos.length - 1];
  fallos.forEach(fallo => {
    (grupos.find(grupo => grupo.codigos.includes(fallo.codigo))
      || grupos.find(grupo => grupo.texto && grupo.texto.test(String(fallo.motivo || '')))
      || otros).fallos.push(fallo);
  });
  grupos.forEach(grupo => { grupo.archivos = balancesContarArchivos(grupo.fallos); });
  return grupos;
}

// "Macro", "Galicia y Macro", "Galicia, Macro y Credicoop"
function balancesListaConY(items) {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}` : items.join('');
}

// 1523400.5 → "1.523.400,50"
function balancesImporte(numero) {
  return Number(numero).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Fila de las tarjetas de aviso (patrón de Facturas): en negrita el chip del banco y la cuenta (o el
// archivo, si no se conoce la cuenta); debajo una etiqueta corta opcional y el archivo en gris; abajo el texto.
// Recibe { banco, cuenta, moneda, archivo, etiqueta, texto (o textoHtml ya escapado), oculta }.
function balancesFila(f) {
  const archivo = String(f.archivo || '').trim();
  const cuenta = String(f.cuenta || '').trim();
  const moneda = String(f.moneda || '').trim();
  const chip = String(f.banco || '').trim() ? balancesChipBanco(f.banco) : '';
  const principal = cuenta ? `cuenta ${cuenta}${moneda ? ` (${moneda})` : ''}` : (archivo || 'Archivo sin nombre');
  const conArchivo = cuenta && archivo;
  const det = (f.etiqueta || conArchivo)
    ? `<div class="mn-det">${f.etiqueta ? `<span class="mn-motivo">${balancesEscapar(f.etiqueta)}</span>` : ''}${conArchivo ? `<span class="mn-archivo" title="${balancesEscapar(archivo)}">${balancesEscapar(archivo)}</span>` : ''}</div>`
    : '';
  const texto = f.textoHtml || balancesEscapar(String(f.texto || '').trim()); // textoHtml: ya escapado
  return `
    <div class="mn-fila"${f.oculta ? ' hidden' : ''}><i aria-hidden="true">▤</i>
      <div class="mn-cuerpo">
        <div class="mn-emisor" title="${balancesEscapar(principal)}">${chip}${balancesEscapar(principal)}</div>
        ${det}${texto ? `<div class="mn-texto">${texto}</div>` : ''}
      </div>
    </div>`;
}

// Encabezado de tarjeta de aviso: marca, título y contador (sin contador si `cantidad` es null)
function balancesCabeceraTarjeta(marca, titulo, cantidad) {
  return `<h3 class="mn-head"><i aria-hidden="true">${marca}</i> ${balancesEscapar(titulo)}${cantidad === null ? '' : `<span class="badge balances-num">${cantidad}</span>`}</h3>`;
}

// Tarjeta "No se pudo actualizar la hoja RESULTADOS" (tono error). Sin ese fallo no se muestra.
function balancesArmarTarjetaHoja(fallosHoja, guardados) {
  if (fallosHoja.length === 0) return '';
  const queSePaso = guardados === 0
    ? 'La hoja RESULTADOS no se actualizó.'
    : `${guardados === 1 ? 'Se guardó 1 resumen' : `Se guardaron ${guardados} resúmenes`}, pero la hoja RESULTADOS no se actualizó.`;
  const detalle = [...new Set(fallosHoja.map(f => String(f.motivo || '').trim()).filter(Boolean))].join(' · ');
  return `
    <section class="balances-tarjeta-aviso card-aviso tono-error" role="alert">
      ${balancesCabeceraTarjeta('!', 'No se pudo actualizar la hoja RESULTADOS', null)}
      <p class="mn-sub">${queSePaso} Volvé a procesar más tarde.</p>
      ${detalle ? `<p class="mn-texto">${/quota/i.test(detalle) ? 'Google limitó las escrituras por un rato. ' : ''}Detalle: ${balancesEscapar(detalle)}</p>` : ''}
    </section>`;
}

// Tarjeta "Totales que no coinciden" (tono alerta, siempre abierta): el resumen se guardó, pero lo leído
// no cuadra con lo que imprimió el banco. El servidor manda, después del comienzo fijo y ": ", una lista
// separada por "; " de "<DESCRIPCIÓN>: leído <n> vs total impreso <m>" (números con punto decimal).
// Cada ítem va en una línea con los importes en pesos y la diferencia (n − m) calculada acá.
// Un ítem que no tiene ese formato se muestra tal cual.
function balancesArmarTarjetaTotales(avisos) {
  if (avisos.length === 0) return '';
  const filas = avisos.map(aviso => {
    const mensaje = String(aviso.mensaje || '').trim();
    let resto = mensaje;
    if (mensaje.startsWith(BALANCES_PREFIJO_TOTALES)) {
      const dosPuntos = mensaje.indexOf(':', BALANCES_PREFIJO_TOTALES.length);
      resto = dosPuntos === -1 ? '' : mensaje.slice(dosPuntos + 1);
    }
    const items = resto.split(';').map(t => t.trim().replace(/\.$/, '')).filter(Boolean);
    const diferencias = [];
    const lineas = items.map(item => {
      const m = item.match(/^(.*):\s*leído\s+(-?\d+(?:\.\d+)?)\s+vs\s+total impreso\s+(-?\d+(?:\.\d+)?)$/i);
      if (!m) return balancesEscapar(item);
      const leido = Number(m[2]);
      const impreso = Number(m[3]);
      const diferencia = Math.round((leido - impreso) * 100) / 100;
      diferencias.push(diferencia);
      return `${balancesEscapar(m[1].trim())}: leído $\u00a0${balancesImporte(leido)} · impreso $\u00a0${balancesImporte(impreso)} · diferencia $\u00a0${balancesImporte(diferencia)}`;
    });
    let etiqueta = '';
    if (diferencias.length === 1 && items.length === 1) etiqueta = `Diferencia $\u00a0${balancesImporte(diferencias[0])}`;
    else if (items.length > 1) etiqueta = `${items.length} conceptos`;
    return balancesFila({
      banco: aviso.banco, cuenta: aviso.cuenta, moneda: aviso.moneda, archivo: aviso.archivo,
      etiqueta, textoHtml: lineas.join('<br>'),
    });
  }).join('');
  return `
    <section class="balances-tarjeta-aviso card-aviso">
      ${balancesCabeceraTarjeta('≠', 'Totales que no coinciden', avisos.length)}
      <p class="mn-sub">Se ${avisos.length === 1 ? 'guardó' : 'guardaron'}, pero lo leído no cuadra con lo que imprimió el banco. ${avisos.length === 1 ? 'Revisalo' : 'Revisalos'} contra el PDF.</p>
      ${filas}
    </section>`;
}

// Motivo de un fallo con la diferencia en pesos: "(diferencia +400.5)" → "(diferencia $ +400,50)"
function balancesMotivoLegible(motivo) {
  return String(motivo || '').trim().replace(/(diferencia\s+)([+-]?)(\d+(?:\.\d+)?)(?![\d.,])/gi,
    (todo, palabra, signo, numero) => `${palabra}$\u00a0${signo}${balancesImporte(Number(numero))}`);
}

// Qué hacer con cada grupo, en una línea (singular o plural según `n` archivos)
function balancesQueHacer(grupo, n, cliente) {
  if (grupo.id === 'banco') {
    const habilitados = balancesBancosDe(cliente);
    const hoy = habilitados.length ? `hoy tiene ${balancesListaConY(habilitados)}` : 'hoy no tiene ningún banco';
    return `si ${n === 1 ? 'es' : 'son'} de ${cliente}, habilitá el banco con «+\u00a0Agregar banco a un cliente» (${hoy})`;
  }
  if (grupo.id === 'otroCliente') {
    return `el CUIT del PDF no es el de ${cliente}: ${n === 1 ? 'subilo' : 'subilos'} en el cliente correcto`;
  }
  return grupo.queHacer(n);
}

// Tarjeta "No se guardaron" (tono error, con contador de archivos). Cada causa: subtítulo con la cantidad y
// qué hacer; debajo sus archivos (los primeros BALANCES_RENGLONES_VISIBLES y el botón "y N más").
// Si todos los archivos de una causa traen el mismo motivo, se muestra una sola vez debajo del subtítulo.
function balancesArmarNoSeGuardaron(grupos, guardados, cantidad) {
  const conFallos = grupos.filter(grupo => grupo.fallos.length > 0);
  if (conFallos.length === 0) return '';

  const cliente = (balancesEstado.ultimoProceso && balancesEstado.ultimoProceso.cliente) || el.selectCliente.value;
  const causas = conFallos.map(grupo => {
    const n = grupo.archivos || grupo.fallos.length;
    const motivos = [...new Set(grupo.fallos.map(f => balancesMotivoLegible(f.motivo)))];
    const motivoComun = motivos.length === 1 ? motivos[0] : '';
    const filas = grupo.fallos.map((fallo, i) => balancesFila({
      banco: fallo.banco, cuenta: fallo.cuenta, moneda: fallo.moneda, archivo: fallo.archivo,
      texto: motivoComun ? '' : balancesMotivoLegible(fallo.motivo), oculta: i >= BALANCES_RENGLONES_VISIBLES,
    })).join('');
    const resto = grupo.fallos.length - BALANCES_RENGLONES_VISIBLES;
    const boton = resto > 0
      ? `<button type="button" class="balances-link-boton balances-ver-mas" aria-expanded="false" data-resto="${resto}">y ${resto} más ▾</button>`
      : '';
    return `
      <div class="balances-causa-grupo">
        <p class="balances-causa"><b>${balancesEscapar(grupo.titulo)} (${n})</b> · ${balancesEscapar(balancesQueHacer(grupo, n, cliente))}</p>
        ${motivoComun ? `<p class="mn-texto balances-causa-motivo">${balancesEscapar(motivoComun)}</p>` : ''}
        ${filas}
        ${boton}
      </div>`;
  }).join('');

  // Pregunta destacada: nada guardado, algún fallo de banco no habilitado o de otro cliente, y solo fallos
  // de banco no habilitado, sin texto u otro cliente. El texto dice qué hacer con cada tipo que haya.
  const hay = id => grupos.find(grupo => grupo.id === id).fallos.length > 0;
  const soloEsosGrupos = grupos.every(grupo => grupo.fallos.length === 0 || ['banco', 'sinTexto', 'otroCliente'].includes(grupo.id));
  let pregunta = '';
  if (guardados === 0 && (hay('banco') || hay('otroCliente')) && soloEsosGrupos) {
    const agregarBanco = 'agregá el banco con «+\u00a0Agregar banco a un cliente» y tocá Procesar de nuevo';
    let accion;
    if (hay('otroCliente') && hay('banco')) {
      // Lo del banco ya está en su causa: acá solo lo de otro cliente
      accion = 'Los de otro cliente: cambiá el cliente arriba y procesalos de nuevo.';
    } else if (hay('otroCliente')) {
      accion = 'Cambiá el cliente arriba y tocá Procesar de nuevo.';
    } else {
      accion = `Si los bancos son de este cliente, ${agregarBanco}.`;
    }
    pregunta = `<p class="balances-porque-pregunta"><b>¿Elegiste el cliente correcto?</b> ${accion}</p>`;
  }

  return `
    <section class="balances-tarjeta-aviso card-aviso tono-error">
      ${balancesCabeceraTarjeta('✕', 'No se guardaron', cantidad)}
      ${causas}
      ${pregunta}
    </section>`;
}

// "y N más" / "Ver menos" de cada causa de "No se guardaron"
el.resultadoFallos.addEventListener('click', evento => {
  const boton = evento.target.closest('.balances-ver-mas');
  if (!boton) return;
  const abrir = boton.getAttribute('aria-expanded') !== 'true';
  [...boton.closest('.balances-causa-grupo').querySelectorAll('.mn-fila')]
    .slice(BALANCES_RENGLONES_VISIBLES)
    .forEach(fila => { fila.hidden = !abrir; });
  boton.setAttribute('aria-expanded', String(abrir));
  boton.textContent = abrir ? 'Ver menos ▴' : `y ${boton.dataset.resto} más ▾`;
});

// Agrupa los avisos "Sin movimientos" por cuenta (clave banco|cuenta|moneda) y arma un renglón por cuenta.
// Orden: por banco y después por cuenta, según el orden en que vinieron los avisos.
// Debajo, los archivos de esa cuenta (los 3 primeros y "y N más"; completos en el `title` del renglón).
function balancesCompactarSinMovimientos(avisos) {
  const porBanco = new Map();
  avisos.forEach(aviso => {
    const banco = String(aviso.banco || '');
    const cuenta = String(aviso.cuenta || '');
    const moneda = String(aviso.moneda || '');
    if (!porBanco.has(banco)) porBanco.set(banco, new Map());
    const cuentas = porBanco.get(banco);
    const clave = `${banco}|${cuenta}|${moneda}`;
    if (!cuentas.has(clave)) cuentas.set(clave, { banco, cuenta, moneda, archivos: [] });
    cuentas.get(clave).archivos.push(String(aviso.archivo || ''));
  });

  const renglones = [];
  porBanco.forEach(cuentas => {
    cuentas.forEach(grupo => {
      const n = grupo.archivos.length;
      const cantidad = n === 1 ? 'en 1 resumen' : `en ${n} resúmenes`;
      const visibles = grupo.archivos.slice(0, 3).join(', ') + (n > 3 ? ` y ${n - 3} más` : '');
      const completos = grupo.archivos.join(', ');
      renglones.push(`
    <li class="balances-cuenta-compacta" title="${balancesEscapar(completos)}">
      <span>${balancesChipBanco(grupo.banco)} cuenta ${balancesEscapar(grupo.cuenta)} (${balancesEscapar(grupo.moneda)}) · sin movimientos ${cantidad}</span>
      <span class="balances-archivos-lista">${balancesEscapar(visibles)}</span>
    </li>
  `);
    });
  });
  return renglones;
}

// Desplegable con una etiqueta de color en el título y la cantidad. Cerrado por defecto salvo `abierto`.
// Sin renglones no se muestra nada. `contenido` (opcional) reemplaza a la lista armada con los renglones.
// `cantidad` (opcional) reemplaza al número de renglones en el título.
function balancesArmarDesplegable(titulo, renglones, tono, abierto, contenido, cantidad) {
  if (renglones.length === 0) return '';
  return `
    <details class="balances-desplegable"${abierto ? ' open' : ''}>
      <summary>
        <span class="balances-etiqueta balances-etiqueta-${tono}">${titulo}</span>
        <span class="balances-num">${cantidad === undefined ? renglones.length : cantidad}</span>
      </summary>
      ${contenido === undefined ? `<ul>${renglones.join('')}</ul>` : contenido}
    </details>
  `;
}

// ------------------------------------------------------------
// Volver a consultar el estado después de que se agotó el tiempo o se perdió la conexión
// (no sube ni procesa nada: solo retoma balances-estado)
// ------------------------------------------------------------

el.btnReconsultar.addEventListener('click', async () => {
  const proceso = balancesEstado.ultimoProceso;
  if (!proceso || balancesEstado.procesando) return;

  let rehabilitarProcesar = false;
  try {
    balancesBloquearCarga(true);
    balancesMostrarQueSeProcesa(proceso.cliente, proceso.totalPdfs);
    balancesMostrarSeccionEstado(true);
    balancesActualizarProgreso(40, 'Consultando el estado…');
    rehabilitarProcesar = await balancesSeguirProceso(proceso.cliente, proceso.totalPdfs);
  } catch (err) {
    balancesMostrarError(err);
  } finally {
    balancesTerminarProceso(rehabilitarProcesar);
  }
});

// ------------------------------------------------------------
// Volver a cargar más resúmenes sin recargar la página
// ------------------------------------------------------------

// Los PDF conservados a propósito para volver a procesar (otro cliente o banco no habilitado) y los
// agregados después de la corrida quedan en la lista. Para vaciarla está "Quitar todos".
el.btnNuevaCarga.addEventListener('click', () => {
  // Se sacan los PDF de la última corrida, salvo los conservados para volver a procesar
  // (así, tras un tiempo agotado, no se vuelven a mandar los que el servidor quizá sigue procesando)
  balancesEstado.archivos = balancesEstado.archivos.filter(a =>
    !balancesEstado.archivosCorrida.includes(a) || balancesEstado.paraReprocesar.has(a));
  balancesEstado.ignorados = { noPdf: 0, repetidos: 0 };
  balancesRenderizarListaArchivos();
  el.seccionResultados.hidden = true;
  el.seccionEstado.hidden = true;
  balancesTraerAVista(el.seccionUpload);
});

// ------------------------------------------------------------
// Arranque de la página
// ------------------------------------------------------------

balancesCargarClientes();
