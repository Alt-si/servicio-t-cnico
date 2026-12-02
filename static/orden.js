const val = id => $('#' + id).value;
const chk = id => $('#' + id).checked;
const fmt = n => { n = Math.round(Number(n) * 100) / 100; const d = Number.isInteger(n) ? 0 : 2; return '$ ' + n.toLocaleString('es-AR', {minimumFractionDigits: d, maximumFractionDigits: d}); };
function num(t) {
  t = String(t || '').replace(/[$\s]/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else t = t.replace(/\./g, '');      // sin coma, los puntos son separadores de miles
  const n = Number(t); return isNaN(n) ? null : n;
}
function mostrarError(t) { const e = $('#err'); e.textContent = t; e.style.display = t ? 'block' : 'none'; if (t) scrollTo(0, 0); }

function saldo() {
  const m = num(val('monto')), s = num(val('sena')) || 0;
  let t = '—';
  if (ORDEN.resp === 'rechazado' || ORDEN.dev) t = fmt(0);
  else if (!ORDEN.resp && document.querySelector('.opcion-extra')) {
    const ok = tildadas();
    if (ok.length) {
      const montos = [num(val('monto'))].concat([...document.querySelectorAll('.ex-monto')].map(x => num(x.value)));
      t = fmt(Math.max(ok.reduce((acc, n) => acc + (montos[n - 1] || 0), 0) - s, 0));
    } else t = 'Según la opción elegida';
  }
  else if (m !== null) t = fmt(Math.max(m - s, 0));
  $('#saldo').textContent = t;
}
['monto', 'sena'].forEach(i => $('#' + i).addEventListener('input', e => { aplicarMoneda(e.target); saldo(); }));
saldo();

function datos() {
  const d = {};
  ['tipo', 'marca', 'modelo', 'serie', 'clave_acceso', 'descripcion', 'falla', 'accesorios', 'monto', 'sena', 'detalle'].forEach(k => d[k] = val(k));
  d.opciones = [...document.querySelectorAll('.opcion-extra')].map(b => ({monto: $('.ex-monto', b).value, detalle: $('.ex-detalle', b).value}));
  d.en_garantia = chk('en_garantia'); d.espera_repuesto = chk('espera_repuesto');
  if ($('#estado')) {
    d.estado = val('estado');
    const imp = d.estado === 'Imposible reparar' || (ORDEN.imposible && !['Nuevo', 'Pendiente'].includes(d.estado));
    d.imposible = imp; d.imposible_motivo = val('imposible_motivo');
    if (d.estado === 'Imposible reparar') d.estado = ['Nuevo', 'Pendiente'].includes(ORDEN.estado) ? 'Pendiente' : ORDEN.estado;
  }
  if ($('#tecnico_presupuesto')) {
    d.tecnico_presupuesto = val('tecnico_presupuesto');
    if ($('#wrap-trep').style.display !== 'none') d.tecnico_reparacion = val('tecnico_reparacion');
  }
  return d;
}

// ----- técnicos (dato interno, no se le envía al cliente)
function opcionTecnico(nombre) {
  document.querySelectorAll('.sel-tecnico').forEach(s => {
    if (![...s.options].some(o => o.value === nombre)) s.insertBefore(new Option(nombre, nombre), s.querySelector('[value="__nuevo__"]'));
  });
}
// Ventana para agregar un técnico nuevo; devuelve el nombre o null si se cancela
function pedirTecnico() {
  return new Promise(res => {
    const c = modal(`<h2>Agregar técnico</h2><div id="t-err" class="msg error" style="display:none"></div><input id="t-nombre" class="mayus" autocomplete="off" placeholder="Nombre del técnico">
      <div class="row" style="margin-top:12px"><button class="btn pri" id="t-ok">Agregar</button><button class="btn" id="t-no">Cancelar</button></div>`);
    setTimeout(() => $('#t-nombre', c).focus(), 50);
    const ok = async () => {
      const j = await api('/api/tecnicos', {nombre: $('#t-nombre', c).value});
      if (!j.ok) { const e = $('#t-err', c); e.textContent = j.error; e.style.display = 'block'; return; }
      cerrar(); opcionTecnico(j.nombre); res(j.nombre);
    };
    $('#t-ok', c).onclick = ok; $('#t-no', c).onclick = () => { cerrar(); res(null); };
    $('#t-nombre', c).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
  });
}
document.querySelectorAll('.sel-tecnico').forEach(s => {
  s.dataset.prev = s.value;
  s.addEventListener('change', async () => {
    if (s.value === '__nuevo__') { const n = await pedirTecnico(); s.value = n || s.dataset.prev; }
    s.dataset.prev = s.value;
  });
});
if ($('#estado')) $('#estado').addEventListener('change', () => {
  const imp = $('#estado').value === 'Imposible reparar' || (ORDEN.imposible && !['Nuevo', 'Pendiente'].includes($('#estado').value));
  $('#wrap-imposible').style.display = imp ? '' : 'none';
  if (imp) $('#imposible_motivo').focus();
});
// Al pasar a «Listo para retirar» desde el selector de estado, se pide también el técnico que reparó
if ($('#estado') && $('#tecnico_presupuesto')) $('#estado').addEventListener('change', () => {
  const listo = ['Listo para retirar', 'Equipo retirado'].includes($('#estado').value);
  $('#wrap-trep').style.display = listo ? '' : 'none';
  if (listo && !$('#tecnico_reparacion').value && $('#tecnico_presupuesto').value) $('#tecnico_reparacion').value = $('#tecnico_presupuesto').value;
});
// Pregunta quién reparó (para el botón «Marcar listo para retirar»); devuelve nombre, '' si ninguno, null si cancela
function elegirTecnico(actual) {
  return new Promise(res => {
    const opts = [...$('#tecnico_reparacion').options].filter(o => o.value && o.value !== '__nuevo__').map(o => o.value);
    const c = modal(`<h2>¿Qué técnico la reparó?</h2><p class="mut">Dato interno: no se le informa al cliente. Es obligatorio.</p><div id="e-err" class="msg error" style="display:none">Elegí el técnico.</div>
      <select id="e-tec"><option value="">— Elegir técnico —</option>${opts.map(o => `<option ${o === actual ? 'selected' : ''}>${esc(o)}</option>`).join('')}<option value="__nuevo__">＋ Agregar técnico…</option></select>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="e-ok">Continuar</button><button class="btn" id="e-no">Cancelar</button></div>`);
    const sel = $('#e-tec', c); let prev = sel.value;
    sel.addEventListener('change', async () => {
      if (sel.value === '__nuevo__') {
        const n = await pedirTecnico();
        elegirTecnico(n || prev).then(res); return;
      }
      prev = sel.value;
    });
    $('#e-ok', c).onclick = () => { const v = sel.value; if (!v || v === '__nuevo__') { $('#e-err', c).style.display = 'block'; return; } cerrar(); res(v); };
    $('#e-no', c).onclick = () => { cerrar(); res(null); };
  });
}

// Ventana para elegir una o varias opciones aceptadas por el cliente; muestra el total que se va sumando
function elegirOpciones(previas) {
  return new Promise(res => {
    const ops = [{monto: ORDEN.monto, detalle: ORDEN.detalle}].concat((ORDEN.extra || []).map(o => ({monto: o.monto, detalle: o.detalle})));
    const c = modal(`<h2>¿Qué presupuestos aceptó el cliente?</h2><p class="mut">Podés tildar más de uno: se suman.</p>
      ${ops.map((o, i) => `<label class="modulo"><input type="checkbox" class="o-ac" value="${i + 1}" ${previas.includes(i + 1) ? 'checked' : ''}><span><b>Opción ${i + 1}: ${fmt(o.monto)}</b><br><span class="mut">${esc((o.detalle || '').trim() || 'Sin detalle')}</span></span></label>`).join('')}
      <div style="font-size:20px;margin:10px 0">Total aceptado: <b id="o-total">$ 0</b></div><div id="o-err" class="msg error" style="display:none">Tildá al menos una opción. Si no acepta ninguna, usá «El cliente rechazó el presupuesto».</div>
      <div class="row"><button class="btn pri" id="o-ok">Confirmar</button><button class="btn" id="o-no">Cancelar</button></div>`);
    const marcadas = () => [...c.querySelectorAll('.o-ac:checked')].map(x => +x.value);
    const total = () => { $('#o-total', c).textContent = fmt(marcadas().reduce((s, n) => s + (ops[n - 1].monto || 0), 0)); };
    c.querySelectorAll('.o-ac').forEach(x => x.addEventListener('change', total)); total();
    $('#o-no', c).onclick = () => { cerrar(); res(null); };
    $('#o-ok', c).onclick = () => { const m = marcadas(); if (!m.length) { $('#o-err', c).style.display = 'block'; return; } cerrar(); res(m); };
  });
}

// ----- bloqueos según respuesta del presupuesto
if (ORDEN.id) {
  if (ORDEN.resp) { $('#monto').disabled = true; $('#detalle').disabled = true; }
  if (ORDEN.resp === 'rechazado') $('#sena').disabled = true;
  if (['Equipo retirado', 'Scrap', 'Equipo comprado'].includes(ORDEN.estado)) $('#espera_repuesto').disabled = true;
}

// opciones = [{monto: número|null, detalle}]; con una sola opción el texto es el de siempre
function textoPresupuestoOpciones(id, equipo, opciones) {
  const valor = o => (o.monto === null || o.monto === undefined) ? '' : o.monto === 0 ? 'VALOR DEL PRESUPUESTO: SIN COSTO' : `VALOR DEL PRESUPUESTO ${fmt(o.monto)}`;
  const bloque = (o, i) => {
    const det = (o.detalle || '').replace(/\s+/g, ' ').trim();
    const lineas = opciones.length === 1 ? [det ? `Presupuesto: ${det}` : '', valor(o)] : [`Opción ${i + 1}: ${det}`.trim(), valor(o)];
    return lineas.filter(Boolean).join('\n');
  };
  return [`Hola, ${ORDEN.nombre}, en ${ORDEN.empresa} hemos actualizado la orden #${String(id).padStart(4, '0')}`, equipo,
          opciones.map(bloque).join('\n\n'), 'Esperamos su respuesta.'].join('\n');
}
function textoImposible(id, equipo, motivo) {
  return [`Hola, ${ORDEN.nombre}, en ${ORDEN.empresa} hemos actualizado la orden #${String(id).padStart(4, '0')}`, equipo,
          `IMPOSIBLE REPARAR: ${(motivo || '').replace(/\s+/g, ' ').trim()}`, 'En breve le avisamos para que pueda retirar el equipo.'].join('\n');
}
function textoPresupuesto(id, d) {
  const equipo = [d.tipo, d.marca, d.modelo].filter(x => x && x.trim()).join(' ');
  const ops = [{monto: num(d.monto), detalle: d.detalle}].concat((d.opciones || []).map(o => ({monto: num(o.monto), detalle: o.detalle})));
  return textoPresupuestoOpciones(id, equipo, ops);
}

// ----- varias opciones de presupuesto
const bloqueado = !!ORDEN.resp;
function nuevaOpcion(monto, detalle) {
  const n = document.querySelectorAll('.opcion-extra').length + 2;
  const b = document.createElement('div'); b.className = 'opcion-extra';
  b.innerHTML = `<div class="row"><b class="ex-tit">Opción ${n}</b><label class="acepta" style="display:none;margin:0"><input type="checkbox" class="ex-acepta"> ✔ Acepta</label>${bloqueado ? '' : '<button type="button" class="btn ex-quitar der" title="Quitar esta opción">✕</button>'}</div>
    <div class="grid"><div><label>Presupuesto ($)</label><input class="ex-monto moneda" inputmode="decimal"></div></div>
    <label>Detalle</label><textarea class="ex-detalle mayus"></textarea>`;
  $('.ex-monto', b).value = monto || ''; $('.ex-detalle', b).value = detalle || '';
  if (bloqueado) { $('.ex-monto', b).disabled = true; $('.ex-detalle', b).disabled = true; }
  else $('.ex-quitar', b).onclick = () => { b.remove(); renumerar(); };
  $('#opciones-extra').appendChild(b); renumerar();
  return b;
}
function tildadas() {      // números de opción tildados: 1 = presupuesto de arriba, 2.. = opciones agregadas
  const r = $('#acepta-1').checked ? [1] : [];
  document.querySelectorAll('.ex-acepta').forEach((c, i) => { if (c.checked) r.push(i + 2); });
  return r;
}
document.addEventListener('change', e => { if (e.target.id === 'acepta-1' || e.target.classList?.contains('ex-acepta')) saldo(); });
function renumerar() {
  const bs = [...document.querySelectorAll('.opcion-extra')];
  bs.forEach((b, i) => $('.ex-tit', b).textContent = `Opción ${i + 2}`);
  $('#lbl-detalle').textContent = bs.length ? 'Detalle de la opción 1' : 'Detalle del presupuesto';
  $('#mas-opcion').style.display = (bloqueado || bs.length >= 4) ? 'none' : '';
  document.querySelectorAll('.acepta').forEach(l => l.style.display = (!bloqueado && bs.length) ? '' : 'none');
  if (!bs.length) $('#acepta-1').checked = false;
  saldo();
}
// Tilde «Sin costo»: el presupuesto vale $ 0 (queda cargado, no vacío)
(() => {
  const t = $('#sin-costo'), m = $('#monto'); if (!t) return;
  const aplicar = () => { m.readOnly = t.checked; if (t.checked) m.value = '0'; saldo(); };
  t.onchange = () => { if (!t.checked) m.value = ''; aplicar(); };
  if (ORDEN.monto === 0) t.checked = true;
  if (t.checked) aplicar();
  m.addEventListener('input', () => { t.checked = num(m.value) === 0; });
  if (ORDEN.resp) t.disabled = true;
})();
$('#mas-opcion').onclick = () => nuevaOpcion('', '').querySelector('.ex-detalle').focus();
(ORDEN.extra || []).forEach(o => nuevaOpcion(num_ar(o.monto), o.detalle));
function num_ar(v) { v = Math.round(Number(v) * 100) / 100; return v.toLocaleString('es-AR', {minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2}); }

function textoListo(equipo) {
  return `Hola, ${ORDEN.nombre}. ${ORDEN.empresa} le informa que su equipo (${equipo}) está listo para ser retirado. Gracias.`;
}

// Si hay seña (nueva o cambiada), pregunta cómo se pagó: forma de pago, con la opción de unir dos, y cheque si corresponde
async function preguntarSena(d) {
  const s = num(d.sena);
  if (!ORDEN.ventas || !s || !(ORDEN.formas || []).length) return true;
  if (ORDEN.id && num(String(ORDEN.sena ?? '').replace('.', ',')) === s) return true;       // la seña no cambió
  return new Promise(res => {
    const formas = ORDEN.formas;
    const c = modal(`<h2>Seña de ${esc(fmt(s))} · ¿cómo se pagó?</h2><div id="sn-err" class="msg error" style="display:none"></div>
      <label style="margin-top:0">Forma de pago</label><select id="sn-forma">${formas.map(f => `<option value="${f.id}">${esc(f.nombre)}</option>`).join('')}</select>
      ${f2Html(formas)}
      <div class="row" style="margin-top:12px"><button class="btn pri" id="sn-ok">Aceptar</button><button class="btn" id="sn-no">Cancelar</button></div>`);
    f2Bind(c, () => s);
    $('#sn-no', c).onclick = () => { cerrar(); res(false); };
    $('#sn-ok', c).onclick = async () => {
      const fid = $('#sn-forma', c).value, f = formas.find(x => x.id == fid), pago = {forma_id: fid}, tmp = {};
      const e2 = f2Aplicar(c, tmp, s, fid);
      if (e2) { const e = $('#sn-err', c); e.textContent = e2; e.style.display = 'block'; return; }
      if (tmp.extra) pago.extra = tmp.extra;
      cerrar();
      if (f && f.cheque) { pago.cheque = await pedirCheque(tmp.monto || String(s), ORDEN.cliente_nombre); if (!pago.cheque) return res(false); }
      if (pago.extra && !(await f2Cheque(pago, formas, ORDEN.cliente_nombre))) return res(false);
      d.sena_pago = pago; res(true);
    };
  });
}
let guardando = false;      // evita que un doble toque cree la misma orden dos o tres veces
$('#guardar').onclick = async () => {
  if (guardando) return;
  mostrarError('');
  const d = datos();
  let j;
  const hayPres = num(d.monto) !== null || (d.detalle || '').trim() || d.opciones.some(o => (o.detalle || '').trim() || num(o.monto) !== null);
  if ($('#tecnico_presupuesto') && hayPres && !d.tecnico_presupuesto) return mostrarError('Elegí el técnico que presupuesta.');
  if ($('#tecnico_presupuesto') && ORDEN.id && ['Listo para retirar'].includes(d.estado) && ORDEN.estado !== 'Listo para retirar' && !d.tecnico_reparacion) return mostrarError('Elegí el técnico que reparó el equipo.');
  if (!(await preguntarSena(d))) return;
  if (!ORDEN.id) {
    if (!ORDEN.cliente_id) return mostrarError('Elegí el cliente.');
    d.cliente_id = ORDEN.cliente_id; d.equipo_id = $('#prev-equipo')?.value || null;
    guardando = true; $('#guardar').disabled = true; $('#guardar').textContent = 'Guardando…';
    j = await api('/api/orden', d);
    if (!j.ok) { guardando = false; $('#guardar').disabled = false; $('#guardar').textContent = 'Crear orden'; return mostrarError(j.error); }
    const tk = await api(`/api/orden/${j.id}/ticket`);
    if (tk.ok) {
      ORDEN.nombre = tk.nombre;
      await ofrecerWhatsApp('¿Enviar el comprobante de ingreso por WhatsApp?', tk.wa, tk.texto);
    }
    if (j.ofrecer_presupuesto && tk.ok) await ofrecerWhatsApp('¿Enviar el presupuesto por WhatsApp?', tk.wa, textoPresupuesto(j.id, d));
    location = '/ordenes'; return;
  }
  j = await apiCodigo('/api/orden/' + ORDEN.id, d);
  if (j.cancelado) return;
  if (!j.ok) return mostrarError(j.error);
  if (j.ofrecer_imposible) await ofrecerWhatsApp('El equipo no se puede reparar: ¿avisar al cliente por WhatsApp?', ORDEN.wa,
    textoImposible(ORDEN.id, [d.tipo, d.marca, d.modelo].filter(x => x && x.trim()).join(' '), j.imposible_motivo));
  if (j.ofrecer_presupuesto) await ofrecerWhatsApp('La orden pasó a Pendiente: ¿enviar el presupuesto por WhatsApp?', ORDEN.wa, textoPresupuesto(ORDEN.id, d));
  if (j.estado === 'Listo para retirar' && ORDEN.estado !== 'Listo para retirar')
    await ofrecerWhatsApp('La orden está lista: ¿avisar al cliente por WhatsApp?', ORDEN.wa, textoListo([d.tipo, d.marca, d.modelo].filter(x => x && x.trim()).join(' ')));
  location = '/ordenes';
};

async function buscarCliente(id) {
  // nombre de pila y número de WhatsApp para una orden recién creada
  const r = await api('/api/cliente/' + id + '/contacto');
  return r.ok ? r : null;
}

// ----- sugeridos de cliente (orden nueva sin cliente)
const bc = $('#busca-cliente');
if (bc) bc.addEventListener('input', async () => {
  const j = await api('/api/clientes/buscar?q=' + encodeURIComponent(bc.value));
  $('#sugeridos').innerHTML = (j.clientes || []).map(c => `<div><a href="/orden/nueva?cliente=${c.id}">${esc(c.mostrar)}</a> <span class="mut">${esc(c.telefono || '')} · ${esc(c.condicion_iva || '')}</span></div>`).join('');
});
// ----- equipos anteriores
const pe = $('#prev-equipo');
if (pe) api('/api/cliente/' + ORDEN.cliente_id + '/equipos').then(j => {
  const eqs = j.equipos || [];
  eqs.forEach(e => pe.insertAdjacentHTML('beforeend', `<option value="${e.id}">${esc([e.tipo, e.marca, e.modelo].filter(Boolean).join(' '))}</option>`));
  pe.onchange = () => {
    const e = eqs.find(x => String(x.id) === pe.value) || {tipo: 'Notebook', marca: '', modelo: '', serie: '', clave_acceso: '', descripcion: '', en_garantia: 0};
    ['tipo', 'marca', 'modelo', 'serie', 'clave_acceso', 'descripcion'].forEach(k => $('#' + k).value = e[k] || '');
    $('#en_garantia').checked = !!e.en_garantia;
  };
});

// ----- acciones de la orden
async function accion(a, extra) {
  const j = await apiCodigo(`/api/orden/${ORDEN.id}/accion`, {accion: a, ...extra});
  if (j.cancelado) return null;
  if (!j.ok) { mostrarError(j.error); return null; }
  return j;
}
function formulario(titulo, campos, boton) {
  return new Promise(res => {
    const c = modal(`<h2>${esc(titulo)}</h2>${campos.map(f => `<label>${esc(f.t)}</label>${f.area ? `<textarea id="m-${f.k}" class="mayus"></textarea>` : `<input id="m-${f.k}" class="${f.num ? 'moneda' : ''}" inputmode="${f.num ? 'decimal' : 'text'}">`}`).join('')}
      <div class="row" style="margin-top:12px"><button class="btn pri" id="m-ok">${esc(boton)}</button><button class="btn" id="m-no">Cancelar</button></div>`);
    $('#m-no', c).onclick = () => { cerrar(); res(null); };
    $('#m-ok', c).onclick = () => { const o = {}; campos.forEach(f => o[f.k] = $('#m-' + f.k, c).value); cerrar(); res(o); };
  });
}
// ¿Quién retira el equipo? Por defecto el cliente; null si cancela
function preguntarQuienRetira() {
  return new Promise(res => {
    const c = modal(`<h2>Retira equipo</h2><div id="q-err" class="msg error" style="display:none"></div>
      <label class="modulo"><input type="radio" name="quien" value="cliente" checked><span><b>${esc(ORDEN.cliente_nombre || 'El cliente')}</b> <span class="mut">(el cliente de la orden)</span></span></label>
      <label class="modulo"><input type="radio" name="quien" value="otra"><span><b>Otra persona</b></span></label>
      <div id="q-otra" style="display:none"><label>Nombre de quien retira *</label><input id="q-nombre" class="mayus" autocomplete="off"></div>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="q-ok">Continuar</button><button class="btn" id="q-no">Cancelar</button></div>`);
    c.querySelectorAll('input[name=quien]').forEach(r => r.onchange = () => {
      const otra = c.querySelector('input[name=quien]:checked').value === 'otra';
      $('#q-otra', c).style.display = otra ? '' : 'none'; if (otra) setTimeout(() => $('#q-nombre', c).focus(), 30);
    });
    $('#q-no', c).onclick = () => { cerrar(); res(null); };
    $('#q-ok', c).onclick = () => {
      const otra = c.querySelector('input[name=quien]:checked').value === 'otra', n = $('#q-nombre', c).value.trim();
      if (otra && !n) { const e = $('#q-err', c); e.textContent = 'Escribí el nombre de quien retira el equipo.'; e.style.display = 'block'; return; }
      cerrar(); res({otra, nombre: otra ? n : ORDEN.cliente_nombre});
    };
  });
}
// Cobro al retirar (solo con la sección Ventas activa): importe y forma de pago; {} si no abona nada, null si cancela
function preguntarCobro() {
  return new Promise(res => {
    const formas = ORDEN.formas || [], saldo = ORDEN.saldo > 0 ? ORDEN.saldo : 0;
    const c = modal(`<h2>Cobro al retirar</h2><div id="c-err" class="msg error" style="display:none"></div>
      <label>¿Cuánto abona el cliente? ($)</label><input id="c-monto" class="moneda" inputmode="decimal" value="${saldo ? num_ar(saldo) : ''}">
      ${(ORDEN.monto || ORDEN.rep_total) ? `<div class="mut" style="margin:4px 0 8px;line-height:1.6">${ORDEN.monto ? `Total del trabajo: <b>${esc(fmt(ORDEN.monto))}</b>` : ''}${ORDEN.rep_total ? `<br>Repuestos y accesorios: <b>+ ${esc(fmt(ORDEN.rep_total))}</b>` : ''}${ORDEN.sena ? `<br>Seña entregada: <b>− ${esc(fmt(ORDEN.sena))}</b>` : ''}<br>Saldo a cobrar: <b>${esc(fmt(saldo))}</b></div>` : ''}
      <label>Forma de pago</label>
      <select id="c-forma">${formas.map(f => `<option value="${f.id}">${esc(f.nombre)}</option>`).join('')}</select>
      ${f2Html(formas)}
      <p class="mut" style="font-size:13px;margin:4px 0">Las formas de pago y cuentas se editan en <a href="/configuracion#formas-pago" target="_blank">Configuración → Formas de pago</a>.</p>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="c-ok">Registrar cobro</button><button class="btn" id="c-sin">No abona nada</button>${ORDEN.cc ? '<button class="btn" id="c-cc" title="Queda como deuda en Cuenta corriente, sin factura, a 5 días">Cuenta corriente</button>' : ''}<button class="btn" id="c-no">Cancelar</button></div>`);
    if ($('#c-monto', c).value) aplicarMoneda($('#c-monto', c));
    f2Bind(c, () => num($('#c-monto', c).value), $('#c-monto', c));
    $('#c-no', c).onclick = () => { cerrar(); res(null); };
    $('#c-sin', c).onclick = () => { cerrar(); res({}); };
    if ($('#c-cc', c)) $('#c-cc', c).onclick = () => {
      const m = $('#c-monto', c).value.trim();
      if (!m || !num(m)) { const e = $('#c-err', c); e.textContent = 'Escribí el importe que queda en cuenta corriente.'; e.style.display = 'block'; return; }
      cerrar(); res({cc: true, cc_monto: m});      // se carga en Cuenta corriente (sin factura, vence en 5 días) y no se registra cobro
    };
    $('#c-ok', c).onclick = () => {
      const m = $('#c-monto', c).value.trim();
      if (!m || !num(m)) { const e = $('#c-err', c); e.textContent = 'Escribí el importe, o tocá «No abona nada».'; e.style.display = 'block'; return; }
      if (!formas.length) { const e = $('#c-err', c); e.textContent = 'Primero cargá una forma de pago en Configuración → Formas de pago.'; e.style.display = 'block'; return; }
      const fid = parseInt($('#c-forma', c).value), f = formas.find(x => x.id === fid) || {};
      const datos = {monto: m, forma_id: fid};
      const e2 = f2Aplicar(c, datos, num(m), fid);
      if (e2) { const e = $('#c-err', c); e.textContent = e2; e.style.display = 'block'; return; }
      cerrar();
      (async () => {
        if (f.cheque) { datos.cheque = await pedirCheque(fmt(num(datos.monto)), ORDEN.cliente_nombre); if (!datos.cheque) return res(null); }
        if (!await f2Cheque(datos, formas, ORDEN.cliente_nombre)) return res(null);
        res(datos);
      })();
    };
  });
}
function botones() {
  const cont = $('#acciones'); if (!cont) return;
  const est = ORDEN.estado, final = ['Scrap', 'Equipo comprado'].includes(est), ret = est === 'Equipo retirado';
  const b = [];
  const add = (t, cls, fn) => b.push([t, cls, fn]);
  add('Enviar comprobante de ingreso', 'wa', async () => {
    const tk = await api(`/api/orden/${ORDEN.id}/ticket`);
    if (tk.ok) await ofrecerWhatsApp('Comprobante de ingreso por WhatsApp', tk.wa, tk.texto);
  });
  if (!final && !ret) add(ORDEN.imposible ? 'Modificar imposible reparar' : 'Imposible reparar', 'bad', async () => {
    const c = modal(`<h2>Imposible reparar</h2><p class="mut">La descripción queda en la ficha de la orden y se puede enviar al cliente por WhatsApp.</p>
      <div id="ir-err" class="msg error" style="display:none"></div><label>Descripción *</label><textarea id="ir-motivo" class="mayus" rows="4"></textarea>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="ir-ok">Guardar</button><button class="btn" id="ir-no">Cancelar</button></div>`);
    $('#ir-motivo', c).value = ORDEN.imposible_motivo || ''; setTimeout(() => $('#ir-motivo', c).focus(), 50);
    $('#ir-no', c).onclick = cerrar;
    $('#ir-ok', c).onclick = async () => {
      const j = await api(`/api/orden/${ORDEN.id}/accion`, {accion: 'imposible', motivo: $('#ir-motivo', c).value});
      if (!j.ok) { const e = $('#ir-err', c); e.textContent = j.error; e.style.display = 'block'; return; }
      cerrar();
      await ofrecerWhatsApp('El equipo no se puede reparar: ¿avisar al cliente por WhatsApp?', ORDEN.wa, textoImposible(ORDEN.id, ORDEN.equipo_txt, j.motivo));
      location = '/ordenes';
    };
  });
  if (ORDEN.imposible && !final && !ret) add('Quitar imposible reparar', '', async () => { if (await accion('quitar_imposible')) location.reload(); });
  if (ORDEN.imposible && ORDEN.imposible_motivo) add('Enviar aviso: imposible reparar', 'wa', async () => {
    await ofrecerWhatsApp('Avisar por WhatsApp que no se puede reparar', ORDEN.wa, textoImposible(ORDEN.id, ORDEN.equipo_txt, ORDEN.imposible_motivo));
  });
  const hayMonto = ORDEN.monto !== null || (ORDEN.extra || []).some(o => o.monto !== null);
  if (est === 'Pendiente' || hayMonto) add('Enviar presupuesto', 'wa', async () => {
    if (!hayMonto) return aviso('Esta orden todavía no tiene un monto de presupuesto guardado. Cargalo en la ficha, guardá la orden y volvé a intentar.');
    const texto = textoPresupuestoOpciones(ORDEN.id, ORDEN.equipo_txt,
      [{monto: ORDEN.monto, detalle: ORDEN.detalle}].concat((ORDEN.extra || []).map(o => ({monto: o.monto, detalle: o.detalle}))).filter(o => o.monto !== null));
    await ofrecerWhatsApp('Enviar presupuesto por WhatsApp', ORDEN.wa, texto);
  });
  if (!ORDEN.resp && !final && !ret) {
    add('El cliente aceptó el presupuesto', 'ok', async () => {
      mostrarError('');
      let aceptadas;
      if ((ORDEN.extra || []).length) {
        if (document.querySelectorAll('.opcion-extra').length !== ORDEN.extra.length) return mostrarError('Guardá la orden antes de marcar la opción que acepta el cliente.');
        aceptadas = await elegirOpciones(tildadas());
        if (aceptadas === null) return;
      }
      if (await accion('aceptar', {aceptadas})) location.reload();
    });
    add('El cliente rechazó el presupuesto', 'bad', async () => { if (await accion('rechazar')) location.reload(); });
  }
  if (ORDEN.resp) add('Deshacer respuesta del cliente', '', async () => { if (await accion('deshacer')) location.reload(); });
  if (!final && !ret && est !== 'Listo para retirar') add('Marcar listo para retirar', 'ok', async () => {
    let tec = '';
    if ($('#tecnico_presupuesto')) { tec = await elegirTecnico($('#tecnico_presupuesto').value); if (tec === null) return; }
    if (!await accion('listo', {tecnico: tec})) return;
    await ofrecerWhatsApp('La orden está lista: ¿avisar al cliente por WhatsApp?', ORDEN.wa, textoListo(ORDEN.equipo_txt));
    location = '/ordenes';
  });
  if (ORDEN.gar && ['Listo para retirar', 'Equipo retirado'].includes(est)) add('Garantía', 'ok', () => garDesde('orden', ORDEN.id));
  if (est === 'Listo para retirar') add('Enviar aviso: listo para retirar', 'wa', async () => {
    await ofrecerWhatsApp('Avisar por WhatsApp que el equipo está listo', ORDEN.wa, textoListo(ORDEN.equipo_txt));
  });
  if (est === 'Listo para retirar') add('Retira equipo', 'ok', async () => {
    const quien = await preguntarQuienRetira(); if (!quien) return;
    let cobro = {};
    if (ORDEN.ventas) { cobro = await preguntarCobro(); if (cobro === null) return; }
    const j = await api(`/api/orden/${ORDEN.id}/accion`, {accion: 'retirar', otra: quien.otra, retira: quien.nombre, ...cobro});
    if (!j.ok) return aviso(j.error);
    const eq = ORDEN.equipo_txt;
    const texto = quien.otra ? `Hola, tu equipo (${eq}) fue retirado por ${quien.nombre}. Gracias por confiar en nosotros.`
                             : `Hola, retiraste tu equipo (${eq}). Gracias por confiar en nosotros.`;
    await ofrecerWhatsApp('Equipo retirado: ¿avisar al cliente por WhatsApp?', ORDEN.wa, texto);
    location = '/ordenes';
  });
  if (!final) add(ORDEN.dev ? 'Modificar devolución' : 'Registrar devolución', '', async () => {
    const f = await formulario('Devolución de dinero', [{k: 'dev_monto', t: 'Monto a devolver', num: 1}, {k: 'dev_motivo', t: 'Motivo', area: 1}], 'Registrar');
    if (f && await accion('devolver', f)) location = '/ordenes';
  });
  if (!final) add('Comprar el equipo', '', async () => {
    const f = await formulario('Compra del equipo', [{k: 'compra_monto', t: 'Monto pagado', num: 1}, {k: 'compra_condiciones', t: 'Condiciones de la compra', area: 1}], 'Confirmar compra');
    if (f && await accion('comprar', f)) location = '/ordenes';
  });
  if (est !== 'Scrap') add('Pasar a Scrap', 'bad', async () => {
    if (await confirmar('¿Pasar la orden a Scrap?') && await accion('scrap')) location = '/ordenes';
  });
  cont.innerHTML = '';
  b.forEach(([t, cls, fn]) => { const e = document.createElement('button'); e.className = 'btn ' + cls; e.textContent = t; e.onclick = fn; cont.appendChild(e); });
}
async function cargarHistorial() {
  const l = $('#hist'); if (!l) return;
  const j = await api(`/api/orden/${ORDEN.id}/historial`);
  $('#hist-tit').textContent = `Historial (${(j.items || []).length})`;
  l.innerHTML = (j.items || []).map(i => `<li><small>${esc(i.fecha)} · ${esc(i.estado)}</small><br>${esc(i.nota)}
    <button class="btn" style="padding:1px 8px;float:right" data-h="${i.id}" title="Borrar línea">×</button></li>`).join('') || '<li class="mut">Sin movimientos.</li>';
  l.querySelectorAll('[data-h]').forEach(bt => bt.onclick = async () => {
    const r = await apiCodigo(`/api/historial/${bt.dataset.h}/borrar`, {});
    if (r.ok) cargarHistorial(); else if (!r.cancelado) mostrarError(r.error);
  });
}
if (ORDEN.id) { botones(); cargarHistorial(); }

// recordar si el historial quedó desplegado
try { const d = $('#hist-det'); if (d) { d.open = localStorage.getItem('hist_abierto') === '1'; d.addEventListener('toggle', () => localStorage.setItem('hist_abierto', d.open ? '1' : '0')); } } catch (e) {}

if ($('#eliminar-orden')) $('#eliminar-orden').onclick = async () => {
  if (!await confirmar('¿Eliminar esta orden? Se borra con todo su historial. Usalo solo si se cargó por error (por ejemplo, repetida).')) return;
  const r = await apiCodigo('/api/orden/' + ORDEN.id + '/eliminar', {});
  if (r.cancelado) return;
  if (!r.ok) return aviso(r.error || 'No se pudo eliminar.');
  location = '/ordenes';
};
