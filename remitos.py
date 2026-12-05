"""Sección Remitos: comprobante de entrega parecido a una factura, vinculado a clientes, con IVA por renglón; se puede facturar (uno o varios del mismo cliente)."""
import json

from flask import g, jsonify, redirect, render_template, request, url_for, abort

import core

ALICUOTAS = (21.0, 10.5, 0.0)


def crear_tablas(con):
    con.executescript("""
        CREATE TABLE IF NOT EXISTS remitos (
            id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT NOT NULL, cliente_id INTEGER, cliente_nombre TEXT NOT NULL,
            items TEXT NOT NULL, con_iva INTEGER NOT NULL DEFAULT 1, neto REAL NOT NULL DEFAULT 0, iva105 REAL NOT NULL DEFAULT 0,
            iva21 REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, nota TEXT, factura_id INTEGER, creado TEXT);
        CREATE INDEX IF NOT EXISTS ix_remitos_cliente ON remitos(cliente_id);
    """)
    cols = [r[1] for r in con.execute("PRAGMA table_info(remitos)")]
    for col, tipo in (("forma_pago", "TEXT"), ("cc_doc_id", "INTEGER")):        # cómo se paga: forma elegida o deuda en Cuenta corriente
        if col not in cols:
            con.execute(f"ALTER TABLE remitos ADD COLUMN {col} {tipo}")
    if con.execute("SELECT 1 FROM sqlite_master WHERE name='cobros'").fetchone() and "remito_id" not in [r[1] for r in con.execute("PRAGMA table_info(cobros)")]:
        con.execute("ALTER TABLE cobros ADD COLUMN remito_id INTEGER")      # cobro que viene de un remito (entra a Estadísticas / Historial de cobros)


def r2(x):
    return round(float(x) + 1e-9, 2)


def calcular(items):
    """El precio unitario es SIN IVA; el IVA elegido se suma a cada renglón. Devuelve (items con base e importe de IVA y total, neto, iva 10,5, iva 21, total)."""
    out, ivas, neto = [], {0.0: 0.0, 10.5: 0.0, 21.0: 0.0}, 0.0
    for it in items:
        base = r2(it["cantidad"] * it["precio"])
        a = float(it["iva"])
        imp = r2(base * a / 100)
        ivas[a] += imp
        neto += base
        out.append(dict(it, base=base, imp_iva=imp, total=r2(base + imp)))
    neto, iva105, iva21 = r2(neto), r2(ivas[10.5]), r2(ivas[21.0])
    return out, neto, iva105, iva21, r2(neto + iva105 + iva21)


def a_favor_cliente(con, modulos, r):
    """Saldo a favor (entregas de dinero sin aplicar) que el cliente del remito tiene en Cuenta corriente."""
    if "cuentacorriente" not in modulos:
        return 0.0
    cli = con.execute("SELECT * FROM clientes WHERE id=?", (r["cliente_id"],)).fetchone()
    persona = core.nombre_natural(cli) if cli else r["cliente_nombre"]
    return round(con.execute("SELECT IFNULL(SUM(restante),0) FROM cc_entregas WHERE tipo='cliente' AND lower(persona)=lower(?)", (persona,)).fetchone()[0], 2)


def aplicar_a_remito(con, persona, did):
    """El saldo a favor del cliente se descuenta primero de este remito (como dinero entregado); devuelve cuánto se usó."""
    falta = round(con.execute("SELECT total FROM cc_docs WHERE id=?", (did,)).fetchone()[0], 2)
    usado = 0.0
    for e in con.execute("SELECT * FROM cc_entregas WHERE tipo='cliente' AND lower(persona)=lower(?) AND restante>0.004 ORDER BY fecha, id", (persona,)).fetchall():
        if falta <= 0.004:
            break
        m = round(min(falta, e["restante"]), 2)
        con.execute("INSERT INTO cc_pagos (doc_id, fecha, monto, nota, entrega_id) VALUES (?,?,?,?,?)", (did, e["fecha"], m, "Entrega de dinero", e["id"]))
        con.execute("UPDATE cc_entregas SET restante=? WHERE id=?", (round(e["restante"] - m, 2), e["id"]))
        falta = round(falta - m, 2)
        usado += m
    return round(usado, 2)


def estado_pago(con, r, modulos, hoy):
    """Cómo está el remito respecto del cobro, sincronizado con Cuenta corriente y con los cobros de Ventas.
    Devuelve dict(txt, cls, saldo, vence): cls = ok (abonado) | mal (debe) | warn (debe y vencido) | gris (sin definir)."""
    r = dict(r)
    if r.get("cc_doc_id") and "cuentacorriente" in modulos:
        import cuentacorriente
        d = con.execute(cuentacorriente.SQL_DOCS + " WHERE d.id=?", (r["cc_doc_id"],)).fetchone()
        if d:
            saldo = max(round(d["total"] - d["pagado"], 2), 0)
            if saldo <= 0.004:
                return dict(txt="Abonado · " + (r["forma_pago"] if r.get("forma_pago") and r["forma_pago"] != "Cuenta corriente" else "cuenta corriente"), cls="ok", saldo=0, vence="")
            vencido = d["vence"] < hoy
            return dict(txt=f"Debe · vence {core.fmt_fecha(d['vence'])}" + (" (vencido)" if vencido else ""), cls="warn" if vencido else "mal", saldo=saldo, vence=d["vence"])
        return dict(txt="Sin definir el pago", cls="gris", saldo=r["total"], vence="")      # el registro se borró de Cuenta corriente
    if r.get("forma_pago") and r["forma_pago"] != "Cuenta corriente":
        if "ventas" in modulos and con.execute("SELECT 1 FROM sqlite_master WHERE name='cobros'").fetchone():
            cobrado = con.execute("SELECT IFNULL(SUM(monto),0) FROM cobros WHERE remito_id=?", (r["id"],)).fetchone()[0]
            if cobrado + 0.01 < r["total"]:
                return dict(txt=f"Debe · cobrado {core.fmt_monto(cobrado)}" if cobrado else "Debe · sin cobro registrado", cls="mal", saldo=round(r["total"] - cobrado, 2), vence="")
        return dict(txt=f"Abonado · {r['forma_pago']}", cls="ok", saldo=0, vence="")
    return dict(txt="Sin definir el pago", cls="gris", saldo=r["total"], vence="")


def registrar(app, login_requerido, modulo_requerido, db, U, error):

    def leer_items(crudo):
        items = []
        for it in crudo or []:
            desc = " ".join(U(it.get("descripcion")).split())
            try:
                cant, precio = core.parse_monto(it.get("cantidad")), core.parse_monto(it.get("precio"))
                iva = core.parse_monto(it.get("iva")) if it.get("iva") not in (None, "") else 21.0
            except ValueError:
                return None
            if not desc or not cant or cant <= 0 or precio is None or precio <= 0 or float(iva) not in ALICUOTAS:
                return None
            items.append({"descripcion": desc, "cantidad": cant, "precio": precio, "iva": float(iva)})
        return items

    @app.route("/remitos")
    @login_requerido
    @modulo_requerido("remitos")
    def remitos():
        ver = request.args.get("ver", "pendientes")
        q = core.sin_acentos((request.args.get("q") or "").strip()).lower()
        with db() as con:
            filas = con.execute("SELECT r.*, f.tipo_cbte, f.pto_vta, f.numero FROM remitos r LEFT JOIN facturas f ON f.id=r.factura_id ORDER BY r.id DESC").fetchall() \
                if "facturacion" in g.modulos else con.execute("SELECT *, NULL tipo_cbte, NULL pto_vta, NULL numero FROM remitos ORDER BY id DESC").fetchall()
        hoy = core.ahora()[:10]
        with db() as con:
            filas = [dict(r, pago=estado_pago(con, r, g.modulos, hoy)) for r in filas]
        if ver == "pendientes":
            filas = [r for r in filas if not r["factura_id"]]
        elif ver == "deben":
            filas = [r for r in filas if r["pago"]["cls"] != "ok"]
        elif ver == "facturados":
            filas = [r for r in filas if r["factura_id"]]
        if q:
            filas = [r for r in filas if all(p in core.sin_acentos(f"{r['cliente_nombre']} {r['id']:04d} {core.fmt_fecha(r['fecha'])} {r['total']:.2f} {r['nota'] or ''}").lower() for p in q.split())]
        grupos = {}
        for r in filas:
            grupos.setdefault((r["cliente_id"], r["cliente_nombre"]), []).append(r)
        lista = [{"cliente_id": k[0], "nombre": k[1], "remitos": v, "pendientes": sum(1 for x in v if not x["factura_id"]), "total": sum(x["total"] for x in v),
                  "deuda": round(sum(x["pago"]["saldo"] for x in v if x["pago"]["cls"] != "ok"), 2)}
                 for k, v in sorted(grupos.items(), key=lambda kv: kv[0][1].lower())]
        return render_template("remitos.html", grupos=lista, ver=ver, q=request.args.get("q") or "", fmt_fecha=core.fmt_fecha, hay_fact="facturacion" in g.modulos)

    @app.route("/remitos/nuevo")
    @app.route("/remitos/<int:rid>/editar")
    @login_requerido
    @modulo_requerido("remitos")
    def remito_form(rid=None):
        r, cliente = None, None
        with db() as con:
            if rid:
                r = con.execute("SELECT * FROM remitos WHERE id=?", (rid,)).fetchone()
                if not r:
                    abort(404)
                if r["factura_id"]:
                    return redirect(url_for("remito_ver", rid=rid))
            cid = r["cliente_id"] if r else request.args.get("cliente", type=int)
            if cid:
                cliente = con.execute("SELECT * FROM clientes WHERE id=?", (cid,)).fetchone()
        edit = None
        if r:
            edit = {"id": r["id"], "items": json.loads(r["items"]), "con_iva": bool(r["con_iva"]), "nota": r["nota"] or "", "fecha": r["fecha"][:10],
                    "cliente_nombre": r["cliente_nombre"]}
        return render_template("remito_form.html", cliente=cliente, edit=edit, IVA=core.IVA_OPCIONES, hoy=core.ahora()[:10], stock=("stock" in g.modulos))

    @app.route("/api/remito", methods=["POST"])
    @login_requerido
    @modulo_requerido("remitos")
    def api_remito_guardar():
        d = request.get_json(force=True, silent=True) or {}
        items = leer_items(d.get("items"))
        if not items:
            return error("Revisá los renglones: cada uno necesita descripción, cantidad y precio mayores a cero (y un IVA de 21, 10,5 o 0).")
        fecha = (d.get("fecha") or core.ahora()[:10])[:10]
        if not core.parse_fecha(fecha):
            return error("Revisá la fecha.")
        lineas, neto, i105, i21, total = calcular(items)
        con_iva = 1 if d.get("con_iva", True) else 0
        nota = " ".join(U(d.get("nota")).split())
        with db() as con:
            if d.get("id"):
                r = con.execute("SELECT * FROM remitos WHERE id=?", (d["id"],)).fetchone()
                if not r:
                    return error("No existe el remito.", 404)
                if r["factura_id"]:
                    return error("Ese remito ya fue facturado y no se puede modificar.")
                if r["cc_doc_id"]:
                    pag = con.execute("SELECT IFNULL(SUM(monto),0) FROM cc_pagos WHERE doc_id=?", (r["cc_doc_id"],)).fetchone()[0]
                    if total + 0.004 < pag:
                        return error("El nuevo total es menor a lo ya pagado en Cuenta corriente.")
                    con.execute("UPDATE cc_docs SET total=? WHERE id=?", (total, r["cc_doc_id"]))
                elif r["forma_pago"] and abs(total - r["total"]) > 0.004:
                    return error("Este remito ya tiene un cobro registrado: para cambiar el importe eliminalo y cargalo de nuevo.")
                con.execute("UPDATE remitos SET fecha=?, items=?, con_iva=?, neto=?, iva105=?, iva21=?, total=?, nota=? WHERE id=?",
                            (fecha + " " + r["fecha"][11:19] if len(r["fecha"]) > 10 else fecha + " 00:00:00", json.dumps(lineas), con_iva, neto, i105, i21, total, nota, r["id"]))
                return jsonify(ok=True, id=r["id"])
            cli = con.execute("SELECT * FROM clientes WHERE id=?", (d.get("cliente_id"),)).fetchone()
            if not cli:
                return error("Elegí el cliente o creá uno nuevo.")
            rid = con.execute("INSERT INTO remitos (fecha, cliente_id, cliente_nombre, items, con_iva, neto, iva105, iva21, total, nota, creado) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                              (fecha + " " + core.ahora()[11:19], cli["id"], core.nombre_cliente(cli), json.dumps(lineas), con_iva, neto, i105, i21, total, nota, core.ahora())).lastrowid
        return jsonify(ok=True, id=rid, total=total)

    @app.route("/remitos/<int:rid>")
    @login_requerido
    @modulo_requerido("remitos")
    def remito_ver(rid):
        with db() as con:
            r = con.execute("SELECT * FROM remitos WHERE id=?", (rid,)).fetchone()
            if not r:
                abort(404)
            cli = con.execute("SELECT * FROM clientes WHERE id=?", (r["cliente_id"],)).fetchone()
            fac = con.execute("SELECT id, tipo_cbte, pto_vta, numero FROM facturas WHERE id=?", (r["factura_id"],)).fetchone() if r["factura_id"] and "facturacion" in g.modulos else None
        cid = g.cuenta["id"]
        logo = core.leer_config(cid, "fact_logo") or core.leer_config(cid, "marca_logo") or ""
        import facturacion
        with db() as con:
            pago = estado_pago(con, r, g.modulos, core.ahora()[:10])
            entregado = round(con.execute("SELECT IFNULL(SUM(monto),0) FROM cc_pagos WHERE doc_id=? AND entrega_id IS NOT NULL", (r["cc_doc_id"],)).fetchone()[0], 2) if r["cc_doc_id"] and "cuentacorriente" in g.modulos else 0
            a_favor = a_favor_cliente(con, g.modulos, r) if not r["cc_doc_id"] and not r["factura_id"] else 0
        return render_template("remito_ver.html", pago=pago, entregado=entregado, a_favor=a_favor, r=r, items=json.loads(r["items"]), cli=cli, fac=fac, TIPOS=facturacion.TIPOS_CBTE, marca=core.marca(cid),
                               logo=("data:image/png;base64," + logo) if logo else "", fmt_fecha=core.fmt_fecha, hay_fact="facturacion" in g.modulos)

    @app.route("/api/remito/<int:rid>/eliminar", methods=["POST"])
    @login_requerido
    @modulo_requerido("remitos")
    def api_remito_eliminar(rid):
        d = request.get_json(force=True, silent=True) or {}
        if not core.codigo_es_valido(g.cuenta["id"], d.get("codigo")):
            return jsonify(ok=False, necesita_codigo=True,
                           error="Código de validación incorrecto." if d.get("codigo") else "Eliminar un remito requiere el código de validación."), 403
        with db() as con:
            r = con.execute("SELECT factura_id FROM remitos WHERE id=?", (rid,)).fetchone()
            if r and r["factura_id"]:
                return error("Ese remito ya fue facturado: no se puede eliminar.")
            r = con.execute("SELECT cc_doc_id FROM remitos WHERE id=?", (rid,)).fetchone()
            if r and r["cc_doc_id"]:      # saca también la deuda de Cuenta corriente (si ya tiene pagos, no se puede)
                if con.execute("SELECT 1 FROM cc_pagos WHERE doc_id=? AND entrega_id IS NULL AND IFNULL(nota,'')<>'Pago del remito'", (r["cc_doc_id"],)).fetchone():
                    return error("Este remito ya tiene pagos en Cuenta corriente: no se puede eliminar.")
                import cuentacorriente
                cuentacorriente._liberar_entregas(con, "doc_id=?", (r["cc_doc_id"],))
                con.execute("DELETE FROM cc_pagos WHERE doc_id=?", (r["cc_doc_id"],))
                con.execute("DELETE FROM cc_docs WHERE id=?", (r["cc_doc_id"],))
            if con.execute("SELECT 1 FROM sqlite_master WHERE name='cobros'").fetchone():      # y los cobros que entraron a Ventas
                for (cid_,) in con.execute("SELECT id FROM cobros WHERE remito_id=?", (rid,)).fetchall():
                    con.execute("DELETE FROM cheques WHERE cobro_id=?", (cid_,))
                    con.execute("DELETE FROM cobros WHERE id=?", (cid_,))
            con.execute("DELETE FROM remitos WHERE id=?", (rid,))
        return jsonify(ok=True)

    @app.route("/api/remito/pago_opciones")
    @login_requerido
    @modulo_requerido("remitos")
    def api_remito_pago_opciones():
        """Las mismas formas de pago que se configuran en Configuración y se usan en Ventas."""
        with db() as con:
            formas = [dict(id=f["id"], nombre=f["nombre"], cheque=bool(f["pide_cheque"])) for f in con.execute("SELECT id, nombre, pide_cheque FROM stock_formas_pago ORDER BY id")]
            r = con.execute("SELECT * FROM remitos WHERE id=?", (request.args.get("rid"),)).fetchone()
            a_favor = a_favor_cliente(con, g.modulos, r) if r and not r["cc_doc_id"] and not r["forma_pago"] else 0
        return jsonify(ok=True, formas=formas, cc="cuentacorriente" in g.modulos, hoy=core.ahora()[:10], a_favor=a_favor)

    @app.route("/api/remito/<int:rid>/pago", methods=["POST"])
    @login_requerido
    @modulo_requerido("remitos")
    def api_remito_pago(rid):
        """Forma de pago del remito, o lo deja como deuda del cliente en Cuenta corriente (con la fecha de tolerancia elegida)."""
        d = request.get_json(force=True, silent=True) or {}
        with db() as con:
            r = con.execute("SELECT * FROM remitos WHERE id=?", (rid,)).fetchone()
            if not r:
                return error("No existe el remito.", 404)
            if (r["cc_doc_id"] or r["forma_pago"]) and r["factura_id"]:
                return error("Este remito ya está facturado y con el pago definido.")
            if r["cc_doc_id"] and con.execute("SELECT 1 FROM cc_pagos WHERE doc_id=? AND entrega_id IS NULL AND IFNULL(nota,'')<>'Pago del remito'", (r["cc_doc_id"],)).fetchone():
                return error("Este remito ya tiene pagos en Cuenta corriente: no se puede cambiar la forma de pago.")

            def deshacer():      # si ya tenía un pago definido, se saca de Cuenta corriente / Ventas antes de cargar el nuevo
                if r["cc_doc_id"]:
                    import cuentacorriente
                    cuentacorriente._liberar_entregas(con, "doc_id=?", (r["cc_doc_id"],))      # el saldo a favor usado vuelve al cliente
                    con.execute("DELETE FROM cc_pagos WHERE doc_id=?", (r["cc_doc_id"],))
                    con.execute("DELETE FROM cc_docs WHERE id=?", (r["cc_doc_id"],))
                if con.execute("SELECT 1 FROM sqlite_master WHERE name='cobros'").fetchone():
                    for (cid_,) in con.execute("SELECT id FROM cobros WHERE remito_id=?", (rid,)).fetchall():
                        con.execute("DELETE FROM cheques WHERE cobro_id=?", (cid_,))
                        con.execute("DELETE FROM cobros WHERE id=?", (cid_,))
                con.execute("UPDATE remitos SET forma_pago=NULL, cc_doc_id=NULL WHERE id=?", (rid,))
            if d.get("modo") == "cc":
                if "cuentacorriente" not in g.modulos:
                    return error("La sección Cuenta corriente no está activa.")
                from datetime import date
                vence = (d.get("vence") or "")[:10]
                try:
                    vdt = date.fromisoformat(vence)
                except ValueError:
                    return error("Elegí la fecha hasta la que se tolera el pago.")
                cli = con.execute("SELECT * FROM clientes WHERE id=?", (r["cliente_id"],)).fetchone()
                persona = core.nombre_natural(cli) if cli else r["cliente_nombre"]
                deshacer()
                did = con.execute("INSERT INTO cc_docs (tipo, persona, emision, vence, numero, total, obs, creado, sin_factura) VALUES ('cliente',?,?,?,NULL,?,?,?,1)",
                                  (persona, r["fecha"][:10], vdt.isoformat(), r["total"], f"REMITO N° {rid:04d}", core.ahora())).lastrowid
                import cuentacorriente
                aplicar_a_remito(con, persona, did)      # primero se descuenta el saldo a favor de este remito
                cuentacorriente.aplicar_creditos(con, "cliente", persona)
                con.execute("UPDATE remitos SET cc_doc_id=?, forma_pago='Cuenta corriente' WHERE id=?", (did, rid))
            else:
                import ventas
                total_r, did, credito = r["total"], None, 0.0
                cli = con.execute("SELECT * FROM clientes WHERE id=?", (r["cliente_id"],)).fetchone()
                persona = core.nombre_natural(cli) if cli else r["cliente_nombre"]
                if a_favor_cliente(con, g.modulos, r) > 0.004:      # el cliente tiene saldo a favor: se descuenta primero, como dinero entregado
                    deshacer()
                    did = con.execute("INSERT INTO cc_docs (tipo, persona, emision, vence, numero, total, obs, creado, sin_factura) VALUES ('cliente',?,?,?,NULL,?,?,?,1)",
                                      (persona, r["fecha"][:10], core.ahora()[:10], r["total"], f"REMITO N° {rid:04d}", core.ahora())).lastrowid
                    credito = aplicar_a_remito(con, persona, did)
                    total_r = round(r["total"] - credito, 2)
                if total_r <= 0.004:      # el saldo a favor cubrió todo el remito
                    con.execute("UPDATE remitos SET forma_pago='Saldo a favor', cc_doc_id=? WHERE id=?", (did, rid))
                    return jsonify(ok=True, credito=credito)
                forma = con.execute("SELECT * FROM stock_formas_pago WHERE id=?", (d.get("forma_id"),)).fetchone()
                if not forma:
                    if did:
                        con.rollback()
                    return error("Elegí la forma de pago.")
                cheque = None
                if forma["pide_cheque"]:
                    cheque, msg = ventas.validar_cheque(d.get("cheque"))
                    if msg:
                        con.rollback()
                        return error(msg)
                m2, forma2, cheque2, msg = ventas.leer_extra(con, d, forma)
                if msg:
                    con.rollback()
                    return error(msg)
                m1 = total_r
                if forma2:
                    if m2 >= total_r - 0.004:
                        con.rollback()
                        return error("El importe de la segunda forma de pago tiene que ser menor al total.")
                    m1 = round(total_r - m2, 2)
                etiqueta = f"{forma['nombre']} + {forma2['nombre']}" if forma2 else forma["nombre"]
                if credito:
                    etiqueta += " + Saldo a favor"
                if not did:
                    deshacer()
                else:      # el resto de la deuda del remito se paga con la forma elegida
                    con.execute("INSERT INTO cc_pagos (doc_id, fecha, monto, nota) VALUES (?,?,?,?)", (did, core.ahora()[:10], total_r, "Pago del remito"))
                if "ventas" in g.modulos:      # el cobro entra a Ventas → Estadísticas (día, semana o mes) con su forma de pago
                    nota = f"Remito N° {rid:04d} · {r['cliente_nombre']}"
                    for fm, m, ch in ((forma, m1, cheque), (forma2, m2, cheque2)):
                        if fm:
                            cid_ = con.execute("INSERT INTO cobros (fecha, orden_id, monto, forma_id, forma, nota, remito_id) VALUES (?,?,?,?,?,?,?)",
                                               (core.ahora(), None, m, fm["id"], fm["nombre"], nota, rid)).lastrowid
                            if ch:
                                ventas.guardar_cheque(con, ch, fm["nombre"], m, "remito", cobro_id=cid_)
                con.execute("UPDATE remitos SET forma_pago=?, cc_doc_id=? WHERE id=?", (etiqueta, did, rid))
        return jsonify(ok=True)

    @app.route("/api/remitos/facturar", methods=["POST"])
    @login_requerido
    @modulo_requerido("remitos")
    @modulo_requerido("facturacion")
    def api_remitos_facturar():
        """Valida la selección (mismo cliente, sin facturar) y devuelve la dirección de la factura ya cargada con esos renglones."""
        d = request.get_json(force=True, silent=True) or {}
        ids = [int(x) for x in d.get("ids") or [] if str(x).isdigit()]
        if not ids:
            return error("Elegí al menos un remito.")
        with db() as con:
            filas = con.execute(f"SELECT id, cliente_id, factura_id FROM remitos WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall()
        if len(filas) != len(ids):
            return error("Algún remito ya no existe.")
        if any(f["factura_id"] for f in filas):
            return error("Algún remito ya fue facturado.")
        if len({f["cliente_id"] for f in filas}) != 1:
            return error("Los remitos tienen que ser del mismo cliente para ir en una sola factura.")
        return jsonify(ok=True, url=url_for("factura_nueva", cliente=filas[0]["cliente_id"], remitos=",".join(map(str, sorted(ids)))))
