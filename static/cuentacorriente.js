// Cuenta corriente: ventas / compras a cuenta, pagos parciales y vencimientos
const ccNum = v => Number(v).toLocaleString('es-AR', {minimumFractionDigits: Number.isInteger(Number(v)) ? 0 : 2, maximumFractionDigits: 2});
const ccSumar = (iso, dias) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + dias); return d.toISOString().slice(0, 10); };
const ccEtiq = t => t === 'cliente' ? {persona: 'Cliente', pagado: 'cobrado', accion: 'Cobrar'} : {persona: 'Proveedor', pagado: 'pagado', accion: 'Pagar'};

// Estado del formulario: se conserva al ir al buscador de productos y volver
function ccFormulario(tipo, d, est) {
  const L = ccEtiq(tipo), nuevo = !d;
  est = est || {persona: d ? d.persona : '', emision: d ? d.emision : CC_HOY, obs: d ? d.obs || '' : '', numero: d ? d.numero || '' : '', sinf: d ? !!d.sin_factura : false,
    total: d && d.total > 0 ? ccNum(d.total) : '', vence: d && d.vence ? d.vence : '', ini: '', items: (d && d.items) ? d.items.map(i => ({...i})) : [], cargos: (d && d.cargos) ? d.cargos.map(c => ({...c})) : []};
  const sumItems = () => est.items.reduce((s, i) => s + i.cantidad * i.precio, 0) + (est.cargos || []).reduce((s, c) => s + c.monto, 0);
  const m = modal(`<h2>${nuevo ? 'Nueva cuenta corriente' : 'Editar'} · ${L.persona}</h2><div id="cc-err" class="msg error" style="display:none"></div>
    <label>${L.persona} *</label><input id="cc-per" list="cc-nombres" autocomplete="off" value="${esc(est.persona)}">
    <label>Fecha *</label><input id="cc-em" type="date" value="${est.emision}">
    <label>${tipo === 'cliente' ? 'Qué retiró / servicio que se le realizó' : 'Qué se compró'} *</label><textarea id="cc-obs" rows="3">${esc(est.obs)}</textarea>
    ${CC_STOCK ? `<div style="margin:6px 0"><b>Productos del stock</b> <button type="button" class="btn" id="cc-addp" style="padding:2px 10px">+ Agregar producto</button>
      ${est.items.length ? `<table class="tabla" style="width:100%;margin-top:6px">${est.items.map((i, n) => `<tr><td>${esc(i.nombre)}</td><td>${ccNum(i.cantidad)} ${esc(i.abrev || '')}</td><td style="text-align:right">$ ${ccNum(i.cantidad * i.precio)}</td><td><button type="button" class="btn" style="padding:1px 8px" data-q="${n}">×</button></td></tr>`).join('')}
      <tr><td colspan="2" style="text-align:right">Total productos</td><td style="text-align:right"><b>$ ${ccNum(sumItems())}</b></td><td></td></tr></table>` : '<div class="mut" style="font-size:13px">Descuentan del stock al guardar.</div>'}</div>` : ''}
    <div style="margin:6px 0"><b>Cargos extra</b> <span class="mut" style="font-size:13px">(instalación, flete…)</span> <button type="button" class="btn" id="cc-addc" style="padding:2px 10px">+ Agregar cargo</button>
      ${est.cargos.length ? `<table class="tabla" style="width:100%;margin-top:6px">${est.cargos.map((c, n) => `<tr><td>${esc(c.concepto)}</td><td style="text-align:right">$ ${ccNum(c.monto)}</td>
        <td><label style="display:flex;align-items:center;gap:4px;margin:0;font-weight:400;white-space:nowrap"><input type="checkbox" data-cm="${n}" ${c.mostrar ? 'checked' : ''}> Mostrar al cliente</label></td>
        <td><button type="button" class="btn" style="padding:1px 8px" data-qc="${n}">×</button></td></tr>`).join('')}</table>` : ''}</div>
    <hr><label>N° de factura <span class="mut">(o tildá «Sin factura»: se carga igual el importe y el vencimiento, y después se puede poner la factura si el cliente la pide)</span></label><div class="row"><input id="cc-num" autocomplete="off" value="${esc(est.numero)}" style="flex:1" ${est.sinf ? 'disabled' : ''}>
      <label style="display:flex;align-items:center;gap:6px;margin:0;white-space:nowrap"><input type="checkbox" id="cc-sf" ${est.sinf ? 'checked' : ''}> Sin factura</label></div>
    <div id="cc-fact" style="display:none">
      <div class="grid"><div><label>Importe total ($) *</label><input id="cc-tot" class="moneda" inputmode="decimal" value="${esc(est.total)}"></div>
      <div><label>Vencimiento *</label><input id="cc-ve" type="date" value="${est.vence}"></div></div>
      <div class="row" style="margin:4px 0"><span class="mut">Plazo:</span>${[7, 15, 30, 60].map(n => `<button type="button" class="btn" data-p="${n}" style="padding:2px 8px">${n} días</button>`).join('')}</div>
      ${nuevo ? `<label>Ya ${L.pagado} (opcional)</label><input id="cc-ini" class="moneda" inputmode="decimal" value="${esc(est.ini)}" placeholder="0">` : ''}
    </div>
    <div class="row" style="margin-top:12px"><button class="btn pri" id="cc-ok">Guardar</button><button class="btn" id="cc-no">Cancelar</button></div>`);
  const q = s => m.querySelector(s);
  const leer = () => { est.persona = q('#cc-per').value; est.emision = q('#cc-em').value; est.obs = q('#cc-obs').value; est.numero = q('#cc-sf').checked ? '' : q('#cc-num').value; est.sinf = q('#cc-sf').checked;
    est.total = q('#cc-tot').value; est.vence = q('#cc-ve').value; if (q('#cc-ini')) est.ini = q('#cc-ini').value; };
  const mostrar = () => {
    const con = q('#cc-sf').checked || q('#cc-num').value.trim() !== '';
    q('#cc-fact').style.display = con ? 'block' : 'none';
    if (con) {
      if (!q('#cc-tot').value && sumItems() > 0) { q('#cc-tot').value = ccNum(sumItems()); }
      if (!q('#cc-ve').value) q('#cc-ve').value = ccSumar(q('#cc-em').value || CC_HOY, 7);
    }
  };
  q('#cc-num').addEventListener('input', mostrar);
  q('#cc-sf').addEventListener('change', () => { const n = q('#cc-num'); n.disabled = q('#cc-sf').checked; if (n.disabled) n.value = ''; mostrar(); });
  mostrar();
  ['cc-em', 'cc-ve'].forEach(i => q('#' + i).addEventListener('click', ev => { try { ev.target.showPicker(); } catch (x) {} }));
  m.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { q('#cc-ve').value = ccSumar(q('#cc-em').value || CC_HOY, +b.dataset.p); });
  m.querySelectorAll('[data-cm]').forEach(b => b.onchange = () => { est.cargos[+b.dataset.cm].mostrar = b.checked; });
  m.querySelectorAll('[data-qc]').forEach(b => b.onclick = () => { leer(); est.cargos.splice(+b.dataset.qc, 1); cerrar(); ccFormulario(tipo, d, est); });
  q('#cc-addc').onclick = async () => { leer(); cerrar(); const c = await ccElegirCargo(); if (c) est.cargos.push(c); ccFormulario(tipo, d, est); };
  m.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { leer(); est.items.splice(+b.dataset.q, 1); cerrar(); ccFormulario(tipo, d, est); });
  if (q('#cc-addp')) q('#cc-addp').onclick = async () => { leer(); cerrar(); const it = await ccElegirProducto(); if (it) est.items.push(it); ccFormulario(tipo, d, est); };
  q('#cc-no').onclick = cerrar;
  q('#cc-ok').onclick = async () => {
    leer();
    const conFactura = est.sinf || est.numero.trim() !== '';
    const j = await api('/api/cc/doc', {id: d ? d.id : null, tipo, persona: est.persona, emision: est.emision, vence: conFactura ? est.vence : '', numero: est.numero, sin_factura: est.sinf,
      total: conFactura ? est.total : '', obs: est.obs, cargos: est.cargos, pagado_inicial: nuevo && conFactura ? est.ini : null, items: CC_STOCK ? est.items : undefined});
    if (!j.ok) { const e = q('#cc-err'); e.textContent = j.error || 'No se pudo guardar.'; e.style.display = 'block'; return; }
    if (j.aplicado > 0) await aviso(`Se descontaron $ ${ccNum(j.aplicado)} de las entregas que había a favor.`);
    location.reload();
  };
  setTimeout(() => q(est.persona ? '#cc-obs' : '#cc-per').focus(), 50);
}
// Cargo extra (instalación, flete…); resuelve con {concepto, monto, mostrar} o null
function ccElegirCargo() {
  return new Promise(res => {
    const m = modal(`<h2>Cargo extra</h2><div id="cg-err" class="msg error" style="display:none"></div>
      <label>Concepto *</label><input id="cg-c" autocomplete="off" placeholder="Ej: Instalación">
      <label>Importe ($) *</label><input id="cg-m" class="moneda" inputmode="decimal">
      <label style="display:flex;align-items:center;gap:6px;margin:10px 0 0;font-weight:400"><input type="checkbox" id="cg-v" checked> Mostrar al cliente en el detalle</label>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="cg-ok">Agregar</button><button class="btn" id="cg-no">Cancelar</button></div>`);
    m.querySelector('#cg-no').onclick = () => { cerrar(); res(null); };
    m.querySelector('#cg-ok').onclick = () => {
      const concepto = m.querySelector('#cg-c').value.trim(), monto = parseFloat(String(m.querySelector('#cg-m').value).replace(/\./g, '').replace(',', '.'));
      const err = x => { const e = m.querySelector('#cg-err'); e.textContent = x; e.style.display = 'block'; };
      if (!concepto) return err('Escribí el concepto.');
      if (!(monto > 0)) return err('Escribí el importe.');
      cerrar(); res({concepto: concepto.toUpperCase(), monto, mostrar: m.querySelector('#cg-v').checked});
    };
    setTimeout(() => m.querySelector('#cg-c').focus(), 50);
  });
}
function ccNuevo(tipo, persona) {
  ccFormulario(tipo, null);
  if (persona) { const i = document.querySelector('#cc-per'); i.value = persona; const o = document.querySelector('#cc-obs'); if (o) o.focus(); }
}
async function ccFactura(id, tipo) { const j = await api('/api/cc/doc/' + id); if (j.ok) ccFormulario(tipo, {...j.doc, items: j.items, cargos: j.cargos}); else aviso(j.error); }

// Buscador de productos del stock; resuelve con {producto_id, nombre, cantidad, precio, abrev} o null
function ccElegirProducto() {
  return new Promise(res => {
    const m = modal(`<h2>Agregar producto del stock</h2><div id="pp-err" class="msg error" style="display:none"></div>
      <input id="pp-q" autocomplete="off" placeholder="Buscar por nombre o código"><div id="pp-l" style="max-height:200px;overflow:auto;margin:6px 0"></div>
      <div id="pp-s" style="display:none"><p style="margin:4px 0"><b id="pp-n"></b> <span class="mut" id="pp-st"></span></p>
      <div class="grid"><div><label>Cantidad</label><input id="pp-c" inputmode="decimal" value="1"></div><div><label>Precio unitario ($)</label><input id="pp-p" class="moneda" inputmode="decimal"></div></div></div>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="pp-ok">Agregar</button><button class="btn" id="pp-no">Cancelar</button></div>`);
    let sel = null, t = null;
    const buscar = async () => {
      const j = await api('/api/cc/productos?q=' + encodeURIComponent(m.querySelector('#pp-q').value));
      const l = m.querySelector('#pp-l'); l.innerHTML = '';
      (j.items || []).forEach(p => {
        const b = document.createElement('button'); b.className = 'btn'; b.style.cssText = 'display:block;width:100%;text-align:left;margin-bottom:4px';
        b.textContent = `${p.nombre}${p.codigo ? ' · ' + p.codigo : ''} — stock ${p.stock} ${p.abrev}` + (p.precio != null ? ` — $ ${ccNum(p.precio)}` : '');
        b.onclick = () => { sel = p; m.querySelector('#pp-s').style.display = 'block'; m.querySelector('#pp-n').textContent = p.nombre; m.querySelector('#pp-st').textContent = `(stock: ${p.stock} ${p.abrev})`;
          m.querySelector('#pp-p').value = p.precio != null ? ccNum(p.precio) : ''; l.innerHTML = ''; };
        l.appendChild(b);
      });
      if (!(j.items || []).length) l.innerHTML = '<p class="mut">No hay productos con ese nombre en Stock.</p>';
    };
    m.querySelector('#pp-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(buscar, 250); });
    m.querySelector('#pp-no').onclick = () => { cerrar(); res(null); };
    m.querySelector('#pp-ok').onclick = () => {
      const err = x => { const e = m.querySelector('#pp-err'); e.textContent = x; e.style.display = 'block'; };
      if (!sel) return err('Elegí un producto de la lista.');
      const cant = parseFloat(String(m.querySelector('#pp-c').value).replace(',', '.')), pr = parseFloat(String(m.querySelector('#pp-p').value).replace(/\./g, '').replace(',', '.'));
      if (!(cant > 0)) return err('Escribí una cantidad válida.');
      if (!(pr >= 0)) return err('Escribí el precio unitario.');
      if (cant > sel.stock) return err(`Stock insuficiente: hay ${sel.stock} ${sel.abrev}.`);
      cerrar(); res({producto_id: sel.id, nombre: sel.nombre, cantidad: cant, precio: pr, abrev: sel.abrev});
    };
    buscar(); setTimeout(() => m.querySelector('#pp-q').focus(), 50);
  });
}

async function ccPago(id, tipo) {
  const j = await api('/api/cc/doc/' + id);
  if (!j.ok) return aviso(j.error);
  const L = ccEtiq(tipo), d = j.doc;
  const m = modal(`<h2>${L.accion} · ${esc(d.persona)}</h2><div id="cp-err" class="msg error" style="display:none"></div>
    <p class="mut">Total $ ${ccNum(d.total)} · ${L.pagado} $ ${ccNum(d.pagado)} · <b>Saldo $ ${ccNum(d.saldo)}</b></p>
    <div class="grid"><div><label>Importe ($) *</label><input id="cp-m" class="moneda" inputmode="decimal" value="${ccNum(d.saldo)}"></div>
    <div><label>Fecha</label><input id="cp-f" type="date" value="${CC_HOY}"></div></div>
    ${(j.formas || []).length ? `<label>Forma de pago *</label><select id="cp-forma">${j.formas.map(f => `<option value="${f.id}">${esc(f.nombre)}</option>`).join('')}</select>` : ''}
    ${f2Html(j.formas)}
    <label>Nota (opcional)</label><input id="cp-n" placeholder="Ej: número de operación…">
    <p class="mut" style="font-size:12px;margin:8px 0 0">Si ${tipo === 'cliente' ? 'el cliente paga' : 'se paga'} de más, la diferencia queda como ${tipo === 'cliente' ? 'saldo a favor del cliente' : 'pago a cuenta'}.</p>
    <div class="row" style="margin-top:12px"><button class="btn pri" id="cp-ok">Registrar</button><button class="btn" id="cp-no">Cancelar</button></div>`);
  m.querySelector('#cp-f').addEventListener('click', e => { try { e.target.showPicker(); } catch (x) {} });
  m.querySelector('#cp-no').onclick = cerrar;
  f2Bind(m, () => f2Num(m.querySelector('#cp-m').value), m.querySelector('#cp-m'));
  m.querySelector('#cp-ok').onclick = async () => {
    const monto = m.querySelector('#cp-m').value, fsel = m.querySelector('#cp-forma');
    const datos = {monto, fecha: m.querySelector('#cp-f').value, nota: m.querySelector('#cp-n').value};
    if (fsel) {
      const e2 = f2Aplicar(m, datos, f2Num(monto), fsel.value);
      if (e2) { const e = m.querySelector('#cp-err'); e.textContent = e2; e.style.display = 'block'; return; }
      datos.forma_id = fsel.value;
      const f = j.formas.find(x => x.id == fsel.value);
      if (f && f.cheque) {
        cerrar();
        datos.cheque = await pedirCheque(datos.monto, d.persona);
        if (!datos.cheque) return;
      }
      if (datos.extra && (j.formas.find(x => x.id == datos.extra.forma_id) || {}).cheque) { if (m.isConnected) cerrar(); if (!await f2Cheque(datos, j.formas, d.persona)) return; }
    }
    const r = await api('/api/cc/doc/' + id + '/pago', datos);
    if (!r.ok && !m.isConnected) return aviso(r.error || 'No se pudo registrar.');
    if (!r.ok) { const e = m.querySelector('#cp-err'); e.textContent = r.error || 'No se pudo registrar.'; e.style.display = 'block'; return; }
    if (r.excedente > 0) await aviso(`Pagó de más: $ ${ccNum(r.excedente)} quedaron a favor de ${d.persona}. Saldo a favor total: $ ${ccNum(r.a_favor)}.`);
    location.reload();
  };
  setTimeout(() => { const i = m.querySelector('#cp-m'); i.focus(); i.select(); }, 50);
}

async function ccVer(id, tipo) {
  const j = await api('/api/cc/doc/' + id);
  if (!j.ok) return aviso(j.error);
  const L = ccEtiq(tipo), d = j.doc;
  const fe = s => s.split('-').reverse().join('/');
  const m = modal(`<h2>${esc(d.persona)}</h2>
    <p class="mut" style="line-height:1.6">Fecha ${fe(d.emision)}${d.vence ? ' · Vence ' + fe(d.vence) : ''}${d.numero ? ' · Factura ' + esc(d.numero) : d.sin_factura ? ' · SIN FACTURA' : ' · Sin facturar'}<br>Total $ ${ccNum(d.total)} · ${L.pagado} $ ${ccNum(d.pagado)} · <b>Saldo $ ${ccNum(d.saldo)}</b>${d.obs ? '<br>' + esc(d.obs) : ''}</p>
    ${j.items.length ? `<p class="mut" style="margin:0">Productos: ${j.items.map(i => esc(i.nombre) + ' x' + ccNum(i.cantidad)).join(', ')}</p>` : ''}
    ${(j.cargos || []).length ? `<p class="mut" style="margin:0">Cargos extra: ${j.cargos.map(c => esc(c.concepto) + ' $ ' + ccNum(c.monto) + (c.mostrar ? '' : ' (no se muestra al cliente)')).join(' · ')}</p>` : ''}
    <table class="tabla" style="width:100%"><tr><th>Fecha</th><th>Nota</th><th style="text-align:right">Importe</th><th></th></tr>
    ${j.pagos.map(p => `<tr><td>${fe(p.fecha)}</td><td>${esc(p.nota || '')}</td><td style="text-align:right">$ ${ccNum(p.monto)}</td><td><button class="btn" style="padding:1px 8px" data-pp="${p.id}">×</button></td></tr>`).join('') || '<tr><td colspan="4" class="mut">Sin pagos registrados.</td></tr>'}</table>
    <div class="row" style="margin-top:12px"><button class="btn" id="cv-ed">Editar</button>${tipo === 'cliente' && d.saldo > 0 ? '<button class="btn wa" id="cv-wa">Avisar deuda</button>' : ''}<button class="btn bad" id="cv-del">Eliminar</button><button class="btn" id="cv-no">Cerrar</button></div>`);
  m.querySelector('#cv-no').onclick = cerrar;
  if (m.querySelector('#cv-wa')) m.querySelector('#cv-wa').onclick = () => { cerrar(); ccAvisar(d.persona); };
  m.querySelector('#cv-ed').onclick = () => { cerrar(); ccFormulario(tipo, {...d, items: j.items, cargos: j.cargos}); };
  m.querySelector('#cv-del').onclick = async () => {
    cerrar();
    if (!await confirmar('¿Eliminar este registro y todos sus pagos?')) return;
    const r = await apiCodigo('/api/cc/doc/' + id + '/eliminar', {});
    if (r.cancelado) return;
    if (!r.ok) return aviso(r.error);
    location.reload();
  };
  m.querySelectorAll('[data-pp]').forEach(b => b.onclick = async () => {
    cerrar();
    const r = await apiCodigo('/api/cc/pago/' + b.dataset.pp + '/eliminar', {});
    if (r.cancelado) return;
    if (!r.ok) return aviso(r.error);
    location.reload();
  });
}

// Entrega de dinero a cuenta: se descuenta de las facturas más viejas y queda la diferencia a abonar
async function ccEntrega(tipo, nombre, prev) {
  const L = ccEtiq(tipo), noun = tipo === 'cliente' ? 'Entrega de dinero' : 'Pago a cuenta', E = prev ? prev.entrega : null;
  const m = modal(`<h2>${prev ? 'Modificar ' + noun.toLowerCase() : noun}</h2><div id="en-err" class="msg error" style="display:none"></div>
    <label>${L.persona} *</label><input id="en-per" list="cc-nombres" autocomplete="off" value="${esc(nombre || '')}" ${prev ? 'readonly' : ''}>
    <div id="en-info" class="mut" style="margin:4px 0;min-height:20px"></div>
    <div class="grid"><div><label>Importe ($) *</label><input id="en-m" class="moneda" inputmode="decimal" value="${E ? ccNum(E.monto) : ''}"></div>
    <div><label>Fecha</label><input id="en-f" type="date" value="${E ? E.fecha : CC_HOY}"></div></div>
    <div id="en-fp"></div><div id="en-f2"></div>
    <label>Nota (opcional)</label><input id="en-n" placeholder="Ej: seña por los próximos retiros" value="${esc(E && E.nota || '')}">
    <div class="row" style="margin-top:12px"><button class="btn pri" id="en-ok">${prev ? 'Guardar cambios' : 'Registrar'}</button><button class="btn" id="en-no">Cancelar</button></div>`);
  const q = s => m.querySelector(s);
  let formas = [];
  const info = async () => {
    const n = q('#en-per').value.trim(); if (!n) { q('#en-info').textContent = ''; return; }
    const j = await api('/api/cc/persona?tipo=' + tipo + '&nombre=' + encodeURIComponent(n));
    if (!j.ok) return;
    q('#en-info').innerHTML = `Saldo actual: <b>$ ${ccNum(j.saldo)}</b>${j.a_favor ? ` · Entrega a favor: <b>$ ${ccNum(j.a_favor)}</b>` : ''}${j.sin_facturar ? ` · ${j.sin_facturar} retiro(s) sin facturar` : ''}`;
    formas = j.formas || [];
    const actual = q('#en-forma') ? q('#en-forma').value : (E ? E.forma_id : '');
    q('#en-fp').innerHTML = formas.length ? `<label>Modo de ingreso (forma de pago) *</label><select id="en-forma">${formas.map(f => `<option value="${f.id}" ${f.id == actual ? 'selected' : ''}>${esc(f.nombre)}</option>`).join('')}</select>` : '';
    if (!prev && formas.length && !q('#en-f2').innerHTML) { q('#en-f2').innerHTML = f2Html(formas); f2Bind(m, () => f2Num(q('#en-m').value), q('#en-m')); }
  };
  q('#en-per').addEventListener('change', info); q('#en-f').addEventListener('click', e => { try { e.target.showPicker(); } catch (x) {} });
  q('#en-no').onclick = cerrar;
  q('#en-ok').onclick = async () => {
    const err = x => { const e = q('#en-err'); e.textContent = x; e.style.display = 'block'; };
    await info();
    const datos = {tipo, persona: q('#en-per').value, monto: q('#en-m').value, fecha: q('#en-f').value, nota: q('#en-n').value};
    if (!datos.persona.trim()) return err(`Escribí el nombre del ${L.persona.toLowerCase()}.`);
    if (!datos.monto.trim()) return err('Escribí el importe.');
    const fs = q('#en-forma');
    if (fs) {
      if (!prev) { const e2 = f2Aplicar(m, datos, f2Num(datos.monto), fs.value); if (e2) return err(e2); }
      datos.forma_id = fs.value;
      const f = formas.find(x => x.id == fs.value);
      if (f && f.cheque) { cerrar(); datos.cheque = await pedirCheque(datos.monto, datos.persona, prev && prev.cheque ? prev.cheque : {}); if (!datos.cheque) return; }
      if (datos.extra && (formas.find(x => x.id == datos.extra.forma_id) || {}).cheque) { if (m.isConnected) cerrar(); if (!await f2Cheque(datos, formas, datos.persona)) return; }
    }
    const r = prev ? await apiCodigo('/api/cc/entrega/' + E.id + '/editar', datos) : await api('/api/cc/entrega', datos);
    if (r.cancelado) return;
    if (!r.ok) { if (!m.isConnected) return aviso(r.error || 'No se pudo registrar.'); return err(r.error || 'No se pudo registrar.'); }
    cerrar();
    await aviso(`${prev ? 'Entrega modificada.' : 'Entrega registrada.'}${r.aplicado ? ` Se descontaron $ ${ccNum(r.aplicado)} de lo adeudado.` : ''} ${r.diferencia > 0 ? `Diferencia a ${tipo === 'cliente' ? 'abonar' : 'pagar'}: $ ${ccNum(r.diferencia)}.` : 'No queda deuda con facturas.'}${r.a_favor ? ` Queda $ ${ccNum(r.a_favor)} a favor para los próximos retiros.` : ''}`, noun);
    location.reload();
  };
  if (nombre) info();
  if (prev) { q('#en-per').dispatchEvent(new Event('change')); }
  setTimeout(() => q(nombre ? '#en-m' : '#en-per').focus(), 50);
}
async function ccEntregaEliminar(id) {
  if (!await confirmar('¿Eliminar esta entrega? Se quita también de los pagos y del Historial de cobros.')) return;
  const r = await apiCodigo('/api/cc/entrega/' + id + '/eliminar', {});
  if (r.cancelado) return;
  if (!r.ok) return aviso(r.error);
  location.reload();
}

// Aviso por WhatsApp de la deuda pendiente de un cliente
async function ccAvisar(nombre) {
  const j = await api('/api/cc/aviso?nombre=' + encodeURIComponent(nombre));
  if (!j.ok) return aviso(j.error || 'No se pudo preparar el mensaje.');
  await ofrecerWhatsApp('Avisar deuda pendiente por WhatsApp', j.wa, j.texto);
}
async function ccEntregaEditar(id) {
  const j = await api('/api/cc/entrega/' + id);
  if (!j.ok) return aviso(j.error);
  ccEntrega(j.entrega.tipo, j.entrega.persona, j);
}


// ----- Estado de cuenta en PDF: de todos los deudores o de las personas que se elijan, entre las fechas elegidas y con el formato elegido
async function ccPdf(tipo, nombre) {
  const j = await api('/api/cc/personas?t=' + tipo), personas = j.ok ? j.personas : [], plural = tipo === 'cliente' ? 'clientes' : 'proveedores';
  const c = modal(`<h2>Estado de cuenta en PDF</h2><div id="pdf-err" class="msg error" style="display:none"></div>
    <label style="margin-top:0">A quién</label>
    <select id="pdf-q"><option value="deudores" ${nombre ? '' : 'selected'}>${tipo === 'cliente' ? 'Todos los deudores' : 'Todas las deudas con proveedores'}</option><option value="todos">Todos los ${plural} (con o sin deuda)</option><option value="favor">Solo ${plural} con saldo a favor</option><option value="elegir" ${nombre ? 'selected' : ''}>Elegir ${tipo === 'cliente' ? 'cliente' : 'proveedor'}…</option></select>
    <div id="pdf-lista" style="display:${nombre ? 'block' : 'none'};border:1px solid var(--bd);border-radius:8px;padding:6px 8px;margin:4px 0">
      <input id="pdf-buscar" placeholder="Buscar…" data-nomayus style="margin-bottom:6px">
      <div style="max-height:190px;overflow:auto">${personas.map(p => `<label class="modulo pdf-p" data-n="${esc(p.nombre.toLowerCase())}"><input type="checkbox" value="${esc(p.nombre)}" ${p.nombre.toLowerCase() === (nombre || '').toLowerCase() ? 'checked' : ''}><span>${esc(p.nombre)} <span class="mut">· ${p.saldo > 0 ? 'debe $ ' + p.saldo.toLocaleString('es-AR') : 'sin deuda'}${p.a_favor > 0 ? ' · a favor $ ' + p.a_favor.toLocaleString('es-AR') : ''}</span></span></label>`).join('') || '<span class="mut">No hay registros.</span>'}</div></div>
    <label>Formato</label>
    <select id="pdf-formato"><option value="resumen">Resumen: solo total, pagado y pendiente de cada ${tipo === 'cliente' ? 'cliente' : 'proveedor'}</option><option value="sin_desc">Detallado, sin descripción de los remitos</option><option value="completo">Detallado completo (con descripción)</option></select>
    <div class="grid"><div><label>Desde</label><input type="date" id="pdf-desde"></div><div><label>Hasta</label><input type="date" id="pdf-hasta"></div></div>
    <div class="filtros" style="margin-top:6px">${[['Este mes', 'mes'], ['Mes anterior', 'ant'], ['Este año', 'anio'], ['Todo', 'todo']].map(([t, k]) => `<a class="btn" href="#" data-r="${k}">${t}</a>`).join('')}</div>
    <p class="mut" style="font-size:12px">Se filtra por la fecha de emisión de cada registro y de cada entrega. Dejá las fechas vacías para imprimir todo.</p>
    <div class="row" style="margin-top:12px"><button class="btn pri" id="pdf-ok">Generar PDF</button><button class="btn" id="pdf-no">Cancelar</button></div>`);
  const err = t => { const e = c.querySelector('#pdf-err'); e.textContent = t; e.style.display = 'block'; };
  c.querySelector('#pdf-q').onchange = e => c.querySelector('#pdf-lista').style.display = e.target.value === 'elegir' ? 'block' : 'none';
  c.querySelector('#pdf-buscar').oninput = e => { const q = e.target.value.toLowerCase(); c.querySelectorAll('.pdf-p').forEach(l => l.style.display = l.dataset.n.includes(q) ? '' : 'none'); };
  const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  c.querySelectorAll('[data-r]').forEach(a => a.onclick = e => {
    e.preventDefault(); const h = new Date(window.CC_HOY + 'T12:00:00'), k = a.dataset.r; let d = '', t = '';
    if (k === 'mes') { d = iso(new Date(h.getFullYear(), h.getMonth(), 1)); t = iso(h); }
    else if (k === 'ant') { d = iso(new Date(h.getFullYear(), h.getMonth() - 1, 1)); t = iso(new Date(h.getFullYear(), h.getMonth(), 0)); }
    else if (k === 'anio') { d = iso(new Date(h.getFullYear(), 0, 1)); t = iso(h); }
    c.querySelector('#pdf-desde').value = d; c.querySelector('#pdf-hasta').value = t;
  });
  c.querySelector('#pdf-no').onclick = cerrar;
  c.querySelector('#pdf-ok').onclick = async () => {
    const q = new URLSearchParams({t: tipo, desde: c.querySelector('#pdf-desde').value, hasta: c.querySelector('#pdf-hasta').value, formato: c.querySelector('#pdf-formato').value});
    if (c.querySelector('#pdf-q').value !== 'elegir') q.set('modo', c.querySelector('#pdf-q').value);
    else {
      const sel = [...c.querySelectorAll('#pdf-lista input[type=checkbox]:checked')].map(x => x.value);
      if (!sel.length) return err('Marcá al menos una persona.');
      sel.forEach(n => q.append('n', n));
    }
    const r = await fetch('/cuenta-corriente/estado.pdf?' + q);
    if ((r.headers.get('content-type') || '').includes('pdf')) { window.open(URL.createObjectURL(await r.blob()), '_blank'); cerrar(); return; }
    let m = 'No se pudo generar el PDF.'; try { m = (await r.json()).error || m; } catch (e) {}
    err(m);
  };
}
