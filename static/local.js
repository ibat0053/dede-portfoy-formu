/* DEDE GAYRİMENKUL — sunucusuz (statik) çalışma çekirdeği.
 *
 * Statik yayında (Netlify) sunucu yoktur: form verisi hiçbir sunucuya gönderilmez. Bu dosya app.js'in
 * kullandığı /api/... uçlarını tarayıcı içinde taklit eder:
 *   - alan tanımları ve adres listeleri: meta.json ve address/*.json (statik dosyalar, göreli yollar:
 *     site bir alt klasörden de yayınlanabilir, ör. GitHub Pages /dede-portfoy-formu/)
 *   - taslaklar: localStorage (yalnız bu cihaz), 30 gün sonra silinir
 *   - kesin kayıt: app/validation.py ile aynı kurallarla doğrulama, PDF (pdf-lib), data.json,
 *     SHA-256 manifest ve ZIP üretimi; dosyalar IndexedDB'de (yalnız bu cihaz) tutulur
 * Paket biçimi sunucu sürümüyle aynıdır; bilgisayardaki içe aktarma (localadmin/importer.py) paketi yeniden doğrular.
 */
"use strict";
window.DEDE_LOCAL = (() => {
  const DRAFT_PREFIX = "dede_taslak_";
  const FILE_NAMES = ["form.pdf", "data.json", "manifest.json"];
  const NO_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32 (I, L, O, U yok)
  const TZ_OFFSET_MIN = 180; // Europe/Istanbul: 2016'dan beri sabit UTC+3
  let meta = null, addrIndex = null;
  const provCache = {};

  class ApiErr extends Error {
    constructor(status, message, errors) { super(message); this.status = status; this.data = { error: message, errors }; }
  }

  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new ApiErr(r.status, "Dosya yüklenemedi: " + url);
    return r.json();
  }
  async function loadMeta() { meta = meta || await getJSON("meta.json"); return meta; }
  async function provinceIndex() { addrIndex = addrIndex || await getJSON("address/index.json"); return addrIndex; }
  async function province(il) {
    const idx = await provinceIndex();
    const p = idx.provinces.find((x) => x.name === il);
    if (!p) return null;
    provCache[il] = provCache[il] || await getJSON(`address/${p.file}`);
    return provCache[il];
  }

  // ---------- zaman, kimlik ----------
  function localIso(d = new Date()) {
    const t = new Date(d.getTime() + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 19);
    return `${t}+03:00`;
  }
  function randomToken(bytes = 32) {
    const a = crypto.getRandomValues(new Uint8Array(bytes));
    return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function uuid4() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const a = crypto.getRandomValues(new Uint8Array(16));
    a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
    const h = [...a].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  /** Sunucusuz sıra numarası verilemez: DG-YYYY-XXXXXX (6 karakter base32, ~1 milyar olasılık). */
  function portfolioNo(year) {
    const a = crypto.getRandomValues(new Uint8Array(6));
    return `DG-${year}-${[...a].map((x) => NO_ALPHABET[x & 31]).join("")}`;
  }

  // ---------- doğrulama (app/validation.py ile aynı kurallar) ----------
  const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
  const FLOOR_INT = /^-?[0-9]{1,3}$/;
  const FLOOR_TEXT = /^[0-9A-Za-zÇĞİÖŞÜÂÎÛçğıöşüâîû .,/+-]{1,30}$/;
  const fmtNum = (n) => (Number.isInteger(n) ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".") : String(n));
  const fail = (m) => { const e = new Error(m); e.isField = true; throw e; };

  /** parse_decimal: "1.250.000,50", "1250000.5", "1.250" (binlik) → {whole, frac} veya hata */
  function parseDecimal(raw) {
    if (typeof raw === "boolean") fail("Geçerli bir sayı girin.");
    let s = String(raw).trim().replace(/[  ]/g, "");
    if (!s || !/^[0-9.,]+$/.test(s)) fail("Geçerli bir sayı girin.");
    if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
    else if (s.includes(",")) { if ((s.match(/,/g) || []).length > 1) fail("Geçerli bir sayı girin."); s = s.replace(",", "."); }
    else if ((s.match(/\./g) || []).length > 1 || /^[0-9]{1,3}\.[0-9]{3}$/.test(s)) s = s.replace(/\./g, "");
    const parts = s.split(".");
    if (parts.length > 2) fail("Geçerli bir sayı girin.");
    let [whole, frac = ""] = parts;
    if (!whole && !frac) fail("Geçerli bir sayı girin.");
    whole = (whole || "0").replace(/^0+(?=\d)/, "");
    return { whole, frac };
  }
  const decimalStr = ({ whole, frac }) => { const f = frac.replace(/0+$/, ""); return f ? `${whole}.${f}` : whole; };

  function normalizePhone(raw) {
    const s = String(raw || "").replace(/[\s().-]/g, "");
    let rest;
    if (s.startsWith("+")) {
      if (s.startsWith("+90")) rest = s.slice(3);
      else return /^\+[1-9][0-9]{7,14}$/.test(s) ? s : null;
    } else if (s.startsWith("90") && s.length === 12) rest = s.slice(2);
    else if (s.startsWith("0") && s.length === 11) rest = s.slice(1);
    else rest = s;
    return /^[2-58][0-9]{9}$/.test(rest) ? "+90" + rest : null;
  }
  function floorNumber(v) {
    if (FLOOR_INT.test(v)) return parseInt(v, 10);
    const low = v.toLocaleLowerCase("tr-TR");
    if (["zemin", "giriş", "bahçe", "yüksek giriş"].some((p) => low.startsWith(p))) return 0;
    if (["bodrum", "kot"].some((p) => low.startsWith(p))) return -1;
    return null;
  }
  function cleanText(value, f, multiline = false) {
    if (typeof value !== "string" && !Number.isInteger(value)) fail("Metin bekleniyor.");
    let s = String(value);
    if (CONTROL.test(s) || (!multiline && /[\n\r]/.test(s))) fail("Geçersiz karakter içeriyor.");
    s = s.replace(/\r\n/g, "\n").trim();
    if (!multiline) s = s.replace(/\s+/g, " ");
    if (f.max_length && [...s].length > f.max_length) fail(`En fazla ${f.max_length} karakter olabilir.`);
    if (s && f.min_length && [...s].length < f.min_length) fail(`En az ${f.min_length} karakter olmalı.`);
    if (s && f.pattern && !new RegExp(`^(?:${f.pattern.replace(/^\^|\$$/g, "")})$`, "u").test(s)) fail("Geçersiz biçim.");
    return s;
  }
  function cleanValue(f, value) {
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
    const t = f.type;
    if (f.source === "address") return cleanText(value, { max_length: f.max_length || 100 }) || null;
    if (t === "text" || t === "tel" || t === "floor") {
      const s = cleanText(value, f);
      if (!s) return null;
      if (t === "tel") { const p = normalizePhone(s); if (!p) fail("Geçerli bir telefon numarası girin (örn. 0532 123 45 67)."); return p; }
      if (t === "floor") {
        if (!(FLOOR_INT.test(s) || FLOOR_TEXT.test(s))) fail("Kat bilgisi sayı veya kısa metin olmalı (örn. 3, Bodrum, Giriş).");
        if (FLOOR_INT.test(s) && !(parseInt(s, 10) >= -10 && parseInt(s, 10) <= 150)) fail("Kat -10 ile 150 arasında olmalı.");
      }
      return s;
    }
    if (t === "textarea") return cleanText(value, f, true) || null;
    if (t === "select" || t === "tristate") { if (!f.options.includes(value)) fail("Listeden bir seçenek seçin."); return value; }
    if (t === "integer") {
      const s = String(value).trim();
      if (typeof value === "boolean" || !/^[+-]?[0-9]+$/.test(s)) fail("Tam sayı girin.");
      const n = parseInt(s, 10);
      if (f.min !== undefined && n < f.min) fail(`En az ${fmtNum(f.min)} olmalı.`);
      if (f.max !== undefined && n > f.max) fail(`En fazla ${fmtNum(f.max)} olabilir.`);
      return n;
    }
    if (t === "decimal") {
      const d = parseDecimal(value);
      const scale = f.scale === undefined ? 2 : f.scale;
      if (d.frac.length > scale) fail(`En fazla ${scale} ondalık basamak girilebilir.`);
      const num = Number(decimalStr(d));
      if (f.min !== undefined && num < f.min) fail(`En az ${fmtNum(f.min)} olmalı.`);
      if (f.max !== undefined && num > f.max) fail(`En fazla ${fmtNum(f.max)} olabilir.`);
      return decimalStr(d);
    }
    if (t === "date") {
      const s = String(value);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      const dt = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      if (!m || dt.getUTCMonth() !== +m[2] - 1 || dt.getUTCDate() !== +m[3]) fail("Tarih GG.AA.YYYY biçiminde olmalı.");
      if (+m[1] < 2000 || +m[1] > 2100) fail("Tarih 2000-2100 arasında olmalı.");
      return s;
    }
    fail("Bilinmeyen alan tipi.");
  }

  async function validateSubmission(payload, partial = false) {
    const M = await loadMeta();
    if (!payload || typeof payload !== "object") throw new ApiErr(422, "Geçersiz istek.", { _form: "Geçersiz istek." });
    const errors = {};
    const tx = payload.transaction, pt = payload.property_type;
    if (!(tx in M.transactions)) errors.transaction = "Satılık veya kiralık seçin.";
    if (!(pt in M.property_types)) errors.property_type = "Mülk türünü seçin.";
    if (Object.keys(errors).length) {
      if (partial) return { transaction: tx in M.transactions ? tx : null, property_type: pt in M.property_types ? pt : null, fields: {}, field_status: {} };
      throw new ApiErr(422, "Formda düzeltilmesi gereken alanlar var.", errors);
    }
    const rawFields = payload.fields || {}, rawStatus = payload.field_status || {};
    const clean = {}, status = {};
    for (const n of M.combinations[`${tx}:${pt}`]) {
      const f = M.fields[n];
      if (rawStatus[n] === "bilinmiyor" && f.unknown) { clean[n] = null; status[n] = "bilinmiyor"; continue; }
      try {
        const v = cleanValue(f, rawFields[n]);
        clean[n] = v;
        if (v === null && f.required) errors[n] = "Bu alan zorunludur.";
      } catch (e) {
        if (!e.isField) throw e;
        errors[n] = e.message; clean[n] = null;
      }
    }
    await validateAddress(clean, rawStatus, status, errors);
    for (const r of (partial ? [] : M.cross_rules)) {   // taslakta uygulanmaz: yazılan değer korunur
      if (!(r.a in clean) || !(r.b in clean)) continue;
      const va = clean[r.a], vb = clean[r.b];
      if (r.rule === "lte" && va !== null && vb !== null && Number(va) > Number(vb)) { if (!errors[r.a]) errors[r.a] = r.message; }
      else if (r.rule === "both_or_none" && (va === null) !== (vb === null)) { const k = va === null ? r.a : r.b; if (!errors[k]) errors[k] = r.message; }
      else if (r.rule === "floor_lte" && va !== null && vb !== null) {
        const fn = floorNumber(String(va));
        if (fn !== null && fn > parseInt(vb, 10) && !errors[r.a]) errors[r.a] = r.message;
      }
    }
    if (partial) {
      for (const n of Object.keys(errors)) if (n in clean) { clean[n] = null; delete status[n]; }
      return { transaction: tx, property_type: pt, fields: clean, field_status: status };
    }
    if (Object.keys(errors).length) throw new ApiErr(422, "Formda düzeltilmesi gereken alanlar var.", errors);
    return { transaction: tx, property_type: pt, fields: clean, field_status: status };
  }

  async function validateAddress(clean, rawStatus, status, errors) {
    const il = clean.il, ilce = clean.ilce, mah = clean.mahalle;
    const idx = await provinceIndex().catch(() => null);
    if (!idx) { for (const k of ["il", "ilce", "mahalle"]) if (clean[k]) status[k] = "manuel"; return; }
    if (il && !idx.provinces.some((p) => p.name === il)) { errors.il = "İl listede bulunamadı."; return; }
    const p = il ? await province(il) : null;
    if (il && ilce && !(p && ilce in p.districts)) { errors.ilce = "İlçe seçilen ile ait değil."; return; }
    if (il && ilce && mah) {
      if ((p.districts[ilce] || []).includes(mah)) return;
      if (rawStatus.mahalle === "manuel") status.mahalle = "manuel";
      else errors.mahalle = "Mahalle listede yok. 'Listede yok' seçeneğiyle elle girin.";
    }
  }

  // ---------- kalıcı depolama (yalnız bu cihaz) ----------
  const draftKey = (token) => DRAFT_PREFIX + token;
  function loadDraft(token) {
    if (!token) return null;
    try { return JSON.parse(localStorage.getItem(draftKey(token)) || "null"); } catch (_) { return null; }
  }
  function saveDraftRow(d) { localStorage.setItem(draftKey(d.token), JSON.stringify(d)); }
  function expiryFrom(now) { return new Date(now.getTime() + (meta.draft_expiry_days || 30) * 86400000).toISOString(); }

  let dbp = null;
  function db() {
    if (!("indexedDB" in window)) return Promise.resolve(null);
    dbp = dbp || new Promise((res) => {
      const r = indexedDB.open("dede_portfoy", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("files");
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    });
    return dbp;
  }
  const memFiles = new Map(); // IndexedDB kullanılamazsa (ör. gizli sekme) yalnız oturum boyunca
  async function idb(mode, fn) {
    const d = await db();
    if (!d) return fn(null);
    return new Promise((res, rej) => {
      const tx = d.transaction("files", mode);
      const req = fn(tx.objectStore("files"));
      tx.oncomplete = () => res(req && req.result);
      tx.onerror = () => rej(tx.error);
    });
  }
  async function putFiles(key, files) {
    memFiles.set(key, files);
    try { await idb("readwrite", (s) => s && s.put(files, key)); } catch (_) { /* bellekte kalır */ }
  }
  async function getFiles(key) {
    try { const v = await idb("readonly", (s) => s && s.get(key)); if (v) return v; } catch (_) { /* yoksay */ }
    return memFiles.get(key) || null;
  }
  async function deleteFiles(key) {
    memFiles.delete(key);
    try { await idb("readwrite", (s) => s && s.delete(key)); } catch (_) { /* yoksay */ }
  }

  /** Süresi dolan taslakları ve dosyalarını siler (KVKK: cihazda gereksiz veri tutulmaz). */
  async function purgeExpired() {
    const now = Date.now();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      let d = null;
      try { d = JSON.parse(localStorage.getItem(k)); } catch (_) { /* bozuk kayıt */ }
      if (!d || Date.parse(d.expires_at) < now) {
        localStorage.removeItem(k);
        for (const r of (d && d.records) || []) await deleteFiles(`${r.id}:${r.revision}`);
      }
    }
  }

  function recordView(r) {
    return { id: r.id, portfolio_no: r.portfolio_no, revision: r.revision, submitted_at: r.submitted_at,
      zip_name: r.zip_name, files: [...FILE_NAMES, r.zip_name], envelope: r.envelope };
  }
  function currentDraft(token, allowSubmitted = true) {
    const d = loadDraft(token);
    if (!d) throw new ApiErr(401, "Bu cihazda kayıtlı taslak bulunamadı.");
    if (Date.parse(d.expires_at) < Date.now()) {
      localStorage.removeItem(draftKey(token));
      throw new ApiErr(410, "Bu taslağın süresi dolmuş. Lütfen yeni form başlatın.");
    }
    if (d.status === "submitted" && !allowSubmitted) throw new ApiErr(409, "Bu form zaten gönderildi.");
    return d;
  }
  const stepOf = (s) => (Number.isInteger(s) && s >= 1 && s <= 5 ? s : 1);

  // ---------- çıktılar ----------
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
    return v;
  }
  const jsonBytes = (obj) => new TextEncoder().encode(JSON.stringify(sortKeys(obj), null, 2) + "\n");
  async function sha256Hex(bytes) {
    const h = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  /** Sıkıştırmasız (STORE) ZIP; sabit tarih 2026-01-01 00:00 (sunucu sürümüyle aynı). */
  function makeZip(entries) {
    const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1, DOS_TIME = 0;
    const enc = new TextEncoder();
    const chunks = [], central = [];
    let offset = 0;
    for (const [name, data] of entries) {
      const nb = enc.encode(name), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0, true); h.setUint16(8, 0, true);
      h.setUint16(10, DOS_TIME, true); h.setUint16(12, DOS_DATE, true); h.setUint32(14, crc, true);
      h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
      chunks.push(new Uint8Array(h.buffer), nb, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0, true); c.setUint16(10, 0, true);
      c.setUint16(12, DOS_TIME, true); c.setUint16(14, DOS_DATE, true); c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true);
      c.setUint16(30, 0, true); c.setUint16(32, 0, true); c.setUint16(34, 0, true); c.setUint16(36, 0, true);
      c.setUint32(38, 0, true); c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), nb);
      offset += 30 + nb.length + data.length;
    }
    const csize = central.reduce((s, x) => s + x.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
    e.setUint32(12, csize, true); e.setUint32(16, offset, true);
    const parts = [...chunks, ...central, new Uint8Array(e.buffer)];
    const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
    let p = 0; for (const x of parts) { out.set(x, p); p += x.length; }
    return out;
  }

  const loaded = {};
  function loadScript(src) {
    loaded[src] = loaded[src] || new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = src; s.onload = res; s.onerror = () => rej(new Error("PDF bileşeni yüklenemedi. İnternet bağlantınızı kontrol edin."));
      document.head.append(s);
    });
    return loaded[src];
  }
  async function bytesOf(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error("Dosya yüklenemedi: " + url);
    return new Uint8Array(await r.arrayBuffer());
  }

  // Türkçe gösterim (app/formatting.py ile aynı)
  const MONEY = new Set(["fiyat", "aidat", "depozito", "kira_getirisi"]);
  const curLabel = (c) => ({ TRY: "TL" })[c] || c || "";  // kayıtta TRY, gösterimde TL
  const SECTIONS = { 2: "Konum", 3: "Teknik özellikler", 4: "Fiyat ve iletişim" };
  function trNumber(v) {
    let s = String(v), sign = "";
    if (s.startsWith("-")) { sign = "-"; s = s.slice(1); }
    const [w, f = ""] = s.split(".");
    const fr = f.replace(/0+$/, "");
    return sign + w.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (fr ? "," + fr : "");
  }
  function trDateTime(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
    return m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : iso;
  }
  function displayValue(name, value, env) {
    const st = (env.field_status || {})[name];
    if (value === null || value === undefined) return st === "bilinmiyor" ? "Bilinmiyor" : "—";
    const f = meta.fields[name];
    if (f.type === "decimal" || f.type === "integer") {
      const t = trNumber(value);
      if (MONEY.has(name)) {
        const cur = name === "aidat" || name === "kira_getirisi" ? "TL" : curLabel(env.fields.para_birimi);
        return `${t} ${cur}`.trim();
      }
      return `${t} ${f.unit || ""}`.trim();
    }
    if (f.type === "date") { const [y, m, d] = String(value).split("-"); return `${d}.${m}.${y}`; }
    let text = name === "para_birimi" ? curLabel(value) : String(value);
    if (name === "mahalle" && st === "manuel") text += " (manuel giriş)";
    return text;
  }
  function sectionedRows(env) {
    const tx = env.transaction;
    const out = [["İşlem ve tür", [["İşlem", meta.transactions[tx]], ["Mülk türü", meta.property_types[env.property_type]]]]];
    const byStep = {};
    for (const name of meta.combinations[`${tx}:${env.property_type}`]) {
      if (!(name in env.fields)) continue;
      const f = meta.fields[name];
      (byStep[f.step] = byStep[f.step] || []).push([f[`label_${tx}`] || f.label, displayValue(name, env.fields[name], env)]);
    }
    for (const s of Object.keys(byStep).map(Number).sort()) out.push([SECTIONS[s], byStep[s]]);
    return out;
  }

  /** PDF: app/outputs.py render_pdf yerleşiminin tarayıcı karşılığı (A4, DejaVu Sans gömülü). */
  async function renderPdf(env) {
    await loadScript("static/vendor/pdf-lib.min.js");
    await loadScript("static/vendor/fontkit.umd.min.js");
    const { PDFDocument, rgb } = window.PDFLib;
    const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
    const NAVY = hex("#0B1F3A"), GOLD = hex("#C9A227"), LIGHT = hex("#F4F1E6"), GRID = hex("#D9D4C3"), GREY = hex("#555555"),
      SMALLC = hex("#444444"), WHITE = rgb(1, 1, 1), BLACK = hex("#000000");
    const mm = 72 / 25.4, W = 595.2756, H = 841.8898, L = 15 * mm, R = W - 15 * mm, TOP = H - 16 * mm, BOTTOM = 18 * mm;
    const doc = await PDFDocument.create();
    doc.registerFontkit(window.fontkit);
    const [reg, bold, logo] = await Promise.all([bytesOf("static/fonts/DejaVuSans.ttf"),
      bytesOf("static/fonts/DejaVuSans-Bold.ttf"), bytesOf("brand/logo.png").catch(() => null)]);
    const F = await doc.embedFont(reg, { subset: true }), B = await doc.embedFont(bold, { subset: true });
    const pno = env.portfolio_no, rev = String(env.revision).padStart(3, "0"), brand = meta.brand;
    const when = new Date(env.submitted_at);
    doc.setTitle(`${pno} v${rev}`); doc.setAuthor(brand); doc.setSubject("Portföy kayıt formu"); doc.setCreator(brand);
    doc.setProducer("DEDE Portföy Formu (pdf-lib)"); doc.setCreationDate(when); doc.setModificationDate(when);

    let page, y;
    const pages = [];
    function newPage() {
      page = doc.addPage([W, H]); pages.push(page); y = TOP;
      page.drawRectangle({ x: 0, y: H - 8 * mm, width: W, height: 8 * mm, color: NAVY });
      page.drawRectangle({ x: 0, y: H - 9.2 * mm, width: W, height: 1.2 * mm, color: GOLD });
    }
    function wrap(text, font, size, width) {
      const lines = [];
      for (const para of String(text).split("\n")) {
        let cur = "";
        for (const word of para.split(/(\s+)/)) {
          if (!word) continue;
          const test = cur + word;
          if (font.widthOfTextAtSize(test, size) <= width) { cur = test; continue; }
          if (cur.trim()) lines.push(cur.trimEnd());
          cur = word.trimStart();
          while (cur && font.widthOfTextAtSize(cur, size) > width) { // tek uzun kelime: karakterden böl
            let i = cur.length;
            while (i > 1 && font.widthOfTextAtSize(cur.slice(0, i), size) > width) i--;
            lines.push(cur.slice(0, i)); cur = cur.slice(i);
          }
        }
        lines.push(cur.trimEnd());
      }
      return lines;
    }
    const text = (s, x, yy, font, size, color) => page.drawText(s, { x, y: yy, font, size, color });
    newPage();

    // başlık: logo + form adı
    if (logo) {
      const img = await doc.embedPng(logo);
      const w = 45 * mm, h = w * img.height / img.width;
      page.drawImage(img, { x: L + 2, y: y - h - 2, width: w, height: h });
      text("Portföy Kayıt Formu", L + 90 * mm + 6, y - h / 2 - 6, B, 17, NAVY);
      y -= h + 4 + 2 * mm;
    } else {
      text(brand, L + 6, y - 20, B, 17, NAVY); y -= 28 + 2 * mm;
    }

    // portföy no / sürüm / tarih / kimlik kutusu
    const cols = [28, 62, 28, 62].map((v) => v * mm);
    const metaRows = [[["Portföy no", B, 9.5, NAVY], [pno, F, 9.5, BLACK], ["Sürüm", B, 9.5, NAVY], [rev, F, 9.5, BLACK]],
      [["Kayıt tarihi", B, 9.5, NAVY], [trDateTime(env.submitted_at), F, 9.5, BLACK], ["Kayıt kimliği", B, 9.5, NAVY], [env.id, F, 7.5, SMALLC]]];
    const rowH = (cells) => Math.max(...cells.map(([s, f, sz], i) => wrap(s, f, sz, cols[i] - 12).length * sz * 1.32)) + 9;
    const mh = metaRows.reduce((s, r) => s + rowH(r), 0);
    page.drawRectangle({ x: L, y: y - mh, width: R - L, height: mh, color: LIGHT, borderColor: GOLD, borderWidth: 0.6 });
    for (const r of metaRows) {
      const h = rowH(r); let x = L;
      r.forEach(([s, f, sz, c], i) => {
        wrap(s, f, sz, cols[i] - 12).forEach((ln, k) => text(ln, x + 6, y - 5 - sz - k * sz * 1.32, f, sz, c));
        x += cols[i];
      });
      y -= h;
    }
    y -= 4 * mm;

    // bölüm tabloları
    const lw = 55 * mm, vw = 125 * mm, SZ = 9.5, LH = 12.5;
    function sectionHeader(title) {
      const h = 21;
      page.drawRectangle({ x: L, y: y - h, width: R - L, height: h, color: NAVY });
      page.drawRectangle({ x: L, y: y - h - 1.2, width: R - L, height: 1.2, color: GOLD });
      text(title, L + 6, y - 15, B, 11.5, WHITE);
      y -= h + 1.2;
    }
    for (const [title, rows] of sectionedRows(env)) {
      if (y - 22 - 20 < BOTTOM) newPage();
      sectionHeader(title);
      rows.forEach(([k, v], idx) => {
        const kl = wrap(k, B, SZ, lw - 12), vl = wrap(v, F, SZ, vw - 12);
        const h = Math.max(kl.length, vl.length) * LH + 8;
        if (y - h < BOTTOM) { newPage(); sectionHeader(title); }
        const bg = idx % 2 ? LIGHT : WHITE;
        page.drawRectangle({ x: L, y: y - h, width: lw, height: h, color: bg, borderColor: GRID, borderWidth: 0.3 });
        page.drawRectangle({ x: L + lw, y: y - h, width: vw, height: h, color: bg, borderColor: GRID, borderWidth: 0.3 });
        kl.forEach((ln, i) => text(ln, L + 6, y - 4 - SZ - i * LH + 1, B, SZ, NAVY));
        vl.forEach((ln, i) => text(ln, L + lw + 6, y - 4 - SZ - i * LH + 1, F, SZ, BLACK));
        y -= h;
      });
      y -= 4 * mm;
    }

    // KVKK ve dipnot
    const small = (s) => wrap(s, F, 7.5, R - L - 12);
    const kv = [`Aydınlatma metni sürümü: ${env.notice_version || "—"} · Mülk sahibinin bilgilendirildiği onayı: ` +
      `${env.notice_ack_at ? trDateTime(env.notice_ack_at) : "—"}`, "Bu onay açık rıza yerine geçmez.",
    "", "Bu belge aynı kayıt anlık görüntüsünden üretilen data.json ile birlikte geçerlidir. SHA256 manifest bütünlük " +
      "kontrolüdür; elektronik imza değildir. İmar ve kredi bilgileri beyan niteliğindedir."].flatMap(small);
    if (y - 16 - kv.length * 9.5 < BOTTOM) newPage();
    text("KVKK aydınlatma", L + 6, y - SZ, B, SZ, NAVY); y -= LH + 2;
    for (const ln of kv) { if (ln) text(ln, L + 6, y - 7.5, F, 7.5, SMALLC); y -= 9.5; }

    pages.forEach((p, i) => {
      p.drawText(`${brand} · ${pno} · Sürüm ${rev}`, { x: L, y: 10 * mm, font: F, size: 7.5, color: GREY });
      const s = `Sayfa ${i + 1}`;
      p.drawText(s, { x: R - F.widthOfTextAtSize(s, 7.5), y: 10 * mm, font: F, size: 7.5, color: GREY });
    });
    return doc.save({ useObjectStreams: false });
  }

  async function buildPackage(env) {
    const data = jsonBytes(env);
    const pdf = await renderPdf(env);
    const files = { "data.json": data, "form.pdf": pdf };
    const mfiles = {};
    for (const n of Object.keys(files).sort()) mfiles[n] = { sha256: await sha256Hex(files[n]), bytes: files[n].length };
    const manifest = jsonBytes({ manifest_version: 1, algorithm: "SHA-256", id: env.id, portfolio_no: env.portfolio_no,
      revision: env.revision, submitted_at: env.submitted_at, files: mfiles,
      note: "Bütünlük kontrolüdür; imza veya kimlik doğrulama değildir." });
    const all = { "form.pdf": pdf, "data.json": data, "manifest.json": manifest };
    const zipName = `${env.portfolio_no}_v${String(env.revision).padStart(3, "0")}.zip`;
    all[zipName] = makeZip(FILE_NAMES.map((n) => [n, all[n]]));
    return { zipName, files: all };
  }

  // ---------- /api taklidi ----------
  function route(url) {
    const u = new URL(url, location.origin);
    return { path: u.pathname, q: u.searchParams };
  }
  async function api(method, url, body, token) {
    const M = await loadMeta();
    const { path, q } = route(url);
    if (method === "GET" && path === "/api/meta") { await purgeExpired(); return M; }
    if (method === "GET" && path === "/api/address/provinces") {
      const idx = await provinceIndex().catch(() => null);
      return { items: idx ? idx.provinces.map((p) => p.name) : [], available: !!idx };
    }
    if (method === "GET" && path === "/api/address/districts") {
      const p = await province(q.get("il"));
      if (!p) throw new ApiErr(404, "İl bulunamadı.");
      return { items: Object.keys(p.districts) };
    }
    if (method === "GET" && path === "/api/address/places") {
      const p = await province(q.get("il"));
      const items = p && p.districts[q.get("ilce")];
      if (!items) throw new ApiErr(404, "İlçe bulunamadı.");
      return { items };
    }
    if (method === "POST" && path === "/api/drafts") {
      const data = await validateSubmission((body && body.form) || {}, true);
      data.step = stepOf(body && body.step);
      const now = new Date();
      const d = { token: randomToken(), status: "draft", data, created_at: now.toISOString(), updated_at: now.toISOString(),
        expires_at: expiryFrom(now), records: [] };
      saveDraftRow(d);
      return { token: d.token, expires_at: d.expires_at };
    }
    if (method === "GET" && path === "/api/drafts/current") {
      const d = currentDraft(token);
      return { status: d.status, data: d.data, updated_at: d.updated_at, expires_at: d.expires_at, records: d.records.map(recordView) };
    }
    if (method === "PUT" && path === "/api/drafts/current") {
      const d = currentDraft(token, false);
      d.data = await validateSubmission((body && body.form) || {}, true);
      d.data.step = stepOf(body && body.step);
      const now = new Date();
      d.updated_at = now.toISOString(); d.expires_at = expiryFrom(now);
      saveDraftRow(d);
      return { saved: true, updated_at: d.updated_at, expires_at: d.expires_at };
    }
    if (method === "POST" && path === "/api/submit") return submit(body || {}, token);
    throw new ApiErr(404, "Bulunamadı.");
  }

  async function submit(body, token) {
    const d = currentDraft(token);
    if (body.notice_ack !== true) throw new ApiErr(422, "Mülk sahibinin aydınlatma metni hakkında bilgilendirildiğini onaylayın.", { notice_ack: "Onay gerekli." });
    if (body.notice_version !== meta.notice.version) throw new ApiErr(409, "Aydınlatma metni güncellendi. Sayfayı yenileyip tekrar okuyun.");
    const clean = await validateSubmission(body.form || {});
    const hash = JSON.stringify(sortKeys(clean));
    const last = d.records[d.records.length - 1];
    if (last && last.hash === hash) return { already: true, record: recordView(last) };
    if (last && body.revise !== true) throw new ApiErr(409, "Bu form zaten gönderildi. Düzeltme için yeni sürüm oluşturun.");
    const now = new Date(), local = localIso(now);
    const id = last ? last.id : uuid4();
    const pno = last ? last.portfolio_no : portfolioNo(local.slice(0, 4));
    const revision = last ? last.revision + 1 : 1;
    const env = { schema_version: 1, id, portfolio_no: pno, revision, transaction: clean.transaction,
      property_type: clean.property_type, submitted_at: local, fields: clean.fields, field_status: clean.field_status,
      notice_version: meta.notice.version, notice_ack_at: local, form_definitions_version: meta.version, source: "web_form" };
    const pkg = await buildPackage(env);
    await putFiles(`${id}:${revision}`, pkg.files);
    const rec = { id, portfolio_no: pno, revision, submitted_at: local, zip_name: pkg.zipName, envelope: env, hash };
    d.records.push(rec);
    d.status = "submitted";
    d.data = { ...clean, step: 5 };
    d.updated_at = now.toISOString();
    d.expires_at = expiryFrom(now);
    saveDraftRow(d);
    return { already: false, record: recordView(rec) };
  }

  const TYPES = { "form.pdf": "application/pdf", "data.json": "application/json", "manifest.json": "application/json" };
  async function file(token, revision, name) {
    const d = currentDraft(token);
    const r = d.records.find((x) => x.revision === revision);
    if (!r) throw new Error("Dosya bulunamadı.");
    const files = await getFiles(`${r.id}:${r.revision}`);
    if (!files || !files[name]) throw new Error("Dosya bu cihazda bulunamadı (süresi dolmuş veya silinmiş olabilir).");
    return new Blob([files[name]], { type: TYPES[name] || "application/zip" });
  }

  return { api, file, validateSubmission, normalizePhone, parseDecimal };
})();
