// Remitos: cómo se paga (forma de pago o Cuenta corriente con fecha de tolerancia)
async function remitoPago(id, alTerminar) {
  const o = await api('/api/remito/pago_opciones');
  if (!o.ok) return alTerminar && alTerminar();
  const mas = d => { const x = new Date(o.hoy + 'T12:00:00'); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10); };
  const c = modal(`<h2>Remito N° ${String(id).padStart(4, '0')} · ¿Cómo se paga?</h2><div id="rp-err" class="msg error" style="display:none"></div>
    <div id="rp-formas" style="display:flex;gap:6px;flex-wrap:wrap">${o.formas.map(f => `<button class="btn" data-f="${esc(f)}">${esc(f)}</button>`).join('')}
      ${o.cc ? '<button class="btn pri" id="rp-cc">Cuenta corriente</button>' : ''}</div>
    <div id="rp-ccbox" style="display:none;margin-top:12px"><label>Tolerancia de pago: fecha límite</label>
      <div class="row" style="gap:6px"><input type="date" id="rp-vence" value="${mas(5)}" style="max-width:170px">${[[5, '5 días'], [15, '15 días'], [30, '30 días']].map(([d, t]) => `<a class="btn" href="#" data-d="${d}">${t}</a>`).join('')}</div>
      <p class="mut" style="font-size:12px">El remito queda como deuda del cliente en Cuenta corriente (sin factura), junto a sus otros remitos adeudados.</p>
      <button class="btn pri" id="rp-ok">Pasar a Cuenta corriente</button></div>
    <p style="margin-top:14px"><a href="#" id="rp-luego">Definir más tarde</a></p>`);
  const fin = () => { cerrar(); alTerminar && alTerminar(); };
  const guardar = async d => { const j = await api('/api/remito/' + id + '/pago', d); if (j.ok) fin(); else { const e = c.querySelector('#rp-err'); e.textContent = j.error; e.style.display = 'block'; } };
  c.querySelectorAll('[data-f]').forEach(b => b.onclick = () => guardar({modo: 'forma', forma: b.dataset.f}));
  c.querySelector('#rp-cc')?.addEventListener('click', () => { c.querySelector('#rp-ccbox').style.display = 'block'; });
  c.querySelectorAll('[data-d]').forEach(a => a.onclick = e => { e.preventDefault(); c.querySelector('#rp-vence').value = mas(+a.dataset.d); });
  c.querySelector('#rp-ok')?.addEventListener('click', () => guardar({modo: 'cc', vence: c.querySelector('#rp-vence').value}));
  c.querySelector('#rp-luego').onclick = e => { e.preventDefault(); fin(); };
}
