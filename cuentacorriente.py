"""Sección Cuenta corriente: lo que los clientes te deben (a cobrar) y lo que vos le debés a proveedores (a pagar)."""
import csv
import datetime
import io
import re

from flask import Response, flash, g, jsonify, redirect, render_template, request, url_for

import core
import ventas
from stock import cant_o_error, fmt_cant

TIPOS = {"cliente": ("Clientes", "A cobrar", "Cobrado", "Cobrado", "Cliente"), "proveedor": ("Proveedores", "A pagar", "Pagado", "Pagado", "Proveedor")}


def crear_tablas(con):
    con.executescript("""
        CREATE TABLE IF NOT EXISTS cc_docs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT NOT NULL, persona TEXT NOT NULL, emision TEXT NOT NULL, vence TEXT NOT NULL,
            numero TEXT, total REAL NOT NULL, obs TEXT, creado TEXT);
        CREATE TABLE IF NOT EXISTS cc_pagos (
            id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL, fecha TEXT NOT NULL, monto REAL NOT NULL, nota TEXT);
        CREATE TABLE IF NOT EXISTS cc_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL, producto_id INTEGER, nombre TEXT NOT NULL,
            cantidad REAL NOT NULL, precio REAL NOT NULL, abrev TEXT);
        CREATE TABLE IF NOT EXISTS cc_entregas (
            id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT NOT NULL, persona TEXT NOT NULL, fecha TEXT NOT NULL,
            monto REAL NOT NULL, restante REAL NOT NULL, nota TEXT, creado TEXT);
        CREATE TABLE IF NOT EXISTS cc_cargos (
            id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL, concepto TEXT NOT NULL, monto REAL NOT NULL, mostrar INTEGER NOT NULL DEFAULT 1);
        CREATE INDEX IF NOT EXISTS ix_cc_cargos_doc ON cc_cargos(doc_id);
        CREATE INDEX IF NOT EXISTS ix_cc_items_doc ON cc_items(doc_id);
        CREATE INDEX IF NOT EXISTS ix_cc_docs_tipo ON cc_docs(tipo);
        CREATE INDEX IF NOT EXISTS ix_cc_pagos_doc ON cc_pagos(doc_id);
    """)
    _migrar(con)


def _migrar(con):
    if "forma" not in [r[1] for r in con.execute("PRAGMA table_info(cc_entregas)")]:
        con.execute("ALTER TABLE cc_entregas ADD COLUMN forma TEXT")      # de qué modo ingresó el dinero (forma de pago)
        con.execute("ALTER TABLE cc_entregas ADD COLUMN forma_id INTEGER")
        if con.execute("SELECT 1 FROM sqlite_master WHERE name='cobros'").fetchone() and "cc_entrega_id" in [r[1] for r in con.execute("PRAGMA table_info(cobros)")]:
            con.execute("UPDATE cc_entregas SET forma=(SELECT forma FROM cobros WHERE cc_entrega_id=cc_entregas.id), forma_id=(SELECT forma_id FROM cobros WHERE cc_entrega_id=cc_entregas.id)")
    if "entrega_id" not in [r[1] for r in con.execute("PRAGMA table_info(cc_pagos)")]:
        con.execute("ALTER TABLE cc_pagos ADD COLUMN entrega_id INTEGER")      # pago que salió de una entrega de dinero a cuenta
    if "sin_factura" not in [r[1] for r in con.execute("PRAGMA table_info(cc_docs)")]:
        con.execute("ALTER TABLE cc_docs ADD COLUMN sin_factura INTEGER NOT NULL DEFAULT 0")      # se cobra sin factura (puede pedirla después)


SQL_DOCS = ("SELECT d.*, IFNULL((SELECT SUM(monto) FROM cc_pagos WHERE doc_id=d.id), 0) AS pagado FROM cc_docs d")


def _estado(d, hoy):
    if not (d["total"] or 0) > 0 or not (d["numero"] or d["sin_factura"]):
        return "sinfacturar", 0         # todavía sin número de factura ni importe
    saldo = round(d["total"] - d["pagado"], 2)
    if saldo <= 0.004:
        return "pagado", 0
    if d["vence"] < hoy:
        return "vencido", (datetime.date.fromisoformat(hoy) - datetime.date.fromisoformat(d["vence"])).days
    return "pendiente", 0


def _fecha_ok(txt):
    txt = (txt or "").strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", txt):
        return None
    try:
        datetime.date.fromisoformat(txt)
    except ValueError:
        return None
    return txt


def _quitar_cobros(con, donde, par):
    """Si el pago ya había entrado al Historial de cobros, sale también (y su cheque)."""
    if not con.execute("SELECT 1 FROM sqlite_master WHERE name='cobros'").fetchone():
        return
    ids = [r[0] for r in con.execute(f"SELECT id FROM cobros WHERE {donde}", par)]
    for i in ids:
        con.execute("DELETE FROM cheques WHERE cobro_id=?", (i,))
        con.execute("DELETE FROM cobros WHERE id=?", (i,))


def aplicar_creditos(con, tipo, persona):
    """Las entregas de dinero con saldo a favor se descuentan de las facturas con deuda de esa persona, de la más vieja a la más nueva.
    Devuelve cuánto se aplicó."""
    aplicado = 0.0
    entregas = con.execute("SELECT * FROM cc_entregas WHERE tipo=? AND lower(persona)=lower(?) AND restante>0.004 ORDER BY fecha, id", (tipo, persona)).fetchall()
    for e in entregas:
        resto = e["restante"]
        docs = con.execute(SQL_DOCS + " WHERE d.tipo=? AND lower(d.persona)=lower(?) AND d.total>0 AND (IFNULL(d.numero,'')<>'' OR d.sin_factura=1) ORDER BY d.emision, d.id", (tipo, persona)).fetchall()
        for d in docs:
            if resto <= 0.004:
                break
            saldo = round(d["total"] - d["pagado"], 2)
            if saldo <= 0.004:
                continue
            m = round(min(saldo, resto), 2)
            con.execute("INSERT INTO cc_pagos (doc_id, fecha, monto, nota, entrega_id) VALUES (?,?,?,?,?)", (d["id"], e["fecha"], m, "Entrega de dinero", e["id"]))
            resto = round(resto - m, 2)
            aplicado += m
        con.execute("UPDATE cc_entregas SET restante=? WHERE id=?", (max(resto, 0), e["id"]))
    return aplicado


def _liberar_entregas(con, filtro, par):
    """Los pagos que salieron de una entrega vuelven a ser saldo a favor de esa entrega."""
    for p in con.execute(f"SELECT id, monto, entrega_id FROM cc_pagos WHERE entrega_id IS NOT NULL AND {filtro}", par).fetchall():
        con.execute("UPDATE cc_entregas SET restante=restante+? WHERE id=?", (p["monto"], p["entrega_id"]))


def registrar(app, login_requerido, modulo_requerido, db, U, error):

    def enriquecer(filas, hoy):
        out = []
        for r in filas:
            d = dict(r)
            d["estado"], d["atraso"] = _estado(d, hoy)
            d["saldo"] = 0 if d["estado"] == "sinfacturar" else max(round(d["total"] - d["pagado"], 2), 0)
            out.append(d)
        return out

    def nombres_de(con, tipo):
        return sorted({r[0] for r in con.execute("SELECT persona FROM cc_docs WHERE tipo=?", (tipo,))} |
                      ({core.nombre_natural(c) for c in con.execute("SELECT * FROM clientes")} if tipo == "cliente" else set()))

    def listar(con, tipo, estado, q):
        hoy = core.ahora()[:10]
        sql, par = SQL_DOCS + " WHERE d.tipo=?", [tipo]
        for w in (q or "").split()[:4]:
            sql += " AND (d.persona LIKE ? OR IFNULL(d.numero,'') LIKE ? OR IFNULL(d.obs,'') LIKE ?)"
            par += [f"%{w}%"] * 3
        sql += " ORDER BY d.vence, d.id"
        filas = enriquecer(con.execute(sql, par).fetchall(), hoy)
        if estado == "pendiente":          # «A cobrar / A pagar» incluye los vencidos: todavía no se cobraron
            filas = [f for f in filas if f["estado"] in ("pendiente", "vencido")]
        elif estado in ("vencido", "pagado", "sinfacturar"):
            filas = [f for f in filas if f["estado"] == estado]
        elif estado == "deuda":
            filas = [f for f in filas if f["estado"] != "pagado"]
        return filas

    def sin_codigo(d, motivo):
        if core.codigo_es_valido(g.cuenta["id"], d.get("codigo")):
            return None
        return jsonify(ok=False, necesita_codigo=True, error="Código de validación incorrecto." if d.get("codigo") else motivo), 403

    @app.route("/cuenta-corriente")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def cuenta_corriente():
        tipo = request.args.get("t") if request.args.get("t") in TIPOS else "cliente"
        estado = request.args.get("e") if request.args.get("e") in ("deuda", "pendiente", "vencido", "pagado", "sinfacturar", "todos") else "deuda"
        q = (request.args.get("q") or "").strip()
        with db() as con:
            todos = enriquecer(con.execute(SQL_DOCS + " WHERE d.tipo=?", (tipo,)).fetchall(), core.ahora()[:10])
            filas = listar(con, tipo, estado, q)
            nombres = nombres_de(con, tipo)
        resumen = dict(cantidad=len(todos), sinfacturar=sum(1 for f in todos if f["estado"] == "sinfacturar"), total=sum(f["total"] for f in todos if f["estado"] != "sinfacturar"), pagado=sum(f["pagado"] for f in todos if f["estado"] != "sinfacturar"),
                       pendiente=sum(f["saldo"] for f in todos if f["estado"] in ("pendiente", "vencido")), vencido=sum(f["saldo"] for f in todos if f["estado"] == "vencido"))
        # La misma persona con varios registros (remitos, retiros…) se agrupa en una sola fila que se abre al tocarla
        orden, por = [], {}
        for f in filas:
            k = f["persona"].lower()
            if k not in por:
                por[k] = []
                orden.append(k)
            por[k].append(f)
        planas = []
        for k in orden:
            m = por[k]
            if len(m) < 2:
                planas += m
                continue
            planas.append(dict(_grupo=True, gid=f"g{len(planas)}", persona=m[0]["persona"], n=len(m), abierto=bool(q), total=round(sum(x["total"] for x in m if x["estado"] != "sinfacturar"), 2),
                               pagado=round(sum(x["pagado"] for x in m if x["estado"] != "sinfacturar"), 2), saldo=round(sum(x["saldo"] for x in m), 2),
                               vencido=round(sum(x["saldo"] for x in m if x["estado"] == "vencido"), 2)))
            planas += [dict(x, gid=f"g{len(planas) - 1}", abierto=bool(q)) for x in m]
        filas = planas
        return render_template("cuentacorriente.html", tipo=tipo, T=TIPOS[tipo], estado=estado, q=q, filas=filas, resumen=resumen,
                               nombres=nombres, con_stock="stock" in g.modulos, hoy=core.ahora()[:10], fmt_fecha=core.fmt_fecha)

    @app.route("/cuenta-corriente/ficha")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def cuenta_corriente_ficha():
        """Ficha de la cuenta corriente de una persona: sus retiros, entregas de dinero y la diferencia a abonar."""
        tipo = request.args.get("t") if request.args.get("t") in TIPOS else "cliente"
        nombre = " ".join(U(request.args.get("n")).split())
        with db() as con:
            filas = enriquecer(con.execute(SQL_DOCS + " WHERE d.tipo=? AND lower(d.persona)=lower(?) ORDER BY d.emision DESC, d.id DESC", (tipo, nombre)).fetchall(), core.ahora()[:10])
            entregas = [dict(r) for r in con.execute("SELECT * FROM cc_entregas WHERE tipo=? AND lower(persona)=lower(?) ORDER BY fecha DESC, id DESC", (tipo, nombre))]
            nombres = nombres_de(con, tipo)
        if not filas and not entregas:
            flash("No hay registros de cuenta corriente para esa persona.", "error")
            return redirect(url_for("cuenta_corriente", t=tipo))
        if filas:
            nombre = filas[0]["persona"]
        fact = [f for f in filas if f["estado"] != "sinfacturar"]
        resumen = dict(total=sum(f["total"] for f in fact), pagado=sum(f["pagado"] for f in fact), saldo=sum(f["saldo"] for f in filas),
                       vencido=sum(f["saldo"] for f in filas if f["estado"] == "vencido"), a_favor=round(sum(e["restante"] for e in entregas), 2),
                       sinfacturar=sum(1 for f in filas if f["estado"] == "sinfacturar"))
        return render_template("cc_ficha.html", tipo=tipo, T=TIPOS[tipo], nombre=nombre, filas=filas, entregas=entregas, resumen=resumen, nombres=nombres,
                               con_stock="stock" in g.modulos, hoy=core.ahora()[:10], fmt_fecha=core.fmt_fecha)

    @app.route("/api/cc/personas")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_personas():
        """Personas con movimientos en Cuenta corriente y lo que deben, para elegir a quién imprimirle el estado de cuenta."""
        tipo = request.args.get("t") if request.args.get("t") in TIPOS else "cliente"
        with db() as con:
            docs = enriquecer(con.execute(SQL_DOCS + " WHERE d.tipo=?", (tipo,)).fetchall(), core.ahora()[:10])
            ents = con.execute("SELECT persona, restante FROM cc_entregas WHERE tipo=?", (tipo,)).fetchall()
        por = {}
        for d in docs:
            p = por.setdefault(d["persona"].lower(), dict(nombre=d["persona"], saldo=0, a_favor=0))
            p["saldo"] = round(p["saldo"] + d["saldo"], 2)
        for e in ents:
            p = por.setdefault(e["persona"].lower(), dict(nombre=e["persona"], saldo=0, a_favor=0))
            p["a_favor"] = round(p["a_favor"] + (e["restante"] or 0), 2)
        return jsonify(ok=True, personas=sorted(por.values(), key=lambda p: (p["saldo"] <= 0, p["nombre"].lower())))

    @app.route("/cuenta-corriente/estado.pdf")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def cuenta_corriente_pdf():
        """Estado de cuenta en PDF: de una persona o de todos los deudores, entre las fechas elegidas (por fecha de emisión / de entrega)."""
        import comprobante_pdf
        tipo = request.args.get("t") if request.args.get("t") in TIPOS else "cliente"
        elegidos = {" ".join(U(n).split()).lower() for n in request.args.getlist("n") if n.strip()}      # vacío = todos los deudores
        nombre = next(iter(elegidos)) if len(elegidos) == 1 else ""
        modo = request.args.get("modo") if request.args.get("modo") in ("deudores", "todos", "favor") else "deudores"
        formato = request.args.get("formato") if request.args.get("formato") in ("resumen", "sin_desc", "completo") else "completo"
        desde, hasta = (request.args.get("desde") or "")[:10], (request.args.get("hasta") or "")[:10]
        for f in (desde, hasta):
            if f:
                try:
                    datetime.date.fromisoformat(f)
                except ValueError:
                    return error("Revisá las fechas.")
        hoy = core.ahora()[:10]
        with db() as con:
            docs = enriquecer(con.execute(SQL_DOCS + " WHERE d.tipo=? ORDER BY d.emision, d.id", (tipo,)).fetchall(), hoy)
            entregas = [dict(r) for r in con.execute("SELECT * FROM cc_entregas WHERE tipo=? ORDER BY fecha, id", (tipo,))]
        en_rango = lambda f: (not desde or f[:10] >= desde) and (not hasta or f[:10] <= hasta)
        docs = [d for d in docs if en_rango(d["emision"])]
        entregas = [e for e in entregas if en_rango(e["fecha"])]
        personas = {}
        for d in docs:
            personas.setdefault(d["persona"].lower(), d["persona"])
        for e in entregas:
            personas.setdefault(e["persona"].lower(), e["persona"])
        if elegidos:
            personas = {k: v for k, v in personas.items() if k in elegidos}
        etiqueta = {"pagado": "Pagado", "vencido": "Vencido", "pendiente": "Pendiente", "sinfacturar": "Sin facturar"}
        bloques = []
        for k, nom in sorted(personas.items(), key=lambda kv: kv[1].lower()):
            dd = [d for d in docs if d["persona"].lower() == k]
            ee = [e for e in entregas if e["persona"].lower() == k]
            saldo = round(sum(d["saldo"] for d in dd), 2)
            a_favor = round(sum(e["restante"] for e in ee), 2)
            if not elegidos and modo == "deudores" and saldo <= 0.004:        # «todos los deudores»: solo quienes deben
                continue
            if not elegidos and modo == "favor" and a_favor <= 0.004:         # «con saldo a favor»: solo quienes tienen crédito
                continue
            bloques.append(dict(persona=nom, saldo=saldo, a_favor=a_favor, neto=round(saldo - a_favor, 2),
                                total=round(sum(d["total"] for d in dd if d["estado"] != "sinfacturar"), 2), pagado=round(sum(d["pagado"] for d in dd if d["estado"] != "sinfacturar"), 2),
                                docs=[dict(emision=core.fmt_fecha(d["emision"]), vence=core.fmt_fecha(d["vence"]), numero=d["numero"] or ("" if not d["sin_factura"] else ""),
                                           obs=d["obs"] or "", total=d["total"], pagado=d["pagado"], saldo=d["saldo"], estado=etiqueta.get(d["estado"], d["estado"])) for d in dd],
                                entregas=[dict(fecha=core.fmt_fecha(e["fecha"]), forma=e.get("forma"), monto=e["monto"], restante=e["restante"], nota=e.get("nota") or "") for e in ee]))
        if not bloques:
            return error("No hay datos para esas fechas.")
        T = TIPOS[tipo]
        periodo = "Período: " + (f"desde {core.fmt_fecha(desde)} " if desde else "desde el inicio ") + (f"hasta {core.fmt_fecha(hasta)}" if hasta else f"hasta hoy ({core.fmt_fecha(hoy)})")
        total = dict(saldo=round(sum(b["saldo"] for b in bloques), 2), a_favor=round(sum(b["a_favor"] for b in bloques), 2))
        total["neto"] = round(total["saldo"] - total["a_favor"], 2)
        cid = g.cuenta["id"]
        pdf = comprobante_pdf.pdf_estado_cuenta(("Estado de cuenta · " + (bloques[0]["persona"] if len(bloques) == 1 else (("Deudores" if modo == "deudores" else "Con saldo a favor" if modo == "favor" else "Todos los clientes") if tipo == "cliente" else ("Deudas con proveedores" if modo == "deudores" else "Con saldo a favor" if modo == "favor" else "Todos los proveedores")) if not elegidos else "Clientes seleccionados" if tipo == "cliente" else "Proveedores seleccionados")),
                                                core.marca(cid)["nombre"], periodo, bloques, dict(pagado=T[2], entrega="Entrega de dinero" if tipo == "cliente" else "Pago a cuenta", abonar="abonar" if tipo == "cliente" else "pagar"),
                                                logo_b64=core.leer_config(cid, "fact_logo") or core.leer_config(cid, "marca_logo") or "", total_general=total if len(bloques) > 1 else None, formato=formato)
        return Response(pdf, mimetype="application/pdf", headers={"Content-Disposition": "inline; filename=estado_de_cuenta.pdf"})

    @app.route("/cuenta-corriente/exportar.csv")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def cuenta_corriente_csv():
        tipo = request.args.get("t") if request.args.get("t") in TIPOS else "cliente"
        with db() as con:
            filas = listar(con, tipo, "todos", "")
        sal = io.StringIO()
        w = csv.writer(sal, delimiter=";")
        w.writerow(["Estado", "Emisión", "Vencimiento", TIPOS[tipo][4], "N° de factura", "Total", "Pagado", "Saldo", "Atraso (días)", "Observaciones"])
        for f in filas:
            w.writerow([{"pagado": TIPOS[tipo][2], "vencido": "Vencido", "pendiente": TIPOS[tipo][1], "sinfacturar": "Sin facturar"}[f["estado"]], f["emision"], f["vence"], f["persona"], f["numero"] or ("SIN FACTURA" if f["sin_factura"] else ""),
                        str(f["total"]).replace(".", ","), str(f["pagado"]).replace(".", ","), str(f["saldo"]).replace(".", ","), f["atraso"], f["obs"] or ""])
        return Response("﻿" + sal.getvalue(), mimetype="text/csv", headers={"Content-Disposition": f"attachment; filename=cuenta_corriente_{tipo}.csv"})

    def cargos_de(con, did):
        return [dict(r) for r in con.execute("SELECT * FROM cc_cargos WHERE doc_id=? ORDER BY id", (did,))]

    def guardar_cargos(con, did, cargos):
        """Cargos extra del registro (instalación, flete…): cada uno con su importe y si se le muestra o no al cliente en el detalle. Devuelve un error o None."""
        nuevos = []
        for c in cargos[:30]:
            concepto = " ".join(U((c or {}).get("concepto")).split())[:80]
            try:
                monto = core.parse_monto((c or {}).get("monto"))
            except ValueError:
                monto = None
            if not concepto or not monto or monto <= 0:
                return "Cada cargo extra necesita un concepto y un importe mayor a cero."
            nuevos.append((did, concepto, monto, 1 if (c or {}).get("mostrar") else 0))
        con.execute("DELETE FROM cc_cargos WHERE doc_id=?", (did,))
        con.executemany("INSERT INTO cc_cargos (doc_id, concepto, monto, mostrar) VALUES (?,?,?,?)", nuevos)
        return None

    def items_de(con, did):
        return [dict(r) for r in con.execute("SELECT * FROM cc_items WHERE doc_id=? ORDER BY id", (did,))]

    @app.route("/api/cc/doc/<int:did>")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_doc(did):
        with db() as con:
            r = con.execute(SQL_DOCS + " WHERE d.id=?", (did,)).fetchone()
            if not r:
                return error("No existe el registro.", 404)
            pagos = [dict(p) for p in con.execute("SELECT * FROM cc_pagos WHERE doc_id=? ORDER BY fecha, id", (did,))]
            items = items_de(con, did)
            cargos = cargos_de(con, did)
            formas = []
            if "ventas" in g.modulos and r["tipo"] == "cliente":      # los cobros de clientes también van al Historial de cobros
                formas = [dict(id=f["id"], nombre=f["nombre"], cheque=bool(f["pide_cheque"])) for f in con.execute("SELECT id, nombre, pide_cheque FROM stock_formas_pago ORDER BY id")]
        d = enriquecer([r], core.ahora()[:10])[0]
        return jsonify(ok=True, doc=d, pagos=pagos, items=items, cargos=cargos, formas=formas)

    @app.route("/api/cc/productos")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_productos():
        if "stock" not in g.modulos:
            return jsonify(ok=True, items=[])
        sql = "SELECT p.*, u.abrev, u.decimales FROM stock_productos p JOIN stock_unidades u ON u.id=p.unidad_id WHERE p.activo=1"
        par = []
        for w in (request.args.get("q") or "").split()[:4]:
            sql += " AND (p.nombre LIKE ? OR IFNULL(p.codigo,'') LIKE ? OR p.id IN (SELECT producto_id FROM stock_barras WHERE codigo LIKE ?))"
            par += [f"%{w}%"] * 3
        with db() as con:
            items = [dict(id=r["id"], nombre=r["nombre"], codigo=r["codigo"], precio=r["precio"], stock=r["stock_actual"], abrev=r["abrev"], decimales=r["decimales"])
                     for r in con.execute(sql + " ORDER BY p.nombre COLLATE NOCASE LIMIT 30", par)]
        return jsonify(ok=True, items=items)

    def aplicar_items(con, did, items, tabla_prev):
        """Deja los productos del registro como en `items` (devuelve al stock los anteriores y descuenta los nuevos). Devuelve un error o None."""
        ahora = core.ahora()
        prev = {}
        for r in tabla_prev:
            if r["producto_id"]:
                prev[r["producto_id"]] = prev.get(r["producto_id"], 0) + r["cantidad"]
        nuevos, pedido = [], {}
        for it in items:
            p = con.execute("SELECT p.*, u.abrev, u.decimales FROM stock_productos p JOIN stock_unidades u ON u.id=p.unidad_id WHERE p.id=? AND p.activo=1", (it.get("producto_id"),)).fetchone()
            if not p:
                return "Uno de los productos ya no existe en Stock."
            try:
                cant = cant_o_error(it.get("cantidad"), p["decimales"])
                precio = core.parse_monto(it.get("precio")) if it.get("precio") not in (None, "") else p["precio"]
            except ValueError:
                return f"Revisá la cantidad o el precio de {p['nombre']}."
            if cant <= 0 or precio is None or precio < 0:
                return f"Revisá la cantidad o el precio de {p['nombre']}."
            pedido[p["id"]] = pedido.get(p["id"], 0) + cant
            nuevos.append((p, cant, precio))
        for pid_, cant in pedido.items():
            p = con.execute("SELECT nombre, stock_actual FROM stock_productos WHERE id=?", (pid_,)).fetchone()
            if cant > round(p["stock_actual"] + prev.get(pid_, 0), 6) + 1e-9:
                return f"Stock insuficiente de {p['nombre']}: hay {fmt_cant(p['stock_actual'] + prev.get(pid_, 0))}."
        for pid_, cant in prev.items():        # se devuelve lo anterior...
            p = con.execute("SELECT stock_actual FROM stock_productos WHERE id=?", (pid_,)).fetchone()
            if p:
                nuevo = round(p["stock_actual"] + cant, 6)
                con.execute("UPDATE stock_productos SET stock_actual=?, actualizado=? WHERE id=?", (nuevo, ahora, pid_))
                con.execute("INSERT INTO stock_movimientos (producto_id, fecha, tipo, cantidad, stock_resultante, motivo) VALUES (?,?,?,?,?,?)",
                            (pid_, ahora, "ingreso", cant, nuevo, "Cuenta corriente: producto quitado"))
        con.execute("DELETE FROM cc_items WHERE doc_id=?", (did,))
        for p, cant, precio in nuevos:         # ...y se descuenta lo nuevo
            act = con.execute("SELECT stock_actual FROM stock_productos WHERE id=?", (p["id"],)).fetchone()["stock_actual"]
            nuevo = round(act - cant, 6)
            con.execute("UPDATE stock_productos SET stock_actual=?, actualizado=? WHERE id=?", (nuevo, ahora, p["id"]))
            con.execute("INSERT INTO stock_movimientos (producto_id, fecha, tipo, cantidad, stock_resultante, motivo) VALUES (?,?,?,?,?,?)",
                        (p["id"], ahora, "egreso", -cant, nuevo, "Cuenta corriente: %s" % con.execute("SELECT persona FROM cc_docs WHERE id=?", (did,)).fetchone()["persona"]))
            con.execute("INSERT INTO cc_items (doc_id, producto_id, nombre, cantidad, precio, abrev) VALUES (?,?,?,?,?,?)", (did, p["id"], p["nombre"], cant, precio, p["abrev"]))
        return None

    @app.route("/api/cc/doc", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_doc_guardar():
        d = request.get_json(force=True, silent=True) or {}
        tipo = d.get("tipo")
        persona = " ".join(U(d.get("persona")).split())
        emision = _fecha_ok(d.get("emision"))
        sin_factura = 1 if d.get("sin_factura") else 0
        numero = None if sin_factura else (" ".join(U(d.get("numero")).split())[:40] or None)
        obs = U(d.get("obs"))[:500] or None
        if tipo not in TIPOS:
            return error("Tipo inválido.")
        if not persona:
            return error(f"Escribí el nombre del {TIPOS[tipo][4].lower()}.")
        if not emision:
            return error("Completá la fecha.")
        total, vence = 0.0, ""
        if numero or sin_factura:      # con número de factura (o tildado «sin factura»), el importe y el vencimiento son obligatorios
            try:
                total = core.parse_monto(d.get("total"))
            except ValueError:
                total = None
            if not total or total <= 0:
                return error("Con número de factura (o «sin factura»), el importe total es obligatorio.")
            vence = _fecha_ok(d.get("vence"))
            if not vence:
                return error("Completá el vencimiento.")
            if vence < emision:
                return error("El vencimiento no puede ser anterior a la emisión.")
        elif not obs and not d.get("items"):
            return error("Anotá en observaciones qué retiró o qué servicio se le hizo, o cargá el número de factura.")
        items = d.get("items") if "stock" in g.modulos and isinstance(d.get("items"), list) else None
        cargos = d.get("cargos") if isinstance(d.get("cargos"), list) else None
        with db() as con:
            if d.get("id"):
                r = con.execute(SQL_DOCS + " WHERE d.id=?", (d.get("id"),)).fetchone()
                if not r:
                    return error("No existe el registro.", 404)
                if (numero or sin_factura) and total + 0.004 < r["pagado"]:
                    return error("El total no puede ser menor a lo ya pagado.")
                if not numero and not sin_factura and r["pagado"] > 0:
                    return error("Ya tiene pagos registrados: no se puede quitar el número de factura.")
                did = r["id"]
                con.execute("UPDATE cc_docs SET persona=?, emision=?, vence=?, numero=?, total=?, obs=?, sin_factura=? WHERE id=?", (persona, emision, vence, numero, total, obs, sin_factura, did))
                if items is not None:
                    e = aplicar_items(con, did, items, items_de(con, did))
                    if e:
                        con.rollback()
                        return error(e)
                if cargos is not None:
                    e = guardar_cargos(con, did, cargos)
                    if e:
                        con.rollback()
                        return error(e)
                ap = aplicar_creditos(con, tipo, persona) if (numero or sin_factura) else 0
                return jsonify(ok=True, id=did, aplicado=ap)
            m = 0
            if (numero or sin_factura) and d.get("pagado_inicial") not in (None, ""):
                try:
                    m = core.parse_monto(d.get("pagado_inicial")) or 0
                except ValueError:
                    return error("El importe ya cobrado/pagado no es válido.")
                if m > total + 0.004:
                    return error("Lo ya cobrado/pagado no puede superar el total.")
            did = con.execute("INSERT INTO cc_docs (tipo, persona, emision, vence, numero, total, obs, creado, sin_factura) VALUES (?,?,?,?,?,?,?,?,?)",
                              (tipo, persona, emision, vence, numero, total, obs, core.ahora(), sin_factura)).lastrowid
            if items:
                e = aplicar_items(con, did, items, [])
                if e:
                    con.rollback()
                    return error(e)
            if cargos:
                e = guardar_cargos(con, did, cargos)
                if e:
                    con.rollback()
                    return error(e)
            if m > 0:
                con.execute("INSERT INTO cc_pagos (doc_id, fecha, monto, nota) VALUES (?,?,?,?)", (did, emision, m, "Entrega inicial"))
            ap = aplicar_creditos(con, tipo, persona) if (numero or sin_factura) else 0
        return jsonify(ok=True, id=did, aplicado=ap)

    def saldo_persona(con, tipo, persona):
        docs = enriquecer(con.execute(SQL_DOCS + " WHERE d.tipo=? AND lower(d.persona)=lower(?)", (tipo, persona)).fetchall(), core.ahora()[:10])
        a_favor = con.execute("SELECT IFNULL(SUM(restante),0) FROM cc_entregas WHERE tipo=? AND lower(persona)=lower(?)", (tipo, persona)).fetchone()[0]
        return round(sum(d["saldo"] for d in docs), 2), round(a_favor, 2), sum(1 for d in docs if d["estado"] == "sinfacturar")

    @app.route("/api/cc/persona")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_persona():
        tipo = request.args.get("tipo")
        nombre = " ".join(U(request.args.get("nombre")).split())
        if tipo not in TIPOS:
            return error("Tipo inválido.")
        with db() as con:
            saldo, a_favor, sin_fact = saldo_persona(con, tipo, nombre)
            formas = []
            if "ventas" in g.modulos and tipo == "cliente":
                formas = [dict(id=f["id"], nombre=f["nombre"], cheque=bool(f["pide_cheque"])) for f in con.execute("SELECT id, nombre, pide_cheque FROM stock_formas_pago ORDER BY id")]
        return jsonify(ok=True, saldo=saldo, a_favor=a_favor, sin_facturar=sin_fact, formas=formas)

    @app.route("/cuenta-corriente/facturar/<int:did>")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    @modulo_requerido("facturacion")
    def cc_facturar(did):
        """Botón «Facturar»: lleva directo a armar la factura del cliente de este registro."""
        with db() as con:
            r = con.execute("SELECT tipo, persona FROM cc_docs WHERE id=?", (did,)).fetchone()
            cli = None
            if r and r["tipo"] == "cliente":
                nombre = r["persona"].strip().lower()
                for c in con.execute("SELECT * FROM clientes"):
                    if nombre in (core.nombre_natural(c).lower(), " ".join(((c["nombre"] or ""), (c["apellido"] or ""))).strip().lower(), (c["razon_social"] or "").strip().lower()):
                        cli = c
                        break
        if not cli:
            flash("No encontré a ese cliente en Clientes: cargalo ahí para poder facturarle.", "error")
            return redirect(url_for("cuenta_corriente"))
        return redirect(url_for("factura_nueva", cliente=cli["id"]))

    @app.route("/api/cc/aviso")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_aviso():
        """Texto de WhatsApp para avisarle a un cliente su deuda pendiente."""
        nombre = " ".join(U(request.args.get("nombre")).split())
        with db() as con:
            docs = [d for d in enriquecer(con.execute(SQL_DOCS + " WHERE d.tipo='cliente' AND lower(d.persona)=lower(?) ORDER BY d.emision, d.id", (nombre,)).fetchall(), core.ahora()[:10])
                    if d["saldo"] > 0]
            cargos_vis = {}
            for c in con.execute("SELECT * FROM cc_cargos WHERE mostrar=1 AND doc_id IN (%s) ORDER BY id" % (",".join(str(int(x["id"])) for x in docs) or "0")):
                cargos_vis.setdefault(c["doc_id"], []).append(c)
            cli = None
            for r in con.execute("SELECT * FROM clientes"):
                if nombre.lower() in (core.nombre_natural(r).lower(), " ".join(((r["nombre"] or ""), (r["apellido"] or ""))).strip().lower(), (r["razon_social"] or "").strip().lower()):
                    cli = r
                    break
        total = round(sum(d["saldo"] for d in docs), 2)
        if total <= 0:
            return error("Esta persona no tiene deuda pendiente.")
        if cli:
            rs = (cli["razon_social"] or "").strip()
            saludo = rs.title() if rs else (cli["nombre"] or "").strip().title()
        else:
            saludo = nombre.title()
        txt = f"Hola {saludo}, a la fecha se registra una deuda de {core.fmt_monto(total)}. Esperamos su respuesta."
        con_fact = [d for d in docs if d["numero"]]
        if con_fact:
            lineas = []
            for d in con_fact:
                venc = f", vence el {core.fmt_fecha(d['vence'])}" if d["vence"] else ""
                lineas.append(f"• Factura {d['numero']} del {core.fmt_fecha(d['emision'])}{venc}: {core.fmt_monto(d['saldo'])}")
                for c in cargos_vis.get(d["id"], []):      # cargos extra que se le muestran al cliente
                    lineas.append(f"   – {c['concepto'].capitalize()}: {core.fmt_monto(c['monto'])}")
            otros = round(sum(d["saldo"] for d in docs if not d["numero"]), 2)
            if otros > 0:
                lineas.append(f"• Otros retiros sin factura: {core.fmt_monto(otros)}")
            txt += "\n\nDetalle:\n" + "\n".join(lineas)
        return jsonify(ok=True, texto=txt, wa=core.telefono_whatsapp(cli["telefono"]) if cli else None, total=total)

    @app.route("/api/cc/entrega", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_entrega():
        d = request.get_json(force=True, silent=True) or {}
        tipo = d.get("tipo")
        persona = " ".join(U(d.get("persona")).split())
        fecha = _fecha_ok(d.get("fecha")) or core.ahora()[:10]
        if tipo not in TIPOS:
            return error("Tipo inválido.")
        if not persona:
            return error(f"Escribí el nombre del {TIPOS[tipo][4].lower()}.")
        try:
            m = core.parse_monto(d.get("monto"))
        except ValueError:
            m = None
        if not m or m <= 0:
            return error("Escribí el importe de la entrega.")
        with db() as con:
            forma = cheque = None
            if "ventas" in g.modulos and tipo == "cliente":
                forma = con.execute("SELECT * FROM stock_formas_pago WHERE id=?", (d.get("forma_id"),)).fetchone()
                if not forma:
                    return error("Elegí la forma de pago.")
                if forma["pide_cheque"]:
                    cheque, msg = ventas.validar_cheque(d.get("cheque"))
                    if msg:
                        return error(msg)
            m2, forma2, cheque2, msg = ventas.leer_extra(con, d, forma) if forma else (None, None, None, None)
            if msg:
                return error(msg)
            if forma2:      # dos formas de pago: se registran como dos entregas, cada una con su modo de ingreso
                m = round(m, 2)
                eid2 = con.execute("INSERT INTO cc_entregas (tipo, persona, fecha, monto, restante, nota, creado, forma, forma_id) VALUES (?,?,?,?,?,?,?,?,?)",
                                   (tipo, persona, fecha, m2, m2, U(d.get("nota"))[:200] or None, core.ahora(), forma2["nombre"], forma2["id"])).lastrowid
                cobro2_id = con.execute("INSERT INTO cobros (fecha, orden_id, monto, forma_id, forma, nota, cc_entrega_id) VALUES (?,?,?,?,?,?,?)",
                                        (fecha + core.ahora()[10:], None, m2, forma2["id"], forma2["nombre"], persona, eid2)).lastrowid
                if cheque2:
                    ventas.guardar_cheque(con, cheque2, forma2["nombre"], m2, "cuenta corriente", cobro_id=cobro2_id)
            eid = con.execute("INSERT INTO cc_entregas (tipo, persona, fecha, monto, restante, nota, creado, forma, forma_id) VALUES (?,?,?,?,?,?,?,?,?)",
                              (tipo, persona, fecha, m, m, U(d.get("nota"))[:200] or None, core.ahora(), forma["nombre"] if forma else None, forma["id"] if forma else None)).lastrowid
            if forma:      # la plata entró: va al Historial de cobros
                cobro_id = con.execute("INSERT INTO cobros (fecha, orden_id, monto, forma_id, forma, nota, cc_entrega_id) VALUES (?,?,?,?,?,?,?)",
                                       (fecha + core.ahora()[10:], None, m, forma["id"], forma["nombre"], persona, eid)).lastrowid
                if cheque:
                    ventas.guardar_cheque(con, cheque, forma["nombre"], m, "cuenta corriente", cobro_id=cobro_id)
            aplicado = aplicar_creditos(con, tipo, persona)
            saldo, a_favor, sin_fact = saldo_persona(con, tipo, persona)
        return jsonify(ok=True, aplicado=round(aplicado, 2), diferencia=saldo, a_favor=a_favor, sin_facturar=sin_fact)

    @app.route("/api/cc/entrega/<int:eid>")
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_entrega_ver(eid):
        with db() as con:
            e = con.execute("SELECT * FROM cc_entregas WHERE id=?", (eid,)).fetchone()
            if not e:
                return error("No existe la entrega.", 404)
            cob = con.execute("SELECT id FROM cobros WHERE cc_entrega_id=?", (eid,)).fetchone() if "ventas" in g.modulos else None
            ch = con.execute("SELECT * FROM cheques WHERE cobro_id=?", (cob["id"],)).fetchone() if cob else None
            formas = []
            if "ventas" in g.modulos and e["tipo"] == "cliente":
                formas = [dict(id=f["id"], nombre=f["nombre"], cheque=bool(f["pide_cheque"])) for f in con.execute("SELECT id, nombre, pide_cheque FROM stock_formas_pago ORDER BY id")]
        return jsonify(ok=True, entrega=dict(e), cheque=dict(ch) if ch else None, formas=formas)

    @app.route("/api/cc/entrega/<int:eid>/editar", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_entrega_editar(eid):
        d = request.get_json(force=True, silent=True) or {}
        r = sin_codigo(d, "Modificar una entrega requiere el código de validación.")
        if r:
            return r
        fecha = _fecha_ok(d.get("fecha")) or core.ahora()[:10]
        try:
            m = core.parse_monto(d.get("monto"))
        except ValueError:
            m = None
        if not m or m <= 0:
            return error("Escribí el importe de la entrega.")
        with db() as con:
            e = con.execute("SELECT * FROM cc_entregas WHERE id=?", (eid,)).fetchone()
            if not e:
                return error("No existe la entrega.", 404)
            forma = cheque = None
            if "ventas" in g.modulos and e["tipo"] == "cliente":
                forma = con.execute("SELECT * FROM stock_formas_pago WHERE id=?", (d.get("forma_id"),)).fetchone()
                if not forma:
                    return error("Elegí la forma de pago.")
                if forma["pide_cheque"]:
                    cheque, msg = ventas.validar_cheque(d.get("cheque"))
                    if msg:
                        return error(msg)
            con.execute("DELETE FROM cc_pagos WHERE entrega_id=?", (eid,))      # se vuelve a repartir entre las facturas con deuda
            con.execute("UPDATE cc_entregas SET fecha=?, monto=?, restante=?, nota=?, forma=?, forma_id=? WHERE id=?",
                        (fecha, m, m, U(d.get("nota"))[:200] or None, forma["nombre"] if forma else e["forma"], forma["id"] if forma else e["forma_id"], eid))
            if forma:
                cob = con.execute("SELECT id FROM cobros WHERE cc_entrega_id=?", (eid,)).fetchone()
                hora = core.ahora()[10:]
                if cob:
                    con.execute("DELETE FROM cheques WHERE cobro_id=?", (cob["id"],))
                    con.execute("UPDATE cobros SET fecha=?, monto=?, forma_id=?, forma=? WHERE id=?", (fecha + hora, m, forma["id"], forma["nombre"], cob["id"]))
                    cid_ = cob["id"]
                else:
                    cid_ = con.execute("INSERT INTO cobros (fecha, orden_id, monto, forma_id, forma, nota, cc_entrega_id) VALUES (?,?,?,?,?,?,?)",
                                       (fecha + hora, None, m, forma["id"], forma["nombre"], e["persona"], eid)).lastrowid
                if cheque:
                    ventas.guardar_cheque(con, cheque, forma["nombre"], m, "cuenta corriente", cobro_id=cid_)
            aplicado = aplicar_creditos(con, e["tipo"], e["persona"])
            saldo, a_favor, sin_fact = saldo_persona(con, e["tipo"], e["persona"])
        return jsonify(ok=True, aplicado=round(aplicado, 2), diferencia=saldo, a_favor=a_favor)

    @app.route("/api/cc/entrega/<int:eid>/eliminar", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_entrega_eliminar(eid):
        d = request.get_json(force=True, silent=True) or {}
        r = sin_codigo(d, "Eliminar una entrega requiere el código de validación.")
        if r:
            return r
        with db() as con:
            e = con.execute("SELECT * FROM cc_entregas WHERE id=?", (eid,)).fetchone()
            if not e:
                return error("No existe la entrega.", 404)
            con.execute("DELETE FROM cc_pagos WHERE entrega_id=?", (eid,))
            _quitar_cobros(con, "cc_entrega_id=?", (eid,))
            con.execute("DELETE FROM cc_entregas WHERE id=?", (eid,))
            aplicar_creditos(con, e["tipo"], e["persona"])
        return jsonify(ok=True)

    @app.route("/api/cc/doc/<int:did>/pago", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_pago(did):
        d = request.get_json(force=True, silent=True) or {}
        fecha = _fecha_ok(d.get("fecha")) or core.ahora()[:10]
        try:
            m = core.parse_monto(d.get("monto"))
        except ValueError:
            m = None
        if not m or m <= 0:
            return error("Escribí el importe.")
        with db() as con:
            r = con.execute(SQL_DOCS + " WHERE d.id=?", (did,)).fetchone()
            if not r:
                return error("No existe el registro.", 404)
            if not (r["numero"] or r["sin_factura"]) or not (r["total"] or 0) > 0:
                return error("Primero cargá el número de factura (o tildá «sin factura») y el importe.")
            saldo = round(r["total"] - r["pagado"], 2)
            forma = cheque = None
            if "ventas" in g.modulos and r["tipo"] == "cliente":
                forma = con.execute("SELECT * FROM stock_formas_pago WHERE id=?", (d.get("forma_id"),)).fetchone()
                if not forma:
                    return error("Elegí la forma de pago.")
                if forma["pide_cheque"]:
                    cheque, msg = ventas.validar_cheque(d.get("cheque"))
                    if msg:
                        return error(msg)
            m2, forma2, cheque2, msg = ventas.leer_extra(con, d, forma) if forma else (None, None, None, None)
            if msg:
                return error(msg)
            nota = U(d.get("nota"))[:200] or None
            partes = [(forma, m, cheque)] + ([(forma2, m2, cheque2)] if forma2 else [])
            resto, excedente = max(saldo, 0), 0.0
            for fm, monto, ch in partes:
                pagar = round(min(monto, resto), 2)
                extra = round(monto - pagar, 2)
                resto = round(resto - pagar, 2)
                cobro_id = None
                if pagar > 0.004:
                    pid = con.execute("INSERT INTO cc_pagos (doc_id, fecha, monto, nota) VALUES (?,?,?,?)", (did, fecha, pagar, nota)).lastrowid
                    if fm:      # recién ahora, que el cobro se realizó, entra al Historial de cobros
                        cobro_id = con.execute("INSERT INTO cobros (fecha, orden_id, monto, forma_id, forma, nota, cc_pago_id) VALUES (?,?,?,?,?,?,?)",
                                               (fecha + core.ahora()[10:], None, pagar, fm["id"], fm["nombre"], r["persona"], pid)).lastrowid
                if extra > 0.004:      # pagó de más: la diferencia queda como entrega a favor de la persona
                    excedente += extra
                    eid = con.execute("INSERT INTO cc_entregas (tipo, persona, fecha, monto, restante, nota, creado, forma, forma_id) VALUES (?,?,?,?,?,?,?,?,?)",
                                      (r["tipo"], r["persona"], fecha, extra, extra, ("Excedente del pago · " + (r["numero"] or (r["obs"] or "")[:60])).strip(" ·"), core.ahora(),
                                       fm["nombre"] if fm else None, fm["id"] if fm else None)).lastrowid
                    if fm:
                        cid_e = con.execute("INSERT INTO cobros (fecha, orden_id, monto, forma_id, forma, nota, cc_entrega_id) VALUES (?,?,?,?,?,?,?)",
                                            (fecha + core.ahora()[10:], None, extra, fm["id"], fm["nombre"], r["persona"], eid)).lastrowid
                        cobro_id = cobro_id or cid_e
                if ch and fm and cobro_id:
                    ventas.guardar_cheque(con, ch, fm["nombre"], monto, "cuenta corriente", cobro_id=cobro_id)
            if excedente > 0.004:      # si la persona tiene otras deudas, el crédito se aplica solo; si no, queda a su favor
                aplicar_creditos(con, r["tipo"], r["persona"])
            a_favor = round(sum(e["restante"] for e in con.execute("SELECT restante FROM cc_entregas WHERE tipo=? AND lower(persona)=lower(?)", (r["tipo"], r["persona"]))), 2)
        return jsonify(ok=True, excedente=round(excedente, 2), a_favor=a_favor)

    @app.route("/api/cc/pago/<int:pid>/eliminar", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_pago_eliminar(pid):
        d = request.get_json(force=True, silent=True) or {}
        r = sin_codigo(d, "Eliminar un pago requiere el código de validación.")
        if r:
            return r
        with db() as con:
            _quitar_cobros(con, "cc_pago_id=?", (pid,))
            _liberar_entregas(con, "id=?", (pid,))
            con.execute("DELETE FROM cc_pagos WHERE id=?", (pid,))
        return jsonify(ok=True)

    @app.route("/api/cc/doc/<int:did>/eliminar", methods=["POST"])
    @login_requerido
    @modulo_requerido("cuentacorriente")
    def api_cc_doc_eliminar(did):
        d = request.get_json(force=True, silent=True) or {}
        r = sin_codigo(d, "Eliminar el registro requiere el código de validación.")
        if r:
            return r
        with db() as con:
            _quitar_cobros(con, "cc_pago_id IN (SELECT id FROM cc_pagos WHERE doc_id=?)", (did,))
            if "stock" in g.modulos:
                aplicar_items(con, did, [], items_de(con, did))
            _liberar_entregas(con, "doc_id=?", (did,))
            doc = con.execute("SELECT tipo, persona FROM cc_docs WHERE id=?", (did,)).fetchone()
            con.execute("DELETE FROM cc_pagos WHERE doc_id=?", (did,))
            con.execute("DELETE FROM cc_cargos WHERE doc_id=?", (did,))
            con.execute("DELETE FROM cc_docs WHERE id=?", (did,))
            if doc:
                aplicar_creditos(con, doc["tipo"], doc["persona"])
        return jsonify(ok=True)
