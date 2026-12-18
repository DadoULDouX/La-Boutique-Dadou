from __future__ import annotations

import json
import re
from contextlib import nullcontext
from datetime import date
from math import isfinite

from .database import db, money, next_code, now_iso, row_dict, safe_date


ITEM_SELECT = """
SELECT i.*, p.name AS product_name, p.category_id AS category_id,
       c.name AS category_name, c.color AS category_color,
       s.id AS sale_id, s.sale_price, s.platform, s.sale_date, s.transaction_ref,
       s.finalized_at, s.quantity AS sale_quantity, s.cost_basis, s.listing_id AS sale_listing_id,
       listing.id AS listing_id, listing.title AS listing_title,
       COALESCE(listing.listed_date,sl.listed_date) AS listing_date,
       COALESCE(listing.list_price,sl.list_price) AS listing_price,
       listing_members.item_count AS listing_item_count,
       listing_members.item_index AS listing_item_index,
       CASE WHEN s.id IS NULL THEN NULL ELSE ROUND(s.sale_price-s.cost_basis,2) END AS margin,
       CASE WHEN s.id IS NULL OR s.cost_basis=0 THEN NULL
            ELSE ROUND((s.sale_price-s.cost_basis)*100.0/s.cost_basis,1) END AS margin_rate,
       CASE WHEN s.id IS NULL THEN NULL ELSE (s.sale_date::date-COALESCE(sl.listed_date,i.listed_date)::date) END AS sale_days,
       ROUND(i.purchase_price*1.0/i.initial_quantity,2) AS unit_cost,
       COALESCE((SELECT SUM(sx.quantity) FROM sales sx WHERE sx.item_id=i.id AND sx.cancelled_at IS NULL AND sx.finalized_at IS NOT NULL),0) AS sold_quantity,
       COALESCE((SELECT SUM(sx.quantity) FROM sales sx WHERE sx.item_id=i.id AND sx.cancelled_at IS NULL AND sx.finalized_at IS NULL),0) AS pending_quantity,
       i.initial_quantity-COALESCE((SELECT SUM(sx.quantity) FROM sales sx WHERE sx.item_id=i.id AND sx.cancelled_at IS NULL),0) AS available_quantity,
       (SELECT COUNT(*) FROM sales sx WHERE sx.item_id=i.id AND sx.cancelled_at IS NULL AND sx.finalized_at IS NOT NULL) AS sale_count,
       CASE WHEN w.id IS NULL THEN 0 ELSE 1 END AS watched
FROM items i
JOIN products p ON p.id=i.product_id
LEFT JOIN categories c ON c.id=p.category_id
LEFT JOIN sales s ON s.id=(
    SELECT sx.id FROM sales sx WHERE sx.item_id=i.id AND sx.cancelled_at IS NULL
    ORDER BY CASE WHEN sx.finalized_at IS NULL THEN 0 ELSE 1 END, sx.id DESC LIMIT 1
)
LEFT JOIN sale_listings sl ON sl.id=s.listing_id
LEFT JOIN watchlist w ON w.product_id=p.id AND w.active=1
LEFT JOIN LATERAL (
    SELECT l.id,l.title,l.list_price,l.listed_date FROM sale_listing_items li JOIN sale_listings l ON l.id=li.listing_id
    WHERE li.item_id=i.id AND l.status IN ('active','pending') LIMIT 1
) listing ON TRUE
LEFT JOIN LATERAL (
    SELECT COUNT(*) AS item_count, COUNT(*) FILTER (WHERE li.item_id<i.id) AS item_index
    FROM sale_listing_items li WHERE li.listing_id=COALESCE(listing.id,s.listing_id)
) listing_members ON TRUE
"""


def get_categories():
    with db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM categories ORDER BY name")]


def add_category(payload):
    name = str(payload.get("name", "")).strip()
    color = str(payload.get("color", "#B7793E"))
    if not name:
        raise ValueError("Le nom de la catégorie est obligatoire.")
    with db() as conn:
        row = conn.execute(
            "INSERT INTO categories(name,color,created_at) VALUES(?,?,?) RETURNING id",
            (name, color, now_iso()),
        ).fetchone()
        return row_dict(conn.execute("SELECT * FROM categories WHERE id=?", (row[0],)).fetchone())


def _get_or_create_product(conn, name, category_id):
    name = name.strip()
    row = conn.execute(
        "SELECT id FROM products WHERE name=? AND category_id IS NOT DISTINCT FROM ?", (name, category_id)
    ).fetchone()
    if row:
        return row["id"]
    return conn.execute(
        "INSERT INTO products(name,category_id,created_at) VALUES(?,?,?) RETURNING id",
        (name, category_id, now_iso()),
    ).fetchone()[0]


def normalize_barcode(value):
    code = re.sub(r"[\s-]+", "", str(value or "")).upper()
    if code and not re.fullmatch(r"[A-Z0-9]{1,64}", code):
        raise ValueError("Le code-barres doit contenir au plus 64 lettres ou chiffres.")
    return code or None


def list_items(search="", status="", category="", barcode=None):
    clauses = ["i.archived=0"]
    args = []
    if search:
        clauses.append("(i.designation ILIKE ? OR i.serial_number ILIKE ? OR i.notes ILIKE ? OR i.code ILIKE ? OR p.name ILIKE ? OR COALESCE(s.transaction_ref,'') ILIKE ? OR i.barcode ILIKE ?)")
        term = f"%{search.strip()}%"
        args.extend([term] * 7)
    if barcode is not None:
        clauses.append("i.barcode IS NOT NULL AND i.barcode=ANY(?)")
        code = normalize_barcode(barcode)
        # UPC-A et EAN-13 avec un zéro initial représentent le même GTIN.
        codes = [code] if code else []
        if code and code.isdigit():
            if len(code) == 12:
                codes.append("0" + code)
            elif len(code) == 13 and code.startswith("0"):
                codes.append(code[1:])
        args.append(codes)
    if status == "vente_en_cours":
        clauses.append("s.id IS NOT NULL AND s.finalized_at IS NULL")
    elif status == "vente_finalisee":
        clauses.append("i.status='vendu' AND s.finalized_at IS NOT NULL")
    elif status == "listed":
        clauses.append("""(listing.id IS NOT NULL OR (i.legacy_published AND i.status='en_vente'))
                          AND (s.id IS NULL OR s.finalized_at IS NOT NULL)""")
    elif status == "to_list":
        clauses.append("""i.show_in_listing_queue AND i.inventory_mode='single' AND i.status='en_vente'
                          AND listing.id IS NULL AND NOT i.legacy_published AND s.id IS NULL""")
    elif status in {"legacy_published", "available"}:
        clauses.append("i.status='en_vente' AND listing.id IS NULL AND (s.id IS NULL OR s.finalized_at IS NOT NULL)")
        if status == "legacy_published":
            clauses.append("""i.legacy_published AND i.initial_quantity > COALESCE((
                              SELECT SUM(v.quantity) FROM sales v WHERE v.item_id=i.id AND v.cancelled_at IS NULL),0)""")
    elif status == "en_vente":
        clauses.append("i.status='en_vente' AND listing.id IS NULL AND NOT i.legacy_published")
    elif status:
        clauses.append("i.status=?")
        args.append(status)
    if category:
        clauses.append("c.id=?")
        args.append(category)
    sql = ITEM_SELECT + " WHERE " + " AND ".join(clauses) + " ORDER BY i.updated_at DESC"
    with db() as conn:
        return [dict(r) for r in conn.execute(sql, args)]


def get_item(item_id, *, connection=None):
    with (db() if connection is None else nullcontext(connection)) as conn:
        row = conn.execute(ITEM_SELECT + " WHERE i.id=?", (item_id,)).fetchone()
        if not row:
            raise KeyError("Article introuvable.")
        return dict(row)


def get_item_by_code(code):
    normalized = str(code).strip().upper()
    with db() as conn:
        row = conn.execute(ITEM_SELECT + " WHERE UPPER(i.code)=? AND i.archived=0", (normalized,)).fetchone()
        if not row:
            raise KeyError("Article introuvable.")
        return dict(row)


def list_item_sales(item_id):
    with db() as conn:
        if not conn.execute("SELECT 1 FROM items WHERE id=?", (item_id,)).fetchone():
            raise KeyError("Article introuvable.")
        rows = conn.execute(
            """SELECT id,sale_price,platform,sale_date,transaction_ref,quantity,cost_basis,
               ROUND(sale_price-cost_basis,2) margin,finalized_at,cancelled_at,created_at
               FROM sales WHERE item_id=? ORDER BY sale_date DESC,id DESC""", (item_id,)
        ).fetchall()
    return [dict(row) for row in rows]


def save_item(payload, item_id=None, *, connection=None):
    designation = str(payload.get("designation", "")).strip()
    if not designation:
        raise ValueError("La désignation est obligatoire.")
    product_name = str(payload.get("product_name") or designation).strip()
    category_id = payload.get("category_id") or None
    purchase_date = safe_date(str(payload.get("purchase_date", "")), "achat")
    listed_date = safe_date(str(payload.get("listed_date") or purchase_date), "mise en ligne")
    purchase_price = money(payload.get("purchase_price"), "prix d’achat")
    list_price = money(payload.get("list_price") or 0, "prix affiché")
    serial = str(payload.get("serial_number", "")).strip()
    barcode = normalize_barcode(payload.get("barcode"))
    notes = str(payload.get("notes", "")).strip()
    status = str(payload.get("status") or "")
    inventory_mode = str(payload.get("inventory_mode") or "single")
    if inventory_mode not in {"single", "quantity"}:
        raise ValueError("Le type de stock est invalide.")
    try:
        initial_quantity = int(payload.get("initial_quantity") or 1)
    except Exception as exc:
        raise ValueError("La quantité initiale est invalide.") from exc
    if initial_quantity < 1:
        raise ValueError("La quantité initiale doit être supérieure à zéro.")
    if inventory_mode == "single":
        initial_quantity = 1
    with (db() if connection is None else nullcontext(connection)) as conn:
        if not item_id:
            code = next_code(conn)
        product_id = _get_or_create_product(conn, product_name, category_id)
        stamp = now_iso()
        if item_id:
            found = _lock_item(conn, item_id)
            if not status:
                status = found["status"]
            if status not in {"en_vente", "reserve", "vendu", "retire"}:
                status = found["status"]
            if status != found["status"]:
                _ensure_unlisted(conn, item_id)
            inventory_mode = found["inventory_mode"]
            initial_quantity = found["initial_quantity"]
            conn.execute(
                """UPDATE items SET product_id=?,designation=?,serial_number=?,barcode=?,purchase_price=?,
                   list_price=?,purchase_date=?,listed_date=?,notes=?,status=?,updated_at=? WHERE id=?""",
                (product_id, designation, serial, barcode if "barcode" in payload else found["barcode"],
                 purchase_price, list_price, purchase_date,
                 listed_date, notes, status, stamp, item_id),
            )
        else:
            status = "en_vente"
            row = conn.execute(
                """INSERT INTO items(code,product_id,designation,serial_number,barcode,purchase_price,
                   list_price,purchase_date,listed_date,status,notes,inventory_mode,initial_quantity,created_at,updated_at,
                   show_in_listing_queue)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""",
                (code, product_id, designation, serial, barcode, purchase_price, list_price,
                 purchase_date, listed_date, "en_vente", notes, inventory_mode, initial_quantity, stamp, stamp,
                 inventory_mode == "single"),
            )
            item_id = row.fetchone()[0]
            conn.execute(
                "INSERT INTO activity_log(kind,label,item_id,amount,occurred_on,created_at) VALUES(?,?,?,?,?,?)",
                ("achat", f"Achat · {designation}", item_id, purchase_price, purchase_date, stamp),
            )
        return get_item(item_id, connection=conn)


def create_batch(payload):
    entries = payload.get("items") or []
    if not isinstance(entries, list) or not entries:
        raise ValueError("Ajoutez au moins un article au lot.")
    total_price = money(payload.get("total_price"), "prix global du lot")
    purchase_date = safe_date(str(payload.get("purchase_date", "")), "achat")
    listed_date = safe_date(str(payload.get("listed_date", "")), "mise en ligne")
    name = str(payload.get("name") or f"Lot du {purchase_date}").strip()
    cents = int(round(total_price * 100))
    base, remainder = divmod(cents, len(entries))
    created_ids = []
    with db() as conn:
        stamp = now_iso()
        batch_id = conn.execute(
            "INSERT INTO purchase_batches(name,total_price,item_count,purchase_date,created_at) VALUES(?,?,?,?,?) RETURNING id",
            (name, total_price, len(entries), purchase_date, stamp),
        ).fetchone()[0]
        for index, entry in enumerate(entries):
            designation = str(entry.get("designation", "")).strip()
            if not designation:
                raise ValueError(f"La désignation de l’article {index + 1} est obligatoire.")
            category_id = entry.get("category_id") or payload.get("category_id") or None
            if not category_id:
                raise ValueError(f"La catégorie de l’article {index + 1} est obligatoire.")
            allocated = (base + (1 if index < remainder else 0)) / 100
            list_price = money(entry.get("list_price") or 0, "prix affiché")
            code = next_code(conn)
            product_id = _get_or_create_product(conn, designation, category_id)
            item_id = conn.execute(
                """INSERT INTO items(code,product_id,batch_id,designation,serial_number,purchase_price,
                   list_price,purchase_date,listed_date,status,notes,inventory_mode,initial_quantity,created_at,updated_at,
                   show_in_listing_queue)
                   VALUES(?,?,?,?,?,?,?,?,?,'en_vente',?,'single',1,?,?,true) RETURNING id""",
                (code, product_id, batch_id, designation, str(entry.get("serial_number", "")).strip(),
                 allocated, list_price, purchase_date, listed_date, str(entry.get("notes", "")).strip(), stamp, stamp),
            ).fetchone()[0]
            created_ids.append(item_id)
            conn.execute(
                "INSERT INTO activity_log(kind,label,item_id,amount,occurred_on,created_at) VALUES(?,?,?,?,?,?)",
                ("achat", f"Achat lot · {designation}", item_id, allocated, purchase_date, stamp),
            )
    return {"batch_id": batch_id, "item_count": len(created_ids), "total_price": total_price,
            "items": [get_item(item_id) for item_id in created_ids]}


def change_status(item_id, status):
    if status not in {"en_vente", "reserve", "retire"}:
        raise ValueError("Ce changement de statut n’est pas autorisé.")
    with db() as conn:
        _lock_item(conn, item_id)
        _ensure_unlisted(conn, item_id)
        conn.execute("UPDATE items SET status=?,updated_at=? WHERE id=?", (status, now_iso(), item_id))
    return get_item(item_id)


def _sale_details(payload):
    price = money(payload.get("sale_price"), "prix de vente")
    platform = str(payload.get("platform", ""))
    if platform not in {"Vinted", "Leboncoin", "eBay", "Autre"}:
        raise ValueError("Veuillez sélectionner une plateforme.")
    sale_date = safe_date(str(payload.get("sale_date", "")), "vente")
    ref = str(payload.get("transaction_ref", "")).strip()
    return price, platform, sale_date, ref


def _lock_item(conn, item_id):
    item = conn.execute("SELECT * FROM items WHERE id=? FOR UPDATE", (item_id,)).fetchone()
    if not item or item["archived"]:
        raise KeyError("Article introuvable.")
    return item


def _ensure_unlisted(conn, item_id):
    linked = conn.execute(
        """SELECT 1 FROM sale_listing_items li JOIN sale_listings l ON l.id=li.listing_id
           WHERE li.item_id=? AND l.status IN ('active','pending')""",
        (item_id,),
    ).fetchone()
    if linked:
        raise ValueError("Gérez cet article depuis son annonce dans « En vente ».")


def sell_item(item_id, payload):
    price, platform, sale_date, ref = _sale_details(payload)
    try:
        quantity = int(payload.get("quantity") or 1)
    except Exception as exc:
        raise ValueError("La quantité vendue est invalide.") from exc
    if quantity < 1:
        raise ValueError("La quantité vendue doit être supérieure à zéro.")
    with db() as conn:
        item = _lock_item(conn, item_id)
        _ensure_unlisted(conn, item_id)
        if conn.execute(
            "SELECT 1 FROM sales WHERE item_id=? AND cancelled_at IS NULL AND finalized_at IS NULL", (item_id,)
        ).fetchone():
            raise ValueError("Cet article possède déjà une vente en cours.")
        reserved = conn.execute(
            "SELECT COALESCE(SUM(quantity),0),COALESCE(SUM(cost_basis),0) FROM sales WHERE item_id=? AND cancelled_at IS NULL",
            (item_id,),
        ).fetchone()
        available = item["initial_quantity"] - reserved[0]
        if item["inventory_mode"] == "single":
            quantity = 1
        if quantity > available:
            raise ValueError(f"Il ne reste que {available} unité(s) disponible(s).")
        if quantity == available:
            cost_basis = round(item["purchase_price"] - reserved[1], 2)
        else:
            cost_basis = round(item["purchase_price"] * quantity / item["initial_quantity"], 2)
        stamp = now_iso()
        conn.execute(
            """INSERT INTO sales(item_id,sale_price,platform,sale_date,transaction_ref,quantity,cost_basis,created_at)
               VALUES(?,?,?,?,?,?,?,?)""",
            (item_id, price, platform, sale_date, ref, quantity, cost_basis, stamp),
        )
        if item["inventory_mode"] == "single":
            conn.execute("UPDATE items SET status='vendu',updated_at=? WHERE id=?", (stamp, item_id))
        else:
            conn.execute("UPDATE items SET updated_at=? WHERE id=?", (stamp, item_id))
        qty_label = f" · {quantity} unité(s)" if item["inventory_mode"] == "quantity" else ""
        conn.execute(
            "INSERT INTO activity_log(kind,label,item_id,amount,occurred_on,created_at) VALUES(?,?,?,?,?,?)",
            ("vente_en_cours", f"Vente en cours {platform} · {item['designation']}{qty_label}", item_id, price, sale_date, stamp),
        )
    return get_item(item_id)


def finalize_sale(item_id):
    with db() as conn:
        _lock_item(conn, item_id)
        _ensure_unlisted(conn, item_id)
        sale = conn.execute(
            """SELECT s.id,s.sale_price,s.sale_date,s.platform,s.quantity,i.designation,
                      i.inventory_mode,i.initial_quantity
               FROM sales s JOIN items i ON i.id=s.item_id
               WHERE s.item_id=? AND s.cancelled_at IS NULL AND s.finalized_at IS NULL""", (item_id,)
        ).fetchone()
        if not sale:
            raise ValueError("Aucune vente en cours à finaliser.")
        stamp = now_iso()
        conn.execute("UPDATE sales SET finalized_at=? WHERE id=?", (stamp, sale["id"]))
        used = conn.execute(
            "SELECT COALESCE(SUM(quantity),0) FROM sales WHERE item_id=? AND cancelled_at IS NULL", (item_id,)
        ).fetchone()[0]
        new_status = "vendu" if used >= sale["initial_quantity"] else "en_vente"
        conn.execute("UPDATE items SET status=?,updated_at=? WHERE id=?", (new_status, stamp, item_id))
        qty_label = f" · {sale['quantity']} unité(s)" if sale["inventory_mode"] == "quantity" else ""
        conn.execute(
            "INSERT INTO activity_log(kind,label,item_id,amount,occurred_on,created_at) VALUES(?,?,?,?,?,?)",
            ("vente", f"Vente finalisée {sale['platform']} · {sale['designation']}{qty_label}",
             item_id, sale["sale_price"], sale["sale_date"], stamp),
        )
    return get_item(item_id)


def cancel_sale(item_id):
    with db() as conn:
        _lock_item(conn, item_id)
        _ensure_unlisted(conn, item_id)
        sale = conn.execute(
            "SELECT id FROM sales WHERE item_id=? AND cancelled_at IS NULL AND finalized_at IS NULL", (item_id,)
        ).fetchone()
        if not sale:
            raise ValueError("Aucune vente active à annuler.")
        stamp = now_iso()
        conn.execute("UPDATE sales SET cancelled_at=? WHERE id=?", (stamp, sale["id"]))
        conn.execute("UPDATE items SET status='en_vente',updated_at=? WHERE id=?", (stamp, item_id))
    return get_item(item_id)


def archive_item(item_id):
    with db() as conn:
        conn.execute("SELECT id FROM items WHERE id=? FOR UPDATE", (item_id,))
        _ensure_unlisted(conn, item_id)
        if conn.execute(
            "SELECT 1 FROM sales WHERE item_id=? AND listing_id IS NOT NULL AND finalized_at IS NOT NULL",
            (item_id,),
        ).fetchone():
            raise ValueError("Cet article fait partie d’une annonce vendue conservée dans la comptabilité.")
        conn.execute("UPDATE items SET archived=1,updated_at=? WHERE id=?", (now_iso(), item_id))


def withdraw_legacy_publication(item_id):
    with db() as conn:
        _lock_item(conn, item_id)
        _ensure_unlisted(conn, item_id)
        conn.execute("UPDATE items SET legacy_published=false,updated_at=? WHERE id=? AND legacy_published",
                     (now_iso(), item_id))
    return {"ok": True}


def list_sale_listings():
    with db() as conn:
        return [dict(row) for row in conn.execute(
            """SELECT l.*,json_agg(json_build_object('id',i.id,'code',i.code,'designation',i.designation)
                   ORDER BY i.designation,i.id) AS items,
                   SUM(s.sale_price) AS sale_price, MAX(s.platform) AS sale_platform,
                   SUM(i.purchase_price) AS purchase_cost,
                   MAX(s.sale_group_id) AS sale_group_id, MAX(g.title) AS sale_group_title
               FROM sale_listings l JOIN sale_listing_items li ON li.listing_id=l.id
               JOIN items i ON i.id=li.item_id
               LEFT JOIN sales s ON s.item_id=i.id AND s.listing_id=l.id AND s.cancelled_at IS NULL
               LEFT JOIN sale_groups g ON g.id=s.sale_group_id
               WHERE l.status<>'withdrawn' GROUP BY l.id ORDER BY l.listed_date DESC,l.id DESC"""
        )]


def create_sale_listing(payload):
    title = str(payload.get("title") or "").strip()
    if not title:
        raise ValueError("Le titre de l’annonce est obligatoire.")
    item_ids = payload.get("item_ids")
    if (not isinstance(item_ids, list) or not item_ids
            or any(type(item_id) is not int or item_id < 1 for item_id in item_ids)
            or len(set(item_ids)) != len(item_ids)):
        raise ValueError("Sélectionnez un ou plusieurs articles distincts du stock.")
    price = money(payload.get("list_price"), "prix affiché")
    listed_date = safe_date(payload.get("listed_date"), "mise en ligne")
    if not isfinite(price):
        raise ValueError("Le prix affiché est invalide.")
    with db() as conn:
        for item_id in sorted(item_ids):
            item = _lock_item(conn, item_id)
            _ensure_unlisted(conn, item_id)
            sold = conn.execute("SELECT 1 FROM sales WHERE item_id=? AND cancelled_at IS NULL", (item_id,)).fetchone()
            if item["inventory_mode"] != "single" or item["status"] != "en_vente" or sold:
                raise ValueError(f"« {item['designation']} » n’est plus disponible pour cette annonce.")
        listing_id = conn.execute(
            "INSERT INTO sale_listings(title,list_price,listed_date) VALUES(?,?,?) RETURNING id",
            (title, price, listed_date),
        ).fetchone()[0]
        conn.executemany(
            "INSERT INTO sale_listing_items(listing_id,item_id) VALUES(?,?)",
            [(listing_id, item_id) for item_id in item_ids],
        )
    return {"id": listing_id}


def create_sale_group(payload):
    listing_ids = payload.get("listing_ids")
    if (not isinstance(listing_ids, list) or len(listing_ids) < 2
            or any(type(listing_id) is not int or listing_id < 1 for listing_id in listing_ids)
            or len(set(listing_ids)) != len(listing_ids)):
        raise ValueError("Sélectionnez au moins deux annonces distinctes.")
    with db() as conn:
        listings = conn.execute(
            "SELECT * FROM sale_listings WHERE id=ANY(?) ORDER BY id FOR UPDATE", (listing_ids,)
        ).fetchall()
        if len(listings) != len(listing_ids) or any(row["status"] != "active" for row in listings):
            raise ValueError("Une annonce sélectionnée n’est plus disponible. Actualisez la page.")
        title = " + ".join(row["title"] for row in listings)
        group_id = conn.execute("INSERT INTO sale_groups(title) VALUES(?) RETURNING id", (title,)).fetchone()[0]
        _apply_listing_sale(conn, listings, "sell", payload, group_id, title)
    return {"id": group_id}


def change_sale_group(group_id, action):
    if action not in {"cancel-sale", "finalize-sale"}:
        raise ValueError("Cette action n’est pas disponible pour la vente groupée.")
    with db() as conn:
        listings = conn.execute(
            """SELECT l.* FROM sale_listings l WHERE EXISTS (
               SELECT 1 FROM sales s WHERE s.listing_id=l.id AND s.sale_group_id=? AND s.cancelled_at IS NULL
               ) ORDER BY l.id FOR UPDATE""", (group_id,)
        ).fetchall()
        if not listings or any(row["status"] != "pending" for row in listings):
            raise ValueError("Cette vente groupée a changé de statut. Actualisez la page.")
        title = conn.execute("SELECT title FROM sale_groups WHERE id=?", (group_id,)).fetchone()[0]
        _apply_listing_sale(conn, listings, action, {}, group_id, title)
    return {"ok": True}


def change_sale_listing(listing_id, action, payload):
    transitions = {"withdraw": "active", "sell": "active", "cancel-sale": "pending", "finalize-sale": "pending"}
    if action not in transitions:
        raise ValueError("Cette action n’est pas disponible pour l’annonce.")
    with db() as conn:
        listing = conn.execute("SELECT * FROM sale_listings WHERE id=? FOR UPDATE", (listing_id,)).fetchone()
        if not listing or listing["status"] != transitions[action]:
            raise ValueError("Cette annonce a changé de statut. Actualisez la page.")
        if conn.execute(
            "SELECT 1 FROM sales WHERE listing_id=? AND sale_group_id IS NOT NULL AND cancelled_at IS NULL",
            (listing_id,),
        ).fetchone():
            raise ValueError("Gérez cette annonce depuis sa vente groupée.")
        if action == "withdraw":
            conn.execute("UPDATE sale_listings SET status='withdrawn' WHERE id=?", (listing_id,))
        else:
            _apply_listing_sale(conn, [listing], action, payload, None, listing["title"])
    return {"ok": True}


def _apply_listing_sale(conn, listings, action, payload, group_id, title):
    listing_ids = [listing["id"] for listing in listings]
    members = conn.execute(
        "SELECT item_id,listing_id FROM sale_listing_items WHERE listing_id=ANY(?) ORDER BY item_id", (listing_ids,)
    ).fetchall()
    item_ids = [member["item_id"] for member in members]
    if not item_ids or len(set(item_ids)) != len(item_ids):
        raise ValueError("La composition des annonces ne permet pas cette vente.")
    items = [_lock_item(conn, item_id) for item_id in item_ids]
    stamp = now_iso()
    if action == "sell":
        price, platform, sale_date, ref = _sale_details(payload)
        if not isfinite(price):
            raise ValueError("Le prix de vente est invalide.")
        if sale_date < max(listing["listed_date"] for listing in listings):
            raise ValueError("La date de vente doit suivre la mise en ligne de toutes les annonces.")
        quot, remainder = divmod(round(price * 100), len(items))
        conn.executemany(
            """INSERT INTO sales(item_id,sale_price,platform,sale_date,transaction_ref,quantity,
               cost_basis,created_at,listing_id,sale_group_id) VALUES(?,?,?,?,?,1,?,?,?,?)""",
            [(item["id"], (quot + (index < remainder)) / 100, platform, sale_date, ref,
              item["purchase_price"], stamp, member["listing_id"], group_id)
             for index, (item, member) in enumerate(zip(items, members))]
        )
    else:
        field = "finalized_at" if action == "finalize-sale" else "cancelled_at"
        updated = conn.execute(
            f"""UPDATE sales SET {field}=? WHERE listing_id=ANY(?) AND cancelled_at IS NULL
                AND finalized_at IS NULL AND sale_group_id IS NOT DISTINCT FROM ?""", (stamp, listing_ids, group_id)
        )
        if updated.rowcount != len(item_ids):
            raise ValueError("La vente a changé de statut. Actualisez la page.")
        if action == "finalize-sale":
            conn.execute("UPDATE items SET status='vendu',updated_at=? WHERE id=ANY(?)", (stamp, item_ids))
    if action in {"sell", "finalize-sale"}:
        sale = conn.execute(
            """SELECT SUM(sale_price) price,MIN(sale_date) date,MIN(platform) platform FROM sales
               WHERE listing_id=ANY(?) AND cancelled_at IS NULL AND sale_group_id IS NOT DISTINCT FROM ?""",
            (listing_ids, group_id),
        ).fetchone()
        kind = "vente" if action == "finalize-sale" else "vente_en_cours"
        label = "Vente finalisée" if action == "finalize-sale" else "Vente en cours"
        conn.execute(
            "INSERT INTO activity_log(kind,label,item_id,amount,occurred_on,created_at) VALUES(?,?,?,?,?,?)",
            (kind, f"{label} {sale['platform']} · {title}", item_ids[0], sale["price"], sale["date"], stamp),
        )
    target = {"sell": "pending", "finalize-sale": "sold", "cancel-sale": "active"}[action]
    conn.execute("UPDATE sale_listings SET status=? WHERE id=ANY(?)", (target, listing_ids))


def dashboard(year=None, month=None):
    year = int(year or date.today().year)
    month = int(month or date.today().month)
    month_prefix = f"{year:04d}-{month:02d}"
    year_prefix = f"{year:04d}"
    with db() as conn:
        def period_metrics(prefix):
            purchases = conn.execute(
                """SELECT COALESCE(SUM(purchase_price),0),
                   COUNT(DISTINCT CASE WHEN batch_id IS NULL THEN 'I'||id ELSE 'B'||batch_id END)
                   FROM items WHERE archived=0 AND purchase_date LIKE ?""",
                (prefix + "%",),
            ).fetchone()
            sales = conn.execute(
                """SELECT COALESCE(SUM(s.sale_price),0), COALESCE(SUM(s.cost_basis),0), COALESCE(SUM(s.quantity),0)
                   FROM sales s JOIN items i ON i.id=s.item_id
                   WHERE s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL AND i.archived=0 AND s.sale_date LIKE ?""",
                (prefix + "%",),
            ).fetchone()
            return {
                "spent": round(purchases[0], 2), "purchased_count": purchases[1],
                "revenue": round(sales[0], 2), "sold_cost": round(sales[1], 2),
                "margin": round(sales[0] - sales[1], 2), "sold_count": sales[2],
                "average_margin": round((sales[0] - sales[1]) / sales[2], 2) if sales[2] else 0,
            }
        stock = conn.execute(
            """SELECT COALESCE(SUM(i.initial_quantity-COALESCE(x.sold,0)),0),
                      COALESCE(SUM(i.purchase_price*(i.initial_quantity-COALESCE(x.sold,0))/i.initial_quantity),0),
                      COALESCE(SUM(CASE WHEN EXISTS (
                          SELECT 1 FROM sale_listing_items li JOIN sale_listings l ON l.id=li.listing_id
                          WHERE li.item_id=i.id AND l.status IN ('active','pending')
                      ) THEN 0 ELSE i.list_price*(i.initial_quantity-COALESCE(x.sold,0)) END),0)
                      +(SELECT COALESCE(SUM(list_price),0) FROM sale_listings WHERE status IN ('active','pending'))
               FROM items i
               LEFT JOIN (SELECT item_id,SUM(quantity) sold FROM sales
                          WHERE cancelled_at IS NULL AND finalized_at IS NOT NULL GROUP BY item_id) x ON x.item_id=i.id
               WHERE i.archived=0 AND (i.initial_quantity-COALESCE(x.sold,0))>0"""
        ).fetchone()
        platform_rows = conn.execute(
            """SELECT s.platform,SUM(s.quantity) count,ROUND(SUM(s.sale_price),2) revenue
               FROM sales s JOIN items i ON i.id=s.item_id
               WHERE s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL AND i.archived=0 AND s.sale_date LIKE ?
               GROUP BY s.platform ORDER BY count DESC""",
            (year_prefix + "%",),
        ).fetchall()
        monthly = []
        for m in range(1, 13):
            pfx = f"{year:04d}-{m:02d}"
            mrow = period_metrics(pfx)
            monthly.append({"month": m, **mrow})
        recent = [dict(r) for r in conn.execute(
            "SELECT * FROM activity_log ORDER BY occurred_on DESC,id DESC LIMIT 8"
        )]
    return {
        "year": period_metrics_external(year_prefix),
        "month": period_metrics_external(month_prefix),
        "stock": {"count": stock[0], "cost": round(stock[1], 2), "potential": round(stock[2], 2)},
        "platforms": [dict(r) for r in platform_rows],
        "monthly": monthly,
        "recent": recent,
        "selected_year": year,
        "selected_month": month,
    }


def period_metrics_external(prefix):
    with db() as conn:
        purchases = conn.execute(
            """SELECT COALESCE(SUM(purchase_price),0),
               COUNT(DISTINCT CASE WHEN batch_id IS NULL THEN 'I'||id ELSE 'B'||batch_id END)
               FROM items WHERE archived=0 AND purchase_date LIKE ?""",
            (prefix + "%",),
        ).fetchone()
        sales = conn.execute(
            """SELECT COALESCE(SUM(s.sale_price),0),COALESCE(SUM(s.cost_basis),0),COALESCE(SUM(s.quantity),0)
               FROM sales s JOIN items i ON i.id=s.item_id WHERE s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL
               AND i.archived=0 AND s.sale_date LIKE ?""", (prefix + "%",)
        ).fetchone()
    return {"spent": round(purchases[0], 2), "purchased_count": purchases[1],
            "revenue": round(sales[0], 2), "sold_cost": round(sales[1], 2),
            "margin": round(sales[0]-sales[1], 2), "sold_count": sales[2],
            "average_margin": round((sales[0]-sales[1])/sales[2], 2) if sales[2] else 0}


def top_sales(period="all", category="", platform=""):
    clauses = ["s.cancelled_at IS NULL", "s.finalized_at IS NOT NULL", "i.archived=0"]
    args = []
    if period != "all":
        clauses.append("s.sale_date LIKE ?")
        args.append(period + "%")
    if category:
        clauses.append("c.id=?")
        args.append(category)
    if platform:
        clauses.append("s.platform=?")
        args.append(platform)
    sql = """SELECT i.*,p.name product_name,c.name category_name,c.color category_color,
             s.id sale_id,s.sale_price,s.platform,s.sale_date,s.transaction_ref,s.finalized_at,
             s.quantity sale_quantity,s.cost_basis,ROUND(s.sale_price-s.cost_basis,2) margin,
             CASE WHEN s.cost_basis=0 THEN NULL ELSE ROUND((s.sale_price-s.cost_basis)*100.0/s.cost_basis,1) END margin_rate,
             (s.sale_date::date-COALESCE(l.listed_date,i.listed_date)::date) sale_days,
             CASE WHEN w.id IS NULL THEN 0 ELSE 1 END watched
             FROM sales s JOIN items i ON i.id=s.item_id JOIN products p ON p.id=i.product_id
             LEFT JOIN sale_listings l ON l.id=s.listing_id
             LEFT JOIN categories c ON c.id=p.category_id
             LEFT JOIN watchlist w ON w.product_id=p.id AND w.active=1 WHERE """ + " AND ".join(clauses)
    with db() as conn:
        rows = [dict(r) for r in conn.execute(sql, args)]
        repeat_rows = [dict(r) for r in conn.execute(
            """SELECT p.id product_id,p.name product_name,COUNT(*) sales_count,
               ROUND(AVG(s.sale_price-s.cost_basis),2) average_margin,
               ROUND(AVG(s.sale_date::date-i.listed_date::date),1) average_days,
               ROUND(SUM(s.sale_price-s.cost_basis),2) total_margin
               FROM sales s JOIN items i ON i.id=s.item_id JOIN products p ON p.id=i.product_id
               WHERE s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL AND i.archived=0 GROUP BY p.id HAVING COUNT(*) >= 2
               ORDER BY total_margin DESC"""
        )]
    for row in rows:
        margin = row.get("margin") or 0
        rate = min(max(row.get("margin_rate") or 0, 0), 200)
        days = max(row.get("sale_days") or 0, 0)
        speed = max(0, 100 - days * 3)
        row["opportunity_score"] = round(min(100, margin * .55 + rate * .18 + speed * .28))
    return {"sales": rows, "repeats": repeat_rows}


def list_watchlist():
    with db() as conn:
        rows = conn.execute(
            """SELECT w.*,p.name product_name,c.name category_name,
               (SELECT ROUND(AVG(s.sale_price-s.cost_basis),2) FROM items i JOIN sales s ON s.item_id=i.id AND s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL WHERE i.product_id=p.id) average_margin,
               (SELECT ROUND(AVG(s.sale_date::date-i.listed_date::date),1) FROM items i JOIN sales s ON s.item_id=i.id AND s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL WHERE i.product_id=p.id) average_days,
               (SELECT ROUND(AVG(s.sale_price),2) FROM items i JOIN sales s ON s.item_id=i.id AND s.cancelled_at IS NULL AND s.finalized_at IS NOT NULL WHERE i.product_id=p.id) average_sale_price
               FROM watchlist w JOIN products p ON p.id=w.product_id
               LEFT JOIN categories c ON c.id=p.category_id ORDER BY w.active DESC,w.updated_at DESC"""
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        item["platforms"] = json.loads(item["platforms"])
        result.append(item)
    return result


def upsert_watch(payload):
    product_id = int(payload.get("product_id"))
    platforms = payload.get("platforms") or ["Vinted", "Leboncoin", "eBay"]
    max_price = payload.get("max_purchase_price")
    min_margin = payload.get("min_margin")
    max_price = None if max_price in (None, "") else money(max_price, "prix maximal")
    min_margin = None if min_margin in (None, "") else money(min_margin, "marge minimale")
    stamp = now_iso()
    values = (
        str(payload.get("keywords", "")).strip(), str(payload.get("excluded_words", "")).strip(),
        max_price, str(payload.get("desired_condition", "")).strip(),
        json.dumps(platforms, ensure_ascii=False), min_margin,
        str(payload.get("notes", "")).strip(), 1 if payload.get("active", True) else 0, stamp,
    )
    with db() as conn:
        if not conn.execute("SELECT 1 FROM products WHERE id=?", (product_id,)).fetchone():
            raise KeyError("Produit introuvable.")
        conn.execute(
            """INSERT INTO watchlist(product_id,keywords,excluded_words,max_purchase_price,desired_condition,platforms,min_margin,notes,active,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(product_id) DO UPDATE SET keywords=excluded.keywords,excluded_words=excluded.excluded_words,
               max_purchase_price=excluded.max_purchase_price,desired_condition=excluded.desired_condition,
               platforms=excluded.platforms,min_margin=excluded.min_margin,notes=excluded.notes,
               active=excluded.active,updated_at=excluded.updated_at""",
            (product_id, *values[:-1], stamp, stamp),
        )
    return list_watchlist()


def accounting(start, end, platform="", kind="all"):
    clauses_purchase = ["i.archived=0", "i.purchase_date BETWEEN ? AND ?"]
    args_purchase = [start, end]
    clauses_sale = ["i.archived=0", "s.cancelled_at IS NULL", "s.finalized_at IS NOT NULL", "s.sale_date BETWEEN ? AND ?"]
    args_sale = [start, end]
    if platform:
        clauses_sale.append("s.platform=?")
        args_sale.append(platform)
    purchases = []
    sales = []
    with db() as conn:
        if kind in {"all", "achat"} and not platform:
            purchases = [dict(r) for r in conn.execute(
                """SELECT i.id,i.code,i.purchase_date date,'achat' kind,i.designation,c.name category,
                    '' platform,i.purchase_price amount,NULL sale_price,NULL margin,'' transaction_ref
                    FROM items i JOIN products p ON p.id=i.product_id LEFT JOIN categories c ON c.id=p.category_id
                    WHERE i.archived=0 AND i.batch_id IS NULL AND i.purchase_date BETWEEN ? AND ?
                    UNION ALL
                    SELECT 1000000000+b.id id,'LOT-'||LPAD(b.id::text,5,'0') code,b.purchase_date date,
                    'achat' kind,b.name||' ('||b.item_count||' articles)' designation,'Lot' category,
                    '' platform,b.total_price amount,NULL sale_price,NULL margin,'' transaction_ref
                    FROM purchase_batches b WHERE b.purchase_date BETWEEN ? AND ?
                    AND EXISTS(SELECT 1 FROM items i WHERE i.batch_id=b.id AND i.archived=0)""",
                [start, end, start, end])]
        if kind in {"all", "vente"}:
            sales = [dict(r) for r in conn.execute(
                f"""WITH entries AS (
                        SELECT i.id,i.code,s.sale_date date,i.designation,c.name category,s.platform,
                               s.sale_price,s.sale_price-s.cost_basis margin,s.transaction_ref,s.quantity,
                               s.listing_id,s.sale_group_id
                        FROM sales s JOIN items i ON i.id=s.item_id JOIN products p ON p.id=i.product_id
                        LEFT JOIN categories c ON c.id=p.category_id WHERE {' AND '.join(clauses_sale)}
                    )
                    SELECT id,code,date,'vente' kind,designation,category,platform,sale_price amount,
                           sale_price,margin,transaction_ref,quantity FROM entries WHERE listing_id IS NULL
                    UNION ALL
                    SELECT MIN(e.id),'ANN-'||l.id,e.date,'vente',l.title,
                           CASE WHEN SUM(e.quantity)>1 THEN 'Lot' ELSE MAX(e.category) END,
                           e.platform,SUM(e.sale_price),SUM(e.sale_price),SUM(e.margin),e.transaction_ref,SUM(e.quantity)
                    FROM entries e JOIN sale_listings l ON l.id=e.listing_id
                    WHERE e.sale_group_id IS NULL
                    GROUP BY l.id,l.title,e.date,e.platform,e.transaction_ref
                    UNION ALL
                    SELECT MIN(e.id),'CMD-'||g.id,e.date,'vente',g.title,'Vente groupée',
                           e.platform,SUM(e.sale_price),SUM(e.sale_price),SUM(e.margin),e.transaction_ref,SUM(e.quantity)
                    FROM entries e JOIN sale_groups g ON g.id=e.sale_group_id
                    GROUP BY g.id,g.title,e.date,e.platform,e.transaction_ref""", args_sale)]
    rows = sorted(purchases + sales, key=lambda x: (x["date"], x["id"]))
    return {"rows": rows, "summary": {
        "purchases": round(sum(r["amount"] for r in purchases), 2),
        "revenue": round(sum(r["amount"] for r in sales), 2),
        "margin": round(sum(r["margin"] for r in sales), 2),
        "purchase_count": len(purchases), "sale_count": len(sales),
    }}
