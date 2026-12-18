import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
process.env.NODE_ENV = "test";
const pg = new PGlite();
await pg.waitReady;
const pool = (await import("../Backend/db.js")).default;
const query = async (sql, params) => {
  const q = await pg.query(sql, params);
  return {
    ...q,
    rowCount: /^\s*(SELECT|WITH)/i.test(sql)
      ? q.rows.length
      : (q.affectedRows ?? q.rows.length),
  };
};
pool.query = query;
pool.connect = async () => ({
  query: async (sql, params) => {
    if (
      sql.includes("CREATE TABLE IF NOT EXISTS usuarios") ||
      sql.includes("-- Normalize legacy CSS") ||
      sql.includes("CREATE TABLE IF NOT EXISTS store_settings")
    ) {
      await pg.exec(sql);
      return { rows: [], rowCount: 0 };
    }
    return query(sql, params);
  },
  release() {},
});
const { app, initialize } = await import("../Backend/index.js");
await initialize();
await initialize();
await query("UPDATE eventos SET inicio=NOW()+make_interval(days=>7), fin=NOW()+make_interval(days=>7,hours=>8) WHERE id IN (1,2)");
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}/api`,
  httpFetch = globalThis.fetch;
async function call(path, { method = "GET", body, cookie, headers = {} } = {}) {
  const r = await httpFetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:5173",
      ...(cookie ? { Cookie: cookie } : {}),
      ...(cookie?.startsWith("nenufares_admin_session=") ? { "X-Nenufares-Portal": "admin" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    status: r.status,
    body: await r.json(),
    cookie: r.headers.get("set-cookie")?.split(";")[0],
  };
}
const check = (r, status) => assert.equal(r.status, status, JSON.stringify(r));
let payment = null;
try {
  const store = (await call("/store")).body;
  assert.equal(store.shipping.length, 2); // Solo local y recoger peces; DHL y Correos sin tarifa.
  assert.equal(store.shipping.some(m => m.id === "air"), false);
  const availablePickup = store.shipping.find(m => m.id === "pickup");
  assert.equal(availablePickup?.cost, 0);
  assert.equal(availablePickup?.quoteRequired, false);
  assert.deepEqual(availablePickup?.families, ["fish"]);
  assert.equal(store.paymentsEnabled, false);
  assert.equal(store.packages[0].stock, 0);
  const user = {
    nombre: "Prueba",
    apellido: "Cliente",
    email: "test@example.com",
    password: "Strong-2026-test",
    acceptedTerms: true,
    policyVersion: store.policyVersion,
  };
  check(
    await call("/register", {
      method: "POST",
      body: { ...user, acceptedTerms: false },
    }),
    400,
  );
  check(await call("/register", { method: "POST", body: user }), 201);
  check(await call("/register", { method: "POST", body: user }), 409);
  let c = (await call("/login", { method: "POST", body: user })).cookie;
  assert.ok(c);
  const u = (await query("SELECT * FROM usuarios WHERE email=$1", [user.email]))
    .rows[0];
  assert.ok(u.password_hash.startsWith("$2"));
  assert.equal(u.consentimiento.version, store.policyVersion);
  assert.ok(u.consentimiento.settings);
  check(await call("/orders", { method: "POST", body: {} }), 401);
  check(await call("/admin/clients", { cookie: c }), 403);
  check(
    await call("/admin/shipping/local", { method: "PUT", cookie: c, body: {} }),
    403,
  );
  check(
    await call("/quote", {
      method: "POST",
      cookie: c,
      body: { items: [{ id: 3, quantity: 1, shippingType: "national" }] },
    }),
    400,
  );
  check(
    await call("/quote", {
      method: "POST",
      cookie: c,
      body: { items: [{ id: 2, quantity: 1, shippingType: "air" }] },
    }),
    400,
  );
  const other = { ...user, email: "other@example.com" };
  check(await call("/register", { method: "POST", body: other }), 201);
  const otherCookie = (await call("/login", { method: "POST", body: other }))
    .cookie;
  await query("UPDATE usuarios SET rol='admin' WHERE id=$1", [u.id]);
  const adminLogin = await call("/admin/login", { method: "POST", body: user, headers: { "X-Nenufares-Portal": "admin" } }); check(adminLogin, 200); c = adminLogin.cookie; assert.ok(c?.startsWith("nenufares_admin_session="));
  // Social links: only business-approved HTTPS hosts and only admin writes.
  const fb = "https://www.facebook.com/nenufares-de-prueba";
  check(await call("/admin/module-text", {
    method: "PUT", cookie: otherCookie,
    body: { module: "Contacto y redes", texts: { "2": fb } },
  }), 403);
  check(await call("/admin/module-text", {
    method: "PUT", cookie: c,
    body: { module: "Contacto y redes", texts: { "2": "javascript:alert(1)" } },
  }), 400);
  check(await call("/admin/module-text", {
    method: "PUT", cookie: c,
    body: { module: "Contacto y redes", texts: { "2": "https://evil.example.com" } },
  }), 400);
  check(await call("/admin/module-text", {
    method: "PUT", cookie: c,
    body: { module: "Contacto y redes", texts: { "2": fb, "7": "https://x.com/nenufares_test" } },
  }), 200);
  let publicStore = (await call("/store")).body;
  assert.equal(publicStore.settings.moduleText["Contacto y redes"]["2"], fb);
  assert.equal(publicStore.settings.moduleText["Contacto y redes"]["7"], "https://x.com/nenufares_test");
  check(await call("/admin/module-text", {
    method: "PUT", cookie: c,
    body: { module: "Contacto y redes", texts: {} },
  }), 200);
  publicStore = (await call("/store")).body;
  assert.deepEqual(publicStore.settings.moduleText["Contacto y redes"], {});

  // Legacy contact overrides and existing commercial details are unified
  // in one write while keeping other store settings and the logo untouched.
  check(await call("/admin/module-text", {
    method: "PUT", cookie: c,
    body: { module: "Contacto y redes", texts: { "0": "9991234567", "1": "anterior@example.com", "2": fb } },
  }), 200);
  const settingsBefore = (await call("/store")).body.settings;
  const profile = {
    contactPhone: "+52 999 123 4567",
    contactEmail: "nuevo-contacto@example.com",
    sellerAddress: "Calle del Vivero 10, Campeche, México",
    socials: { "2": fb, "4": "+52 999 123 4567" },
  };
  check(await call("/admin/contact-profile", {
    method: "PUT", cookie: otherCookie, body: profile,
  }), 403);
  check(await call("/admin/contact-profile", {
    method: "PUT", cookie: c,
    body: { ...profile, socials: { "2": "https://facebook.com.evil.example/falso" } },
  }), 400);
  check(await call("/admin/contact-profile", {
    method: "PUT", cookie: c,
    body: { ...profile, contactEmail: "sin-correo-valido" },
  }), 400);
  check(await call("/admin/contact-profile", {
    method: "PUT", cookie: c, body: profile,
  }), 200);
  const settingsAfter = (await call("/store")).body.settings;
  assert.equal(settingsAfter.contactPhone, profile.contactPhone);
  assert.equal(settingsAfter.contactEmail, profile.contactEmail);
  assert.equal(settingsAfter.sellerAddress, profile.sellerAddress);
  assert.deepEqual(settingsAfter.moduleText["Contacto y redes"], profile.socials);
  assert.equal(settingsAfter.sellerName, settingsBefore.sellerName);
  assert.equal(settingsAfter.brandLogoMode, settingsBefore.brandLogoMode);

  // The main imagotype can be uploaded, hidden and restored independently of
  // store information, with administrator permissions and image signatures.
  const mainLogo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/H6sAAAAASUVORK5CYII=";
  check(await call("/admin/brand-logo", {
    method: "PUT", cookie: otherCookie,
    body: { mode: "custom", image: mainLogo },
  }), 403);
  check(await call("/admin/brand-logo", {
    method: "PUT", cookie: c,
    body: { mode: "custom", image: "data:image/svg+xml;base64,PHN2Zy8+" },
  }), 400);
  check(await call("/admin/brand-logo", {
    method: "PUT", cookie: c,
    body: { mode: "custom", image: "data:image/png;base64,YWJj" },
  }), 400);
  check(await call("/admin/brand-logo", {
    method: "PUT", cookie: c, body: { mode: "custom", image: mainLogo },
  }), 200);
  publicStore = (await call("/store")).body;
  assert.equal(publicStore.settings.brandLogoMode, "custom");
  assert.equal(publicStore.settings.brandLogo, mainLogo);
  check(await call("/admin/brand-logo", {
    method: "PUT", cookie: c, body: { mode: "hidden", image: "" },
  }), 200);
  publicStore = (await call("/store")).body;
  assert.equal(publicStore.settings.brandLogoMode, "hidden");
  assert.equal(publicStore.settings.brandLogo, "");
  check(await call("/admin/brand-logo", {
    method: "PUT", cookie: c, body: { mode: "original", image: "" },
  }), 200);
  assert.equal((await call("/store")).body.settings.brandLogoMode, "original");

  // Supplier logos are persistent and public only by name, category and image.
  const supplierLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/H6sAAAAASUVORK5CYII=';
  const supplierData = {
    id: 88770011,
    name: 'Distribuidor de prueba',
    category: 'Nenúfares',
    contactPerson: 'Contacto privado',
    phone: '9990001000',
    email: 'privado@example.com',
    address: 'Domicilio privado',
    image: supplierLogo,
  };
  check(await call('/manage/suppliers', {
    method: 'PUT', cookie: otherCookie, body: { upserts: [supplierData], deleted: [] },
  }), 403);
  check(await call('/manage/suppliers', {
    method: 'PUT', cookie: c, body: { upserts: [{ ...supplierData, image: 'javascript:alert(1)' }], deleted: [] },
  }), 400);
  check(await call('/manage/suppliers', {
    method: 'PUT', cookie: c, body: { upserts: [supplierData], deleted: [] },
  }), 200);
  const publicSupplier = (await call('/public-suppliers')).body.find(s => s.id === supplierData.id);
  assert.equal(publicSupplier.image, supplierLogo);
  assert.equal(publicSupplier.name, supplierData.name);
  assert.equal(publicSupplier.category, supplierData.category);
  assert.equal(publicSupplier.phone, undefined);
  assert.equal(publicSupplier.email, undefined);
  check(await call('/manage/suppliers', {
    method: 'PUT', cookie: c, body: { upserts: [{ ...supplierData, image: '' }], deleted: [] },
  }), 200);
  assert.equal((await call('/public-suppliers')).body.find(s => s.id === supplierData.id).image, '');
  const adminSupplier = (await call('/suppliers', { cookie: c })).body.find(s => s.id === supplierData.id);
  assert.equal(adminSupplier.contactPerson, supplierData.contactPerson);
  check(await call('/manage/suppliers', {
    method: 'PUT', cookie: c, body: { upserts: [], deleted: [supplierData.id] },
  }), 200);
  const methods = (await call("/admin/commerce",{ cookie:c })).body.shipping;
  const pickup = methods.find(m => m.id === "pickup");
  check(await call("/admin/shipping/pickup", {
    method: "PUT", cookie:c, body:{...pickup,enabled:false},
  }),400);
  check(await call("/admin/shipping/pickup", {
    method: "PUT", cookie:c, body:{...pickup,cost:50},
  }),400);
  assert.equal((await call("/store")).body.shipping.find(m => m.id === "pickup")?.cost,0);
  for (const id of ["local", "national"]) {
    const m = methods.find((x) => x.id === id);
    check(
      await call("/admin/shipping/" + id, {
        method: "PUT",
        cookie: c,
        body: { ...m, cost: id === "local" ? 20 : 40, quoteRequired: false, enabled: true },
      }),
      200,
    );
  }
  const p = (await call("/catalog")).body.products.find((x) => x.id === 1);
  check(
    await call("/manage/products", {
      method: "PUT",
      cookie: c,
      body: {
        upserts: [
          {
            ...p,
            discountPercent: 10,
            gallery: ["/images/catalogo/nenufar-blanco.jpg"],
          },
        ],
      },
    }),
    200,
  );
  const catalog = (await call("/catalog")).body;
  assert.equal(catalog.products[0].price, 25.65);
  assert.equal(catalog.products[0].basePrice, 28.5);
  assert.equal(catalog.products[0].gallery.length, 1);
  const items = [
      { id: 1, quantity: 2, size: "grande", shippingType: "local", price: 0 },
    ],
    address = {
      street: "Calle 1",
      city: "Tenabo",
      zipCode: "24700",
      phone: "9990000000",
    },
    order = {
      items,
      address,
      acceptedTerms: true,
      policyVersion: (await call("/store")).body.policyVersion,
      checkoutKey: randomUUID(),
    };
  const q = await call("/quote", {
    method: "POST",
    cookie: otherCookie,
    body: { items },
  });
  check(q, 200);
  assert.equal(q.body.total, 85.7);
  assert.equal(q.body.shippingCost, 20);
  const created = await call("/orders", {
    method: "POST",
    cookie: otherCookie,
    body: order,
  });
  check(created, 201);
  assert.equal(created.body.total, 85.7);
  assert.equal(
    (await query("SELECT stock FROM productos WHERE id=1")).rows[0].stock,
    10,
  );
  const replay = await call("/orders", {
    method: "POST",
    cookie: otherCookie,
    body: order,
  });
  check(replay, 201);
  assert.equal(replay.body.id, created.body.id);
  assert.equal(
    (await query("SELECT stock FROM productos WHERE id=1")).rows[0].stock,
    10,
  );
  check(
    await call("/orders", {
      method: "POST",
      cookie: otherCookie,
      body: {
        ...order,
        checkoutKey: randomUUID(),
        items: [{ id: 3, quantity: 1, shippingType: "air" }],
      },
    }),
    400,
  );
  check(
    await call("/orders", {
      method: "POST",
      cookie: otherCookie,
      body: {
        ...order,
        checkoutKey: randomUUID(),
        items: [
          { id: 1, quantity: 7, shippingType:"local" },
          { id: 1, quantity: 7, shippingType:"local" },
        ],
      },
    }),
    409,
  );
  assert.equal(
    (await query("SELECT stock FROM productos WHERE id=1")).rows[0].stock,
    10,
  );
  const mix = await call("/quote", {
    method: "POST",
    cookie: otherCookie,
    body: {
      items: [
        { id: 1, quantity: 1, shippingType: "local" },
        { id: 2, quantity: 1, shippingType: "local" },
        { id: 9, quantity: 1, shippingType: "national" },
      ],
    },
  });
  check(mix, 200);
  assert.equal(mix.body.shippingCost, 60);
  // Cálculo por caja, configurable en cada transportista y no por producto extra.
  const nationalParcel = await call("/quote",{method:"POST",cookie:otherCookie,
    body:{items:[{id:9,quantity:5,shippingType:"national"}]}});
  check(nationalParcel,200);
  assert.equal(nationalParcel.body.shipping[0].boxCount,3);
  assert.equal(nationalParcel.body.shippingCost,120);
  assert.equal((await call("/orders", { cookie: c })).body.length, 1);
  assert.equal((await call("/admin/clients", { cookie: c })).body.length, 2);
  check(
    await call("/manage/orders", {
      method: "PUT",
      cookie: c,
      body: { upserts: [{ id: created.body.id, status: "Enviado" }] },
    }),
    400,
  );
  check(
    await call(`/payments/order/${created.body.id}`, {
      method: "POST",
      cookie: otherCookie,
    }),
    503,
  );
  const pkg = (await call("/admin/commerce", { cookie: c })).body.packages[0];
  check(
    await call("/admin/packages/" + pkg.id, {
      method: "PUT",
      cookie: c,
      body: { ...pkg, stock: 2, promotionPrice: 123 },
    }),
    200,
  );
  const po = await call("/orders", {
    method: "POST",
    cookie: otherCookie,
    body: {
      ...order,
      checkoutKey: randomUUID(),
      items: [{ id: pkg.id, quantity: 1, shippingType:"local" }],
    },
  });
  check(po, 201);
  assert.equal(po.body.total, 143); // El paquete viaja por local (20 MXN en pruebas).
  check(
    await call("/manage/orders", {
      method: "PUT",
      cookie: c,
      body: { upserts: [{ id: po.body.id, status: "Cancelado" }] },
    }),
    200,
  );
  assert.equal(
    (await query("SELECT stock FROM paquetes WHERE id=$1", [pkg.id])).rows[0]
      .stock,
    2,
  );
  const reserve = await call("/reservations", {
    method: "POST",
    cookie: otherCookie,
    body: { eventId: 2, tickets: 3, nombre: "Cliente" },
  });
  check(reserve, 201);
  assert.equal(reserve.body.event.title, "Exhibición Anual de Koi");
  assert.equal(reserve.body.event.time, "09:00 - 18:00 hrs");
  assert.equal(reserve.body.event.kind, "EVENTO");
  check(await call("/attendees", { cookie: otherCookie }), 403);
  const beforeEntry = await call("/attendees", { cookie: c });
  check(beforeEntry, 200);
  const ticketRow = beforeEntry.body.find(r => r.id === reserve.body.id);
  assert.equal(ticketRow.tickets.length, 3);
  assert.equal(ticketRow.validCount + ticketRow.finishedCount, 3);
  assert.equal(ticketRow.scannedCount, 0);
  assert.ok(ticketRow.reservedAt);
  assert.ok(ticketRow.purchasedAt); // Free registration is its purchase/registration time.
  assert.equal(ticketRow.tickets[0].ordinal, 1);
  assert.equal(JSON.stringify(ticketRow).includes("token_hash"), false);
  const mine = await call("/my-reservations", { cookie: otherCookie });
  check(mine, 200);
  const myReservation = mine.body.find(x => x.id === reserve.body.id);
  assert.equal(myReservation.horario, "09:00 - 18:00 hrs");
  assert.equal(myReservation.tipo, "EVENTO");
  const token = reserve.body.ticketIds[0];
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(
    (await query("SELECT token_hash FROM entradas")).rows[0].token_hash,
    token,
  );
  check(
    await call("/admin/tickets/consume", {
      method: "POST",
      cookie: otherCookie,
      body: { eventId: 2, token },
    }),
    403,
  );
  check(
    await call("/admin/tickets/consume", {
      method: "POST",
      cookie: c,
      body: { eventId: 1, token },
    }),
    409,
  );
  check(
    await call("/admin/tickets/consume", {
      method: "POST",
      cookie: c,
      body: { eventId: 2, token },
    }),
    200,
  );
  check(
    await call("/admin/tickets/consume", {
      method: "POST",
      cookie: c,
      body: { eventId: 2, token },
    }),
    409,
  );
  assert.equal(
    Number(
      (
        await query("SELECT lugares FROM reservas WHERE id=$1", [
          reserve.body.id,
        ])
      ).rows[0].lugares,
    ),
    3,
  );
  const afterEntry = await call("/attendees", { cookie: c });
  check(afterEntry, 200);
  const afterTicket = afterEntry.body.find(r => r.id === reserve.body.id);
  assert.equal(afterTicket.scannedCount, 1);
  assert.ok(afterTicket.tickets[0].scannedAt);
  assert.equal(afterTicket.tickets[0].status, "Escaneado");
  assert.equal(afterTicket.validCount + afterTicket.finishedCount, 2);
  // The account can recover the event name and its published time with new QR codes.
  const freeTickets = await call(`/reservations/${reserve.body.id}/tickets`, {
    method: "POST",
    cookie: otherCookie,
  });
  check(freeTickets, 200);
  assert.equal(freeTickets.body.ticketIds.length, 2); // Only the unscanned tickets are reissued
  assert.equal(freeTickets.body.event.title, "Exhibición Anual de Koi");
  assert.equal(freeTickets.body.event.time, "09:00 - 18:00 hrs");
  const beforeHide = (await call("/my-reservations", { cookie: otherCookie })).body;
  assert.equal(typeof beforeHide.find(r => r.id === reserve.body.id).finalizado, "boolean");
  check(await call("/my-reservations/" + reserve.body.id + "/hide", { method: "POST", cookie: c }), 409);
  check(await call("/my-reservations/" + reserve.body.id + "/hide", { method: "POST", cookie: otherCookie }), 200);
  assert.equal(
    (await call("/my-reservations", { cookie: otherCookie })).body.some(r => r.id === reserve.body.id),
    false,
  );
  assert.equal(
    (await query("SELECT COUNT(*)::int AS n FROM reservas WHERE id=$1", [reserve.body.id])).rows[0].n,
    1,
  );

  const pr = await call("/reservations", {
    method: "POST",
    cookie: otherCookie,
    body: { eventId: 1, tickets: 1, nombre: "Cliente" },
  });
  check(pr, 201);
  assert.deepEqual(pr.body.ticketIds, []);
  assert.equal(pr.body.event.title, "Taller de Diseño de Estanques en Teya");
  assert.equal(pr.body.event.time, "10:00 - 14:00 hrs");
  assert.equal(pr.body.event.kind, "TALLER");
  const pendingBooking = (await call("/attendees", { cookie: c })).body.find(r => r.id === pr.body.id);
  assert.equal(pendingBooking.purchasedAt, null);
  assert.equal(pendingBooking.pendingCount, 1);
  assert.equal(pendingBooking.tickets[0].status, "Pendiente de pago");
  check(
    await call(`/reservations/${pr.body.id}/tickets`, {
      method: "POST",
      cookie: otherCookie,
    }),
    409,
  );
  process.env.MERCADOPAGO_ACCESS_TOKEN = "TEST-only";
  process.env.MERCADOPAGO_WEBHOOK_SECRET = "test-secret";
  process.env.PUBLIC_URL = "https://shop.example.com";
  // Las credenciales de prueba nunca habilitan un checkout real en producción.
  process.env.NODE_ENV = "production";
  assert.equal((await call("/store")).body.paymentsEnabled, false);
  process.env.NODE_ENV = "test";
  assert.equal((await call("/store")).body.paymentsEnabled, true);
  globalThis.fetch = async (url, options) => {
    if (
      String(url).startsWith("https://api.mercadopago.com/checkout/preferences")
    ) {
      const data = JSON.parse(options.body);
      assert.equal(data.items[0].unit_price, 85.7);
      assert.equal(data.external_reference, "order:" + created.body.id);
      return new Response(
        JSON.stringify({
          init_point:
            "https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=test",
        }),
        { status: 200 },
      );
    }
    if (String(url).startsWith("https://api.mercadopago.com/v1/payments/"))
      return new Response(JSON.stringify(payment), { status: 200 });
    return httpFetch(url, options);
  };
  check(
    await call(`/payments/order/${created.body.id}`, {
      method: "POST",
      cookie: c,
    }),
    404,
  );
  check(
    await call(`/payments/order/${created.body.id}`, {
      method: "POST",
      cookie: otherCookie,
    }),
    200,
  );
  const ts = String(Date.now()),
    id = "123456",
    requestId = "test-request",
    signature = createHmac("sha256", "test-secret")
      .update(`id:${id};request-id:${requestId};ts:${ts};`)
      .digest("hex");
  const headers = {
    "x-request-id": requestId,
    "x-signature": `ts=${ts},v1=${signature}`,
  };
  const webhook = "/payments/webhook?data.id=" + id;
  check(await call(webhook, { method: "POST", body: {} }), 401);
  payment = {
    id: Number(id),
    transaction_amount: 1,
    currency_id: "MXN",
    external_reference: "order:" + created.body.id,
    status: "approved",
  };
  check(await call(webhook, { method: "POST", headers, body: {} }), 409);
  payment.transaction_amount = 85.7;
  check(await call(webhook, { method: "POST", headers, body: {} }), 200);
  check(await call(webhook, { method: "POST", headers, body: {} }), 200);
  assert.equal((await query("SELECT * FROM payment_receipts")).rows.length, 1);
  check(
    await call("/manage/orders", {
      method: "PUT",
      cookie: c,
      body: { upserts: [{ id: created.body.id, status: "Enviado" }] },
    }),
    200,
  );
  check(
    await call("/manage/orders", {
      method: "PUT",
      cookie: c,
      body: { upserts: [{ id: created.body.id, status: "Cancelado" }] },
    }),
    400,
  );
  const o = (await call("/orders", { cookie: otherCookie })).body.find(
    (x) => x.id === created.body.id,
  );
  assert.equal(o.paymentStatus, "approved");
  // Clients cannot cancel shipping; the admin can mark it canceled without refunding.
  check(
    await call("/admin/orders/" + created.body.id + "/cancel-shipment", {
      method: "POST",
      cookie: otherCookie,
    }),
    403,
  );
  check(
    await call("/admin/orders/" + created.body.id + "/cancel-shipment", {
      method: "POST",
      cookie: c,
    }),
    200,
  );
  check(
    await call("/admin/orders/" + created.body.id + "/cancel-shipment", {
      method: "POST",
      cookie: c,
    }),
    409,
  );
  const canceledShipment = (await call("/orders", { cookie: otherCookie })).body.find(
    x => x.id === created.body.id,
  );
  assert.equal(canceledShipment.shippingCancelled, true);
  assert.equal(canceledShipment.paymentStatus, "approved");
  check(
    await call("/manage/orders", {
      method: "PUT",
      cookie: c,
      body: { upserts: [{ id: created.body.id, status: "Entregado" }] },
    }),
    400,
  );
  async function notify(value) {
    payment = value;
    const identifier = String(value.id),
      timestamp = String(Date.now());
    const sig = createHmac("sha256", "test-secret")
      .update(`id:${identifier};request-id:test-request;ts:${timestamp};`)
      .digest("hex");
    return call("/payments/webhook?data.id=" + identifier, {
      method: "POST",
      body: {},
      headers: {
        "x-request-id": "test-request",
        "x-signature": `ts=${timestamp},v1=${sig}`,
      },
    });
  }
  const originalPayment = { ...payment };
  check(
    await notify({ ...originalPayment, id: 654321, status: "rejected" }),
    200,
  );
  assert.equal(
    (await call("/orders", { cookie: otherCookie })).body.find(
      (x) => x.id === created.body.id,
    ).paymentStatus,
    "approved",
  );
  check(
    await notify({ ...originalPayment, id: 654321, status: "approved" }),
    409,
  );
  check(await notify({ ...originalPayment, status: "pending" }), 200);
  assert.equal(
    (await call("/orders", { cookie: otherCookie })).body.find(
      (x) => x.id === created.body.id,
    ).paymentStatus,
    "approved",
  );
  const retry = await call("/orders", {
    method: "POST",
    cookie: otherCookie,
    body: {
      ...order,
      checkoutKey: randomUUID(),
      items: [{ id: 1, quantity: 1, shippingType:"local" }],
    },
  });
  check(retry, 201);
  const attempt = {
    id: 234567,
    transaction_amount: retry.body.total,
    currency_id: "MXN",
    external_reference: "order:" + retry.body.id,
    status: "rejected",
  };
  check(await notify(attempt), 200);
  check(await notify({ ...attempt, id: 345678, status: "approved" }), 200);
  check(await call("/my-orders/" + retry.body.id + "/hide", { method: "POST", cookie: otherCookie }), 409);
  check(await call("/manage/orders", {
    method: "PUT",
    cookie: c,
    body: { upserts: [{ id: retry.body.id, status: "Entregado" }] },
  }), 200);
  check(await call("/my-orders/" + retry.body.id + "/hide", { method: "POST", cookie: c }), 409);
  check(await call("/my-orders/" + retry.body.id + "/hide", { method: "POST", cookie: otherCookie }), 200);
  assert.equal(
    (await call("/orders", { cookie: otherCookie })).body.some(o => o.id === retry.body.id),
    false,
  );
  assert.equal(
    (await call("/orders", { cookie: c })).body.some(o => o.id === retry.body.id),
    true,
  );
  check(await call("/my-orders/" + retry.body.id + "/hide", { method: "POST", cookie: otherCookie }), 409);
  check(
    await notify({
      id: 456789,
      transaction_amount: 500,
      currency_id: "MXN",
      external_reference: "reservation:" + pr.body.id,
      status: "approved",
      date_approved: "2026-12-04T18:25:00.000Z",
    }),
    200,
  );
  // Paid tickets are issued only after the verified webhook confirms payment.
  const approvedBooking = (await call("/attendees", { cookie: c })).body.find(r => r.id === pr.body.id);
  assert.ok(approvedBooking.purchasedAt);
  assert.equal(new Date(approvedBooking.purchasedAt).toISOString(), "2026-12-04T18:25:00.000Z");
  assert.equal(approvedBooking.paymentDateEstimated, false);
  assert.equal(approvedBooking.notIssuedCount, 1);
  assert.equal(approvedBooking.tickets[0].status, "Sin generar");
  const paidTickets = await call("/reservations/" + pr.body.id + "/tickets", {
    method: "POST",
    cookie: otherCookie,
  });
  check(paidTickets, 200);
  assert.equal(paidTickets.body.ticketIds.length, 1);
  const newlyIssued = (await call("/attendees", { cookie: c })).body.find(r => r.id === pr.body.id);
  assert.equal(newlyIssued.validCount + newlyIssued.finishedCount, 1);
  assert.equal(newlyIssued.notIssuedCount, 0);
  check(
    await call("/admin/tickets/consume", {
      method: "POST",
      cookie: c,
      body: { eventId: 1, token: paidTickets.body.ticketIds[0] },
    }),
    200,
  );
  const scannedBooking = (await call("/attendees", { cookie: c })).body.find(r => r.id === pr.body.id);
  assert.equal(scannedBooking.scannedCount, 1);
  assert.equal(scannedBooking.tickets[0].status, "Escaneado");
  assert.ok(scannedBooking.tickets[0].scannedAt);
  // Each policy editor maps to exactly the text returned to shoppers.
  const originalPolicyStore = (await call("/store")).body;
  assert.equal(originalPolicyStore.policies.length, 5);
  const currentSettings = originalPolicyStore.settings;
  const editedPolicyText = "El vivero confirma las condiciones de entrega antes del despacho. Los plazos son aproximados.";
  const editedTerms = "Lee y acepta las condiciones actuales antes de confirmar tu pedido.";
  const editedSettings = {
    ...currentSettings,
    policyContent: { terms: editedTerms, shipping: editedPolicyText },
    shippingNotes: "Comunícate para consultar la disponibilidad de rutas.",
  };
  check(await call("/admin/settings", {
    method: "PUT", cookie: otherCookie, body: editedSettings,
  }), 403);
  check(await call("/admin/settings", {
    method: "PUT", cookie: c,
    body: { ...editedSettings, policyContent: { unknownSection: "No permitido" } },
  }), 400);
  check(await call("/admin/settings", {
    method: "PUT", cookie: c, body: editedSettings,
  }), 200);
  const changedPolicyStore = (await call("/store")).body;
  assert.equal(changedPolicyStore.policies.find(p => p.id === "terms").body, editedTerms);
  assert.equal(changedPolicyStore.policies.find(p => p.id === "shipping").body, editedPolicyText);
  assert.equal(changedPolicyStore.policies.find(p => p.id === "payments").body,
    originalPolicyStore.policies.find(p => p.id === "payments").body);
  assert.equal(changedPolicyStore.settings.shippingNotes, editedSettings.shippingNotes);
  assert.notEqual(changedPolicyStore.policyVersion, originalPolicyStore.policyVersion);
  assert.ok(changedPolicyStore.settings.policyRevision > (currentSettings.policyRevision || 0));
  check(await call("/register", {
    method: "POST", body: { ...user, email: "consent-viejo@example.com",
      policyVersion: originalPolicyStore.policyVersion },
  }), 409);
  check(await call("/register", {
    method: "POST", body: { ...user, email: "consent-nuevo@example.com",
      policyVersion: changedPolicyStore.policyVersion },
  }), 201);
  check(await call("/admin/settings", {
    method: "PUT", cookie: c, body: editedSettings,
  }), 200);
  assert.equal((await call("/store")).body.policyVersion, changedPolicyStore.policyVersion);
  check(await call("/admin/settings", {
    method: "PUT", cookie: c,
    body: { ...editedSettings, policyContent: {}, shippingNotes: currentSettings.shippingNotes || "" },
  }), 200);
  const restoredPolicyStore = (await call("/store")).body;
  assert.equal(restoredPolicyStore.policies.find(p => p.id === "terms").body,
    originalPolicyStore.policies.find(p => p.id === "terms").body);
  assert.notEqual(restoredPolicyStore.policyVersion, changedPolicyStore.policyVersion);

  // La cita no aparece hasta que el administrador la guarda en el pedido.
  // Una compra mixta no finaliza hasta que ambas entregas estén completadas.
  const customerRecord = (await query("SELECT id FROM usuarios WHERE email=$1", [other.email])).rows[0];
  const notificationOrder = (await query(
    "INSERT INTO pedidos(usuario_id,nombre_cliente,email_cliente,total,datos) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id",
    [customerRecord.id, "Cliente Prueba", other.email, 0, JSON.stringify({
      paymentStatus: "approved",
      shipping: [{id:"pickup",label:"Recoger en sucursal",carrier:"Sucursal"},
                 {id:"local",label:"Envío local",carrier:"Repartidor del vivero"}],
      shippingType: "pickup, local",
    })],
  )).rows[0].id;
  const initiallyPending = (await call("/orders",{cookie:otherCookie})).body
    .find(o=>o.id===String(notificationOrder));
  assert.equal(initiallyPending.delivery?.pickup?.pickupDate,undefined);
  const pickupDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0,10);
  const pickupForm = {methodId:"pickup",pickupDate,pickupTime:"11:30",pickupNote:"Traer folio.",collected:false};
  check(await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:otherCookie,body:pickupForm,
  }),403);
  check(await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:c,body:{...pickupForm,methodId:"air"},
  }),400);
  check(await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:c,body:{...pickupForm,pickupDate:"2025-01-01"},
  }),400);
  const booked = await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:c,body:pickupForm,
  });
  check(booked,200);
  assert.equal(booked.body.changed,true);
  const noChange = await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:c,body:pickupForm,
  });
  check(noChange,200);
  assert.equal(noChange.body.changed,false);
  const pickupVisible = (await call("/orders",{cookie:otherCookie})).body
    .find(o=>o.id===String(notificationOrder));
  assert.equal(pickupVisible.delivery.pickup.pickupDate,pickupDate);
  assert.equal(pickupVisible.delivery.pickup.pickupTime,"11:30");
  assert.equal(pickupVisible.delivery.pickup.pickupNote,"Traer folio.");
  // No se emiten notificaciones nuevas: Mis pedidos es la fuente de la cita.
  assert.equal((await call("/notifications",{cookie:otherCookie})).body.length,0);
  check(await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:c,
    body:{methodId:"local",stage:"entregado",shippingNote:"",trackingNumber:""},
  }),409);
  for (const stage of ["paqueteria","camino","entregado"]) {
    check(await call("/admin/orders/" + notificationOrder + "/delivery",{
      method:"POST",cookie:c,
      body:{methodId:"local",stage,shippingNote:"Salió el vehículo.",trackingNumber:""},
    }),200);
  }
  const beforeCollection = (await call("/orders",{cookie:otherCookie})).body
    .find(o=>o.id===String(notificationOrder));
  assert.equal(beforeCollection.status,"Enviado");
  assert.equal(beforeCollection.delivery.shipments.local.stage,"entregado");
  assert.equal(beforeCollection.delivery.pickup.pickupDate,pickupDate);
  check(await call("/admin/orders/" + notificationOrder + "/delivery", {
    method:"POST",cookie:c,body:{...pickupForm,collected:true},
  }),200);
  const completed = (await call("/orders",{cookie:otherCookie})).body
    .find(o=>o.id===String(notificationOrder));
  assert.equal(completed.status,"Entregado");
  assert.equal(completed.delivery.pickup.collected,true);
  assert.equal((await call("/notifications",{cookie:otherCookie})).body.length,0);
  assert.equal((await query("SELECT COUNT(*)::integer AS n FROM customer_notifications WHERE pedido_id=$1",[notificationOrder])).rows[0].n,0);
  check(await call("/admin/orders/" + notificationOrder + "/delivery",{
    method:"POST",cookie:c,body:{...pickupForm,collected:false},
  }),409);


  // Clip v2: cobro redirigido sin usar una tarjeta real, verificaciones
  // solamente contra la API simulada y nunca contra el body del webhook.
  process.env.CLIP_API_KEY = "clip-automatic-test-key";
  process.env.CLIP_API_SECRET = "clip-automatic-test-secret";
  assert.equal((await call("/store")).body.paymentProvider, "clip");
  assert.equal((await call("/store")).body.paymentsEnabled, true);
  const clipOrder = (await query(
    "INSERT INTO pedidos(usuario_id,nombre_cliente,email_cliente,total,datos) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id",
    [customerRecord.id, "Comprador Clip", other.email, 85.70, JSON.stringify({
      paymentStatus: "pendiente",
      shipping: [{id:"local",label:"Local",minDays:1,maxDays:3}],
      shippingType: "local"
    })],
  )).rows[0].id;
  let clipCreates = 0;
  const clipState = new Map();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    if (u === "https://api.payclip.com/v2/checkout" && options.method === "POST") {
      clipCreates++;
      assert.equal(options.headers.Authorization, "Basic " +
        Buffer.from("clip-automatic-test-key:clip-automatic-test-secret").toString("base64"));
      const request = JSON.parse(options.body);
      assert.equal(request.currency,"MXN");
      assert.deepEqual(request.custom_payment_options.payment_method_types, ["debit","credit"]);
      assert.equal(request.override_settings.tip_enabled,false);
      assert.equal(request.webhook_url,"https://shop.example.com/api/clip/webhook");
      const id = randomUUID();
      clipState.set(id,{amount:request.amount,metadata:request.metadata,status:"CHECKOUT_CREATED",receipt_no:null});
      return new Response(JSON.stringify({
        payment_request_id:id, payment_request_url:"https://pago.payclip.com/" + id,
        status:"CHECKOUT_CREATED",expires_at:new Date(Date.now()+86400000).toISOString()
      }),{status:200});
    }
    const paymentId = u.split("/").pop();
    if (u.startsWith("https://api.payclip.com/v2/checkout/") && clipState.has(paymentId)) {
      return new Response(JSON.stringify({
        payment_request_id: paymentId, currency:"MXN", ...clipState.get(paymentId)
      }),{status:200});
    }
    return previousFetch(url,options);
  };
  check(await call("/clip/checkout/order/" + clipOrder, {
    method:"POST", cookie:c,
  }),404);
  const firstClip = await call("/clip/checkout/order/" + clipOrder, {
    method:"POST", cookie:otherCookie,
  });
  check(firstClip,200);
  assert.match(firstClip.body.url,/^https:\/\/pago\.payclip\.com\//);
  assert.equal(clipCreates,1);
  const requestIdClip = firstClip.body.paymentRequestId;
  const retryClip = await call("/clip/checkout/order/" + clipOrder, {
    method:"POST", cookie:otherCookie,
  });
  check(retryClip,200);
  assert.equal(retryClip.body.url,firstClip.body.url);
  assert.equal(clipCreates,1);
  check(await call("/clip/verify/order/" + clipOrder,{
    method:"POST",cookie:c,
  }),404);
  const forgedWebhook = {origin:"checkout-api",id:randomUUID(),event_type:"UPDATE"};
  check(await call("/clip/webhook",{method:"POST",body:forgedWebhook}),200);
  assert.equal((await call("/orders",{cookie:otherCookie})).body.find(o => o.id===String(clipOrder)).paymentStatus,"pendiente");
  // El cliente no puede aprobar el cobro manipulando una URL ni un webhook.
  check(await call("/clip/webhook",{
    method:"POST",body:{origin:"checkout-api",id:requestIdClip,event_type:"UPDATE",status:"CHECKOUT_COMPLETED"}
  }),200);
  assert.equal((await call("/orders",{cookie:otherCookie})).body.find(o => o.id===String(clipOrder)).paymentStatus,"pendiente");
  const correctState = clipState.get(requestIdClip);
  clipState.set(requestIdClip,{...correctState,amount:1,status:"CHECKOUT_COMPLETED",receipt_no:"receipt-clip-01"});
  check(await call("/clip/webhook",{
    method:"POST",body:{origin:"checkout-api",id:requestIdClip,event_type:"UPDATE"}
  }),409);
  assert.equal((await call("/orders",{cookie:otherCookie})).body.find(o => o.id===String(clipOrder)).paymentStatus,"pendiente");
  clipState.set(requestIdClip,{...correctState,status:"CHECKOUT_COMPLETED",receipt_no:"receipt-clip-01"});
  check(await call("/clip/webhook",{
    method:"POST",body:{origin:"checkout-api",id:requestIdClip,event_type:"UPDATE"}
  }),200);
  check(await call("/clip/webhook",{
    method:"POST",body:{origin:"checkout-api",id:requestIdClip,event_type:"UPDATE"}
  }),200);
  const confirmedClipOrder = (await call("/orders",{cookie:otherCookie})).body.find(o=>o.id===String(clipOrder));
  assert.equal(confirmedClipOrder.paymentStatus,"approved");
  assert.equal(confirmedClipOrder.paymentProvider,"clip");
  assert.equal(confirmedClipOrder.paymentId,"clip:receipt-clip-01");
  assert.equal(confirmedClipOrder.estimatedDelivery.basis.startsWith("Desde"),true);
  check(await call("/clip/verify/order/" + clipOrder,{method:"POST",cookie:otherCookie}),200);
  check(await call("/clip/checkout/order/" + clipOrder,{method:"POST",cookie:otherCookie}),409);
  assert.equal((await query("SELECT COUNT(*)::integer AS n FROM payment_receipts WHERE payment_id='clip:receipt-clip-01'")).rows[0].n,1);
  assert.equal((await query("SELECT COUNT(*)::integer AS n FROM customer_notifications WHERE pedido_id=$1",[clipOrder])).rows[0].n,1);

  // Reservaciones: los boletos QR no se habilitan hasta que Clip aprueba.
  const clipReservationId = randomUUID();
  await query("INSERT INTO reservas(id,evento_id,usuario_id,nombre,email,lugares,total) VALUES($1,2,$2,'Prueba Clip',$3,1,35)",
    [clipReservationId,customerRecord.id,other.email]);
  const reservationCheckout = await call("/clip/checkout/reservation/" + clipReservationId,{
    method:"POST",cookie:otherCookie,
  });
  check(reservationCheckout,200);
  const reservationAttempt = reservationCheckout.body.paymentRequestId;
  assert.equal(clipCreates,2);
  assert.equal((await call("/my-reservations",{cookie:otherCookie})).body
    .find(r=>r.id===clipReservationId).estado,"pendiente");
  const reservationState = clipState.get(reservationAttempt);
  clipState.set(reservationAttempt,{...reservationState,status:"CHECKOUT_COMPLETED",receipt_no:"receipt-clip-02"});
  check(await call("/clip/verify/reservation/" + clipReservationId,{
    method:"POST",cookie:otherCookie,
  }),200);
  const clipReservation = (await call("/my-reservations",{cookie:otherCookie})).body.find(r=>r.id===clipReservationId);
  assert.equal(clipReservation.estado,"confirmada");
  assert.equal((await query("SELECT payment_id FROM reservas WHERE id=$1",[clipReservationId])).rows[0].payment_id,"clip:receipt-clip-02");
  // No dejan de funcionar los pagos anteriores de Mercado Pago.
  assert.equal((await query("SELECT estado FROM payment_receipts WHERE payment_id='123456'")).rows[0].estado,"approved");
  globalThis.fetch = previousFetch;
  delete process.env.CLIP_API_KEY;
  delete process.env.CLIP_API_SECRET;

  for (let i = 0; i < 10; i++)
    check(
      await call("/login", {
        method: "POST",
        body: { email: other.email, password: "wrong" },
      }),
      401,
    );
  check(await call("/login", { method: "POST", body: other }), 429);
  const bad = await httpFetch(base + "/logout", {
    method: "POST",
    headers: { Origin: "https://evil.example", Cookie: c },
  });
  assert.equal(bad.status, 403);
  console.log(
    "PASS: migrations twice; consent; hash; session/roles; shipping compatibility; configurable rates; integer-cent discounts; gallery; canonical quote; aggregate stock rollback; idempotent orders; package stock/cancellation; private clients; random hashed single-use QR; event/payment restrictions; Mercado Pago redirect, signature, amount, ownership and replay; persistent login limit; origin checks.",
  );
} finally {
  globalThis.fetch = httpFetch;
  server.close();
  await pg.close();
  await pool.end();
}
