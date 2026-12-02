// Remitos: renglones con IVA, totales discriminados y elección del cliente
const $r = s => document.querySelector(s);
const nAr = s => { s = String(s ?? '').trim(); if (!s) return 0; const v = parseFloat(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/\./g, '')); return isNaN(v) ? 0 : v; };
const $$ = v => '$ ' + Number(v || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const r2 = x => Math.round((x + 1e-9) * 100) / 100;

function renglon(d) {
  d = d || {};
  const iva = d.iva === undefined ? 21 : d.iva;
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input class="r-desc mayus" value="${esc(d.descripcion || '')}"></td><td><input class="r-cant" inputmode="decimal" value="${String(d.cantidad || 1).replace('.', ',')}"></td>
    <td><input class="r-precio moneda" inputmode="decimal" value="${d.precio ? String(d.precio).replace('.', ',') : ''}"></td>
    <td><select class="r-iva">${[21, 10.5, 0].map(a => `<option value="${a}" ${a === iva ? 'selected' : ''}>${String(a).replace('.', ',')}</option>`).join('')}</select></td>
    <td class="r-sub" style="text-align:right"><b>$ 0</b></td><td><button type="button" class="btn r-quitar" title="Quitar">✕</button></td>`;
  tr.querySelector('.r-quitar').onclick = () => { tr.remove(); totales(); };
  tr.addEventListener('input', totales); tr.addEventListener('change', totales);
  tr.addEventListener('keydown', e => {      // Enter pasa al siguiente cuadro: descripción → cantidad → precio → IVA → renglón siguiente
    if (e.key !== 'Enter' || e.target.tagName === 'BUTTON') return;
    e.preventDefault();
    const campos = [...tr.querySelectorAll('.r-desc,.r-cant,.r-precio,.r-iva')], i = campos.indexOf(e.target);
    if (i < 0) return;
    if (i < campos.length - 1) { campos[i + 1].focus(); campos[i + 1].select?.(); return; }
    const sig = tr.nextElementSibling || renglon();      // en el último cuadro: baja al renglón siguiente (o crea uno nuevo)
    sig.querySelector('.r-desc').focus();
  });
  $r('#f-items').appendChild(tr); totales();
  return tr;
}
function totales() {
  let total = 0, i105 = 0, i21 = 0, neto = 0;
  document.querySelectorAll('#f-items tr').forEach(tr => {
    const base = r2(nAr(tr.querySelector('.r-cant').value) * nAr(tr.querySelector('.r-precio').value)), a = +tr.querySelector('.r-iva').value, imp = r2(base * a / 100);
    neto += base; total += base + imp;
    if (a === 10.5) i105 += imp; else if (a === 21) i21 += imp;
    tr.querySelector('.r-sub').innerHTML = `<b>${$$(r2(base + imp))}</b>${a ? `<div class="mut" style="font-size:11px">${$$(base)} + IVA ${$$(imp)}</div>` : ''}`;
  });
  neto = r2(neto); total = r2(neto + r2(i105) + r2(i21)); i105 = r2(i105); i21 = r2(i21);
  const det = $r('#rm-iva').checked;
  $r('#rm-tot').innerHTML = (det ? `<div>Subtotal sin IVA: <b>${$$(neto)}</b></div><div>IVA 10,5%: <b>${$$(i105)}</b></div><div>IVA 21%: <b>${$$(i21)}</b></div>` : '')
    + `<div style="font-size:22px">Total${det ? ' (IVA incluido)' : ''}: <b>${$$(total)}</b></div>`;
}
function leer() {
  return [...document.querySelectorAll('#f-items tr')].map(tr => ({descripcion: tr.querySelector('.r-desc').value, cantidad: tr.querySelector('.r-cant').value,
    precio: tr.querySelector('.r-precio').value, iva: tr.querySelector('.r-iva').value}));
}
function mostrarErr(t) { const e = $r('#err'); e.textContent = t; e.style.display = t ? 'block' : 'none'; if (t) scrollTo(0, 0); }

if (RM.edit) { RM.edit.items.forEach(i => renglon(i)); $r('#rm-iva').checked = RM.edit.con_iva; } else renglon();
$r('#f-mas').onclick = () => renglon();
$r('#rm-iva').onchange = totales; totales();
$r('#rm-guardar').onclick = async () => {
  mostrarErr('');
  if (!RM.cliente_id && !RM.edit) return mostrarErr('Elegí el cliente o creá uno nuevo.');
  const j = await api('/api/remito', {id: RM.edit?.id, cliente_id: RM.cliente_id, items: leer(), fecha: $r('#rm-fecha').value, con_iva: $r('#rm-iva').checked, nota: $r('#rm-nota').value});
  if (!j.ok) return mostrarErr(j.error);
  if (RM.edit) location = '/remitos/' + j.id; else remitoPago(j.id, () => location = '/remitos/' + j.id, j.total);      // remito nuevo: pregunta cómo se paga
};

if (RM.elegir) {
  const elegir = (id, nombre) => {
    RM.cliente_id = id; $r('#pc-nombre').textContent = nombre;
    $r('#pc-sel').style.display = 'flex'; $r('#pc-buscar').style.display = 'none'; $r('#pc-res').innerHTML = '';
    document.querySelector('h1').textContent = 'Remito para ' + nombre;
  };
  window.alCrearCliente = elegir;
  let t = null;
  $r('#pc-q').addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = $r('#pc-q').value.trim(); if (q.length < 2) { $r('#pc-res').innerHTML = ''; return; }
      const j = await api('/api/clientes/buscar?q=' + encodeURIComponent(q));
      $r('#pc-res').innerHTML = j.ok && j.clientes.length ? j.clientes.map(c => `<a href="#" class="btn" style="display:block;text-align:left;margin:0 0 4px" data-id="${c.id}" data-n="${esc(c.mostrar)}">${esc(c.mostrar)}${c.telefono ? ' · ' + esc(c.telefono) : ''}</a>`).join('')
        : '<span class="mut">No hay clientes con ese dato. Podés crearlo con «+ Crear cliente».</span>';
    }, 250);
  });
  $r('#pc-res').addEventListener('click', e => { const a = e.target.closest('a[data-id]'); if (!a) return; e.preventDefault(); elegir(+a.dataset.id, a.dataset.n); });
  $r('#pc-cambiar').onclick = e => { e.preventDefault(); RM.cliente_id = null; $r('#pc-sel').style.display = 'none'; $r('#pc-buscar').style.display = 'flex'; $r('#pc-q').value = ''; $r('#pc-q').focus(); };
  $r('#pc-nuevo').onclick = () => clienteForm();
}
