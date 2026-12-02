// Remitos: cómo se paga (forma de pago, con la opción de unir dos, o Cuenta corriente con fecha de tolerancia)
async function remitoPago(id, alTerminar, total) {
  const o = await api('/api/remito/pago_opciones');
  if (!o.ok) return alTerminar && alTerminar();
  const mas = d => { const x = new Date(o.hoy + 'T12:00:00'); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10); };
  const c = modal(`<h2>Remito N° ${String(id).padStart(4, '0')} · ¿Cómo se paga?</h2><div id="rp-err" class="msg error" style="display:none"></div>
    <div id="rp-a"><label style="margin-top:0">Forma de pago</label>
      <select id="rp-forma">${o.formas.map(f => `<option value="${f.id}">${esc(f.nombre)}</option>`).join('')}</select>
      ${f2Html(o.formas)}
      <div class="row" style="margin-top:10px;gap:6px"><button class="btn pri" id="rp-pagar">Registrar pago</button>${o.cc ? '<button class="btn" id="rp-cc">Cuenta corriente</button>' : ''}</div></div>
    <div id="rp-ccbox" style="display:none"><label style="margin-top:0">Tolerancia de pago: fecha límite</label>
      <div class="row" style="gap:6px"><input type="date" id="rp-vence" value="${mas(5)}" style="max-width:170px">${[[5, '5 días'], [15, '15 días'], [30, '30 días']].map(([d, t]) => `<a class="btn" href="#" data-d="${d}">${t}</a>`).join('')}</div>
      <p class="mut" style="font-size:12px">El remito queda como deuda del cliente en Cuenta corriente (sin factura), junto a sus otros remitos adeudados. Cuando el cliente pague, el cobro entra a Ventas → Estadísticas.</p>
      <div class="row" style="gap:6px"><button class="btn pri" id="rp-ok">Pasar a Cuenta corriente</button><a href="#" id="rp-volver">Volver</a></div></div>
    <p style="margin-top:14px"><a href="#" id="rp-luego">Definir más tarde</a></p>`);
  const err = t => { const e = c.querySelector('#rp-err'); e.textContent = t; e.style.display = 'block'; };
  const fin = () => { cerrar(); alTerminar && alTerminar(); };
  const enviar = async d => { const j = await api('/api/remito/' + id + '/pago', d); if (j.ok) fin(); else { err(j.error); return false; } };
  f2Bind(c, () => total || null);
  c.querySelector('#rp-pagar').onclick = async () => {
    const fid = c.querySelector('#rp-forma').value, f = o.formas.find(x => x.id == fid), datos = {modo: 'forma', forma_id: fid};
    const e2 = f2Aplicar(c, datos, total || null, fid); if (e2) return err(e2);
    const monto1 = datos.monto || (total ? String(total) : '');
    if (f && f.cheque) { cerrar(); datos.cheque = await pedirCheque(monto1, ''); if (!datos.cheque) return remitoPago(id, alTerminar, total); }
    if (datos.extra && !(await f2Cheque(datos, o.formas, ''))) return remitoPago(id, alTerminar, total);
    const j = await api('/api/remito/' + id + '/pago', datos);
    if (j.ok) { cerrar(); alTerminar && alTerminar(); } else { await aviso(j.error); remitoPago(id, alTerminar, total); }
  };
  c.querySelector('#rp-cc')?.addEventListener('click', () => { c.querySelector('#rp-a').style.display = 'none'; c.querySelector('#rp-ccbox').style.display = 'block'; });
  c.querySelector('#rp-volver')?.addEventListener('click', e => { e.preventDefault(); c.querySelector('#rp-a').style.display = ''; c.querySelector('#rp-ccbox').style.display = 'none'; });
  c.querySelectorAll('[data-d]').forEach(a => a.onclick = e => { e.preventDefault(); c.querySelector('#rp-vence').value = mas(+a.dataset.d); });
  c.querySelector('#rp-ok')?.addEventListener('click', () => enviar({modo: 'cc', vence: c.querySelector('#rp-vence').value}));
  c.querySelector('#rp-luego').onclick = e => { e.preventDefault(); fin(); };
}
