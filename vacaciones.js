// Calculadora de vacaciones. Todo se calcula en el navegador: no se guarda ni se envía nada.
// Régimen general de la Ley 20.744 (t.o. 1976), arts. 150 a 155. Decisiones de Federico (29/12/2026):
// la fracción de "1 día cada 20" se redondea para arriba y el sábado cuenta como día entero.

// ---------- Cálculo ----------

// Cálculo de días de vacaciones (Ley 20.744, arts. 150 a 153). Fechas como {a, m, d}; sin horas ni husos.
const VACACIONES_ESCALA = [[20, 35], [10, 28], [5, 21]]; // "exceda de" 20, 10 y 5 años

function vacacionesLeerFecha(texto) { // día/mes/año: 5/3/2020, 05-03-2020 o 05032020
  const t = (texto || '').trim();
  const p = /^(\d{1,2})[\/.\- ](\d{1,2})[\/.\- ](\d{4})$/.exec(t) || /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  if (!p) return null;
  const f = { a: +p[3], m: +p[2], d: +p[1] };
  const u = new Date(Date.UTC(f.a, f.m - 1, f.d));
  return u.getUTCMonth() === f.m - 1 && u.getUTCDate() === f.d ? f : null;
}

// Días de trabajo entre dos fechas, ambas incluidas. Los feriados cuentan como hábiles (art. 151).
function vacacionesDiasHabiles(desde, hasta, conSabado) {
  let n = 0;
  const fin = Date.UTC(hasta.a, hasta.m - 1, hasta.d);
  for (let t = Date.UTC(desde.a, desde.m - 1, desde.d); t <= fin; t += 86400000) {
    const s = new Date(t).getUTCDay();
    if (s >= 1 && s <= (conSabado ? 6 : 5)) n++;
  }
  return n;
}

function vacacionesCalcular({ ingreso, anio, conSabado, noComputables }) {
  const f = vacacionesLeerFecha(ingreso);
  if (!f || f.a < 1940) return { error: 'ingreso', texto: 'Revisá la fecha de ingreso: día/mes/año, como 05/03/2020.' };
  if (f.a > anio) return { error: 'ingreso', texto: `Ingresó después de ${anio}: no le corresponden vacaciones de ese año.` };
  if (!/^\d{1,3}$/.test(noComputables)) return { error: 'faltas', texto: 'Los días van en números enteros, sin coma ni punto.' };

  const inicio = { a: anio, m: 1, d: 1 }, cierre = { a: anio, m: 12, d: 31 };
  const habiles = vacacionesDiasHabiles(inicio, cierre, conSabado);
  const posibles = vacacionesDiasHabiles(f.a === anio ? f : inicio, cierre, conSabado);
  const trabajados = posibles - Number(noComputables);
  if (trabajados < 0) return { error: 'faltas', texto: `Son más días de los que pudo trabajar en ${anio} (${posibles}). Revisá el número.` };

  // Al 31/12 ya pasó cualquier aniversario del año: los años cumplidos son la resta. Queda "justo" solo si ingresó un 31/12.
  const anios = anio - f.a, justo = f.m === 12 && f.d === 31;
  const tramo = VACACIONES_ESCALA.find(([tope]) => anios > tope || (anios === tope && !justo));
  const minimo = Math.ceil(habiles / 2);
  const completo = trabajados >= minimo;
  const exacto = completo ? (tramo ? tramo[1] : 14) : trabajados / 20;
  return {
    dias: Math.ceil(exacto), exacto, completo, anios, meses: 12 - f.m, habiles, trabajados, minimo,
    limite: justo && [5, 10, 20].includes(anios) ? anios : 0,
  };
}

// "1.500.000,50", "1500000,5", "1500000.50" o "$ 1.500.000". El punto seguido de 3 cifras es de miles.
function vacacionesLeerImporte(texto) {
  const t = (texto || '').replace(/[$\s]/g, '');
  let n = null;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t) || /^\d+(,\d{1,2})?$/.test(t)) n = Number(t.replace(/\./g, '').replace(',', '.'));
  else if (/^\d+\.\d{1,2}$/.test(t)) n = Number(t);
  return n > 0 ? n : null;
}

// Mensualizados (art. 155 a): sueldo ÷ 25 por día. El plus es la diferencia con el día común (÷ 30).
function vacacionesImporte(sueldo, dias) {
  const centavos = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const total = centavos(sueldo / 25 * dias);
  return { dia: centavos(sueldo / 25), total, plus: centavos(total - centavos(sueldo / 30 * dias)) };
}

// Último día y vuelta al trabajo. No conoce los feriados.
function vacacionesFechas(inicio, dias, anio, conSabado) {
  const t0 = Date.UTC(inicio.a, inicio.m - 1, inicio.d), dia = 86400000;
  const fin = t0 + (dias - 1) * dia;
  let vuelta = fin + dia;
  for (let s = new Date(vuelta).getUTCDay(); s === 0 || (s === 6 && !conSabado); s = new Date(vuelta).getUTCDay()) vuelta += dia;
  return { fin, vuelta, esLunes: new Date(t0).getUTCDay() === 1, enPeriodo: t0 >= Date.UTC(anio, 9, 1) && fin <= Date.UTC(anio + 1, 3, 30) };
}

// ---------- Pantalla ----------

const vacacionesEl = id => document.getElementById('vacaciones-' + id);
const vacacionesPlural = (n, uno, varios) => n + ' ' + (n === 1 ? uno : varios);
const vacacionesHoy = new Date();
const vacacionesAnioDefecto = vacacionesHoy.getMonth() < 4 ? vacacionesHoy.getFullYear() - 1 : vacacionesHoy.getFullYear(); // hasta abril se dan las del año anterior
for (let a = vacacionesHoy.getFullYear() + 1; a >= vacacionesHoy.getFullYear() - 3; a--) vacacionesEl('anio').add(new Option(a, a, a === vacacionesAnioDefecto, a === vacacionesAnioDefecto));
const vacacionesPesos = n => '$\u00a0' + n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const vacacionesFechaLarga = t => new Date(t).toLocaleDateString('es-AR', { timeZone: 'UTC', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });

// Error de un campo opcional: solo al salir del campo, y sin ocultar los días.
function vacacionesOpcional(id, leer, texto) {
  const c = vacacionesEl(id), lleno = !!c.value.trim(), valor = lleno ? leer(c.value) : null;
  const mal = lleno && valor === null && document.activeElement !== c;
  c.setAttribute('aria-invalid', mal);
  if (mal && vacacionesEl('mensaje').hidden) { vacacionesEl('mensaje').hidden = false; vacacionesEl('mensaje').textContent = texto; }
  return valor;
}

function vacacionesMostrar() {
  const ingreso = vacacionesEl('ingreso'), faltas = vacacionesEl('faltas');
  const vacia = !ingreso.value.trim();
  const anio = Number(vacacionesEl('anio').value);
  const r = vacia ? null : vacacionesCalcular({ ingreso: ingreso.value, anio, conSabado: vacacionesEl('semana').value === '6', noComputables: faltas.value.trim() || '0' });
  // Mientras escribe no se marca error; al salir del campo, sí.
  if (r && r.error === 'ingreso' && !vacacionesLeerFecha(ingreso.value) && document.activeElement === ingreso) {
    ingreso.setAttribute('aria-invalid', 'false'); vacacionesEl('mensaje').hidden = true; vacacionesEl('resultado').hidden = true;
    vacacionesEl('vacio').hidden = false; vacacionesEl('resultado').closest('section').hidden = false; return;
  }
  const mal = r && r.error;
  ingreso.setAttribute('aria-invalid', mal === 'ingreso'); faltas.setAttribute('aria-invalid', mal === 'faltas');
  vacacionesEl('mensaje').hidden = !mal; vacacionesEl('mensaje').textContent = mal ? r.texto : '';
  vacacionesEl('resultado').hidden = !r || !!mal; vacacionesEl('vacio').hidden = !!r;
  vacacionesEl('resultado').closest('section').hidden = !!mal;
  if (!r || mal) return;
  vacacionesEl('dias').textContent = r.dias; vacacionesEl('unidad').textContent = r.dias === 1 ? 'día corrido' : 'días corridos';
  vacacionesEl('ant-et').textContent = 'Antigüedad al 31/12/' + anio;
  vacacionesEl('ant').textContent = r.anios === 0 && r.meses === 0 ? 'Menos de 1 mes' : [r.anios && vacacionesPlural(r.anios, 'año', 'años'), r.meses && vacacionesPlural(r.meses, 'mes', 'meses')].filter(Boolean).join(' y ');
  vacacionesEl('trab-et').textContent = 'Días que cuentan en ' + anio;
  vacacionesEl('trab').textContent = r.trabajados + ' de ' + r.habiles + ' (mínimo ' + r.minimo + ')';
  vacacionesEl('regla').textContent = r.completo ? 'Llega a la mitad del año: días completos según antigüedad.'
    : 'No llega a la mitad del año: 1 día cada 20. ' + r.trabajados + ' ÷ 20 = ' + r.exacto.toLocaleString('es-AR') + (Number.isInteger(r.exacto) ? '.' : ', se redondea para arriba.');
  const avisos = r.limite ? ['Cumple ' + r.limite + ' años justo el 31/12. La ley pide más de ' + r.limite + ' para pasar al tramo siguiente. Revisalo.'] : [];
  const inicio = vacacionesOpcional('inicio', vacacionesLeerFecha, 'Revisá el primer día de vacaciones: día/mes/año, como 04/01/2027.');
  const sueldo = vacacionesOpcional('sueldo', vacacionesLeerImporte, 'Revisá el sueldo: solo el importe, como 1.500.000,50.');
  vacacionesEl('bloque-fechas').hidden = !inicio || !r.dias; vacacionesEl('bloque-importe').hidden = !sueldo || !r.dias;
  if (inicio && r.dias) {
    const f = vacacionesFechas(inicio, r.dias, anio, vacacionesEl('semana').value === '6');
    vacacionesEl('fin').textContent = vacacionesFechaLarga(f.fin); vacacionesEl('vuelta').textContent = vacacionesFechaLarga(f.vuelta) + ' (si es feriado, el día hábil siguiente)';
    if (!f.esLunes) avisos.push('El primer día no es lunes. Tiene que serlo, salvo que ese lunes sea feriado.');
    if (!f.enPeriodo) avisos.push('Queda fuera del período del 01/10/' + anio + ' al 30/04/' + (anio + 1) + '. Revisá el año o la fecha.');
  }
  if (sueldo && r.dias) {
    const p = vacacionesImporte(sueldo, r.dias);
    vacacionesEl('total').textContent = vacacionesPesos(p.total); vacacionesEl('valor').textContent = vacacionesPesos(p.dia); vacacionesEl('plus').textContent = vacacionesPesos(p.plus) + ' (ya incluido en el pago)';
  }
  vacacionesEl('aviso').hidden = !avisos.length; vacacionesEl('aviso').textContent = avisos.join('\n');
}

// Pone las barras de la fecha mientras se escribe. Al borrar o corregir en el medio no toca nada.
function vacacionesBarras(e) {
  const campo = e.target, texto = campo.value;
  if ((e.inputType || '').startsWith('delete') || campo.selectionStart !== texto.length || /^\d{4}\D/.test(texto)) return;
  let fecha = '', parte = 0, largo = 0;
  for (const c of texto) {
    const digito = c >= '0' && c <= '9';
    if (parte < 2 && largo > 0 && (!digito || largo === 2)) { fecha += '/'; parte++; largo = 0; }
    if (digito && largo < 4) { fecha += c; largo++; }
  }
  if (parte < 2 && largo === 2) fecha += '/';
  if (fecha !== texto) campo.value = fecha;
}

for (const id of ['ingreso', 'inicio']) vacacionesEl(id).addEventListener('input', vacacionesBarras);
for (const id of ['ingreso', 'anio', 'semana', 'faltas', 'inicio', 'sueldo']) vacacionesEl(id).addEventListener('input', vacacionesMostrar);
for (const id of ['ingreso', 'inicio', 'sueldo']) vacacionesEl(id).addEventListener('blur', () => setTimeout(vacacionesMostrar));
