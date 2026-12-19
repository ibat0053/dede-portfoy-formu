/* DEDE GAYRİMENKUL — Portföy formu istemcisi (bağımlılıksız vanilla JS). */
"use strict";
(() => {
  const TOKEN_KEY = "dede_draft_token";
  const MANUAL = "__manuel__";
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids) if (k) n.append(k);
    return n;
  };

  const state = {
    meta: null, step: 1, transaction: null, property_type: null, fields: {}, status: {},
    token: null, saving: false, dirty: false, record: null, submittedStatus: null, revising: false,
    addressOk: true, lists: { il: [], ilce: [], mahalle: [] },
  };
  let saveTimer = null;

  // ---------- API ----------
  const LOCAL = window.DEDE_LOCAL || null;   // statik (sunucusuz) yayın: veriler yalnız bu cihazda işlenir
  async function api(method, url, body) {
    if (LOCAL) return LOCAL.api(method, url, body, state.token);
    const headers = { Accept: "application/json" };
    if (state.token) headers["X-Draft-Token"] = state.token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin", cache: "no-store" });
    let data = null;
    try { data = await res.json(); } catch (_) { /* yanıt JSON değil */ }
    if (!res.ok) { const e = new Error((data && data.error) || "Sunucu hatası"); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  // ---------- yardımcılar ----------
  const combo = () => (state.transaction && state.property_type ? state.meta.combinations[`${state.transaction}:${state.property_type}`] : []);
  const fdef = (n) => state.meta.fields[n];
  const label = (n) => (fdef(n)[`label_${state.transaction}`] || fdef(n).label);
  function payload() {
    const fields = {}, field_status = {};
    for (const n of combo()) {
      fields[n] = state.fields[n] === undefined ? null : state.fields[n];
      if (state.status[n]) field_status[n] = state.status[n];
    }
    return { transaction: state.transaction, property_type: state.property_type, fields, field_status };
  }
  function notify(msg, warn = false) {
    const b = $("#notice-bar");
    b.textContent = msg; b.hidden = !msg; b.classList.toggle("warn", warn);
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const a = crypto.getRandomValues(new Uint8Array(16));
    a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
    const h = [...a].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const fmtTime = (iso) => new Date(iso).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" });

  // ---------- adım 1 kartları ----------
  function buildCards() {
    for (const [name, opts] of [["transaction", state.meta.transactions], ["property_type", state.meta.property_types]]) {
      const grp = $(`#grp-${name}`);
      grp.textContent = "";
      for (const [value, text] of Object.entries(opts)) {
        const input = el("input", { type: "radio", name, value, id: `opt-${name}-${value}`, "aria-describedby": `err-${name}` });
        input.addEventListener("change", () => { state[name] = value; onChange(); renderDynamic(); });
        grp.append(el("label", { class: "card", for: `opt-${name}-${value}` }, input, el("span", { text })));
      }
    }
  }

  // ---------- dinamik alanlar ----------
  function renderDynamic() {
    for (const s of [2, 3, 4]) $(`#fields-${s}`).textContent = "";
    for (const n of combo()) {
      const f = fdef(n);
      $(`#fields-${f.step}`).append(renderField(n, f));
    }
    if (combo().length) refreshAddress(false);
    updateProgress();
  }

  function renderField(n, f) {
    const id = `f-${n}`;
    const wrap = el("div", { class: `field${f.type === "textarea" || n === "mahalle" ? " wide" : ""}`, id: `wrap-${n}` });
    const lab = el("label", { class: "lbl", for: id, text: label(n) });
    if (f.unit) lab.append(el("span", { class: "unit", text: ` (${f.unit})` }));
    if (f.required) lab.append(el("span", { class: "req", "aria-hidden": "true", text: " *" }));
    wrap.append(lab);
    const describedby = `err-${n}${f.help ? ` help-${n}` : ""}`;
    const common = { id, name: n, "aria-describedby": describedby, "aria-required": f.required ? "true" : null };
    let input;
    const value = state.fields[n] ?? "";
    if (f.source === "address") {
      input = el("select", common);
      input.addEventListener("change", () => onAddressChange(n, input.value));
    } else if (f.type === "select" || f.type === "tristate") {
      input = el("select", common, el("option", { value: "", text: "Seçiniz" }));
      for (const o of f.options) input.append(el("option", { value: o, text: n === "para_birimi" ? curLabel(o) : o }));
      input.value = value;
      input.addEventListener("change", () => setField(n, input.value));
    } else if (f.type === "textarea") {
      input = el("textarea", { ...common, maxlength: f.max_length, rows: 4 });
      input.value = value;
      input.addEventListener("input", () => setField(n, input.value));
    } else {
      const attrs = { ...common, type: "text" };
      if (f.type === "decimal") Object.assign(attrs, { inputmode: MONEY_INPUT.has(n) ? "numeric" : "decimal", autocomplete: "off" });
      if (f.type === "integer") Object.assign(attrs, { inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off" });
      if (f.type === "tel") Object.assign(attrs, { type: "tel", inputmode: "tel", autocomplete: "tel" });
      if (f.type === "date") attrs.type = "date";
      if (f.max_length) attrs.maxlength = f.max_length;
      if (n === "sahip_ad_soyad") attrs.autocomplete = "name";
      if (f.type === "floor") attrs.list = `dl-${n}`;
      input = el("input", attrs);
      if (MONEY_INPUT.has(n)) {           // fiyat yazılırken binlik noktalar: 1.250.000
        input.value = groupMoney(String(value));
        input.addEventListener("input", () => { liveGroup(input); setField(n, input.value); });
      } else {
        input.value = value;
        input.addEventListener("input", () => setField(n, input.value));
      }
    }
    wrap.append(input);
    if (f.type === "floor") {
      const dl = el("datalist", { id: `dl-${n}` });
      for (const s of f.suggestions || []) dl.append(el("option", { value: s }));
      wrap.append(dl);
    }
    if (n === "mahalle") {
      const manual = el("input", { type: "text", id: "f-mahalle-manual", maxlength: 100,
        "aria-label": "Mahalle / köy adı (elle giriş)", placeholder: "Mahalle veya köy adını yazın",
        "aria-describedby": "err-mahalle" });
      manual.addEventListener("input", () => setField("mahalle", manual.value));
      wrap.append(el("div", { class: "manual-wrap", id: "mahalle-manual-wrap", hidden: true }, manual));
    }
    if (f.unknown) {
      const cb = el("input", { type: "checkbox", id: `unk-${n}` });
      cb.checked = state.status[n] === "bilinmiyor";
      input.disabled = cb.checked;
      cb.addEventListener("change", () => {
        input.disabled = cb.checked;
        if (cb.checked) { state.status[n] = "bilinmiyor"; state.fields[n] = null; input.value = ""; clearError(n); }
        else delete state.status[n];
        onChange();
      });
      wrap.append(el("label", { class: "unknown", for: `unk-${n}` }, cb, el("span", { text: "Bilinmiyor" })));
    }
    if (f.help) wrap.append(el("p", { class: "field-help", id: `help-${n}`, text: f.help }));
    wrap.append(el("p", { class: "field-error", id: `err-${n}` }));
    return wrap;
  }

  function setField(n, v) { state.fields[n] = v; clearError(n); onChange(); }

  // ---------- adres ----------
  async function loadList(kind) {
    try {
      if (kind === "il") return (await api("GET", "/api/address/provinces")).items;
      if (kind === "ilce") return (await api("GET", `/api/address/districts?il=${encodeURIComponent(state.fields.il)}`)).items;
      return (await api("GET", `/api/address/places?il=${encodeURIComponent(state.fields.il)}&ilce=${encodeURIComponent(state.fields.ilce)}`)).items;
    } catch (e) {
      if (e.status && e.status !== 404) throw e;
      return null;
    }
  }

  function fillSelect(kind, items) {
    const sel = $(`#f-${kind}`);
    if (!sel) return;
    sel.textContent = "";
    sel.append(el("option", { value: "", text: kind === "mahalle" ? "Mahalle seçiniz" : "Seçiniz" }));
    for (const it of items || []) sel.append(el("option", { value: it, text: it }));
    if (kind === "mahalle") sel.append(el("option", { value: MANUAL, text: "Listede yok — elle gireceğim" }));
    const cur = state.fields[kind];
    const manual = kind === "mahalle" && state.status.mahalle === "manuel";
    sel.value = manual ? MANUAL : (items || []).includes(cur) ? cur : "";
    if (kind === "mahalle") {
      $("#mahalle-manual-wrap").hidden = !manual;
      if (manual) $("#f-mahalle-manual").value = cur || "";
    }
  }

  let addrSeq = 0;
  async function refreshAddress() {
    if (!$("#f-il")) return;
    const seq = ++addrSeq;                       // eski (geç gelen) yanıtlar yenisinin üzerine yazmasın
    try {
      const il = await loadList("il");
      const ilce = state.fields.il ? await loadList("ilce") : [];
      const mah = state.fields.il && state.fields.ilce ? await loadList("mahalle") : [];
      if (seq !== addrSeq) return;
      state.lists = { il, ilce, mahalle: mah };
      fillSelect("il", il);
      fillSelect("ilce", ilce);
      fillSelect("mahalle", mah);
      document.body.dataset.addr = `${state.fields.il || ""}|${state.fields.ilce || ""}|${(mah || []).length}`;
    } catch (e) {
      notify("Adres listesi yüklenemedi; mahalle bilgisini elle girebilirsiniz.", true);
    }
  }

  async function onAddressChange(kind, value) {
    clearError(kind);
    if (kind === "mahalle") {
      const manual = value === MANUAL;
      $("#mahalle-manual-wrap").hidden = !manual;
      if (manual) { state.status.mahalle = "manuel"; state.fields.mahalle = $("#f-mahalle-manual").value; $("#f-mahalle-manual").focus(); }
      else { delete state.status.mahalle; state.fields.mahalle = value; }
      onChange();
      return;
    }
    state.fields[kind] = value;
    if (kind === "il") { state.fields.ilce = ""; }
    state.fields.mahalle = ""; delete state.status.mahalle;   // il/ilçe değişince alt seviyeler sıfırlanır
    onChange();
    await refreshAddress();
  }

  // ---------- doğrulama (istemci; sunucu nihai karar verir) ----------
  function validateStep(step) {
    const errors = {};
    if (step === 1) {
      if (!state.transaction) errors.transaction = "Satılık veya kiralık seçin.";
      if (!state.property_type) errors.property_type = "Mülk türünü seçin.";
      return errors;
    }
    if (step === 5) {
      if (!$("#notice_ack").checked) errors.notice_ack = "Devam etmek için mülk sahibinin aydınlatma metni hakkında bilgilendirildiğini onaylayın.";
      return errors;
    }
    for (const n of combo()) {
      const f = fdef(n);
      if (f.step !== step || state.status[n] === "bilinmiyor") continue;
      const v = String(state.fields[n] ?? "").trim();
      if (!v) { if (f.required) errors[n] = "Bu alan zorunludur."; continue; }
      if (f.type === "integer" && !/^-?\d+$/.test(v)) errors[n] = "Tam sayı girin.";
      else if (f.type === "decimal" && !/^[0-9.,\s]+$/.test(v)) errors[n] = "Geçerli bir sayı girin.";
      else if (f.type === "tel" && v.replace(/\D/g, "").length < 10) errors[n] = "Geçerli bir telefon numarası girin (örn. 0532 123 45 67).";
      else if ((f.type === "integer") && f.min !== undefined && Number(v) < f.min) errors[n] = `En az ${f.min} olmalı.`;
      else if ((f.type === "integer") && f.max !== undefined && Number(v) > f.max) errors[n] = `En fazla ${f.max} olabilir.`;
    }
    // Alanlar arası kurallar (ör. net ≤ brüt) aynı adımda gösterilir; "Formu gönder"e kadar beklenmez
    const num = (x) => {
      let s = String(x ?? "").replace(/\s/g, "");
      if (!s || state.status === undefined) return null;
      if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
      else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
      const v = Number(s);
      return Number.isFinite(v) ? v : null;
    };
    const inCombo = new Set(combo());
    for (const r of state.meta.cross_rules || []) {
      if (!inCombo.has(r.a) || !inCombo.has(r.b) || errors[r.a] || errors[r.b]) continue;
      if (fdef(r.a).step !== step && fdef(r.b).step !== step) continue;
      if (state.status[r.a] === "bilinmiyor" || state.status[r.b] === "bilinmiyor") continue;
      const va = String(state.fields[r.a] ?? "").trim(), vb = String(state.fields[r.b] ?? "").trim();
      if (!va || !vb) continue;
      let bad = false;
      if (r.rule === "lte") { const a = num(va), b = num(vb); bad = a !== null && b !== null && a > b; }
      else if (r.rule === "floor_lte" && /^\d+$/.test(va) && /^\d+$/.test(vb)) bad = Number(va) > Number(vb);
      if (bad) errors[fdef(r.a).step === step ? r.a : r.b] = r.message;
    }
    return errors;
  }

  function clearError(n) {
    const e = $(`#err-${n}`); if (e) e.textContent = "";
    const i = $(`#f-${n}`); if (i) i.removeAttribute("aria-invalid");
  }
  function showErrors(errors) {
    const box = $("#error-summary");
    document.querySelectorAll(".field-error").forEach((p) => { p.textContent = ""; });
    document.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
    const names = Object.keys(errors);
    if (!names.length) { box.hidden = true; return; }
    const ul = el("ul");
    for (const n of names) {
      const target = $(`#f-${n}`) || $(`#opt-${n}-satilik`) || $(`#opt-${n}-daire`) || $(`#${n}`);
      const e = $(`#err-${n}`); if (e) e.textContent = errors[n];
      if (target) target.setAttribute("aria-invalid", "true");
      const name = state.meta.fields[n] ? label(n) : n === "notice_ack" ? "Aydınlatma onayı" : n === "transaction" ? "İşlem türü" : n === "property_type" ? "Mülk türü" : "Form";
      const a = el("a", { href: `#${target ? target.id : "main"}`, text: `${name}: ${errors[n]}` });
      a.addEventListener("click", (ev) => { ev.preventDefault(); if (target) target.focus(); });
      ul.append(el("li", {}, a));
    }
    box.textContent = "";
    box.append(el("strong", { text: "Lütfen aşağıdaki alanları kontrol edin:" }), ul);
    box.hidden = false;
    box.focus();
  }

  // ---------- adımlar ----------
  function updateProgress() {
    document.querySelectorAll("#progress-list li").forEach((li) => {
      const s = Number(li.dataset.step);
      li.classList.toggle("done", s < state.step);
      li.classList.toggle("current", s === state.step);
      if (s === state.step) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    $("#bar-fill").style.width = `${state.step * 20}%`;
    $("#progress-text").textContent = `Adım ${state.step} / 5`;
  }

  function goto(step, push = true, focus = true) {
    state.step = step;
    document.querySelectorAll(".step").forEach((s) => { s.hidden = Number(s.dataset.step) !== step; });
    $("#btn-back").hidden = step === 1;
    $("#btn-next").hidden = step === 5;
    $("#btn-submit").hidden = step !== 5;
    $("#btn-submit").textContent = state.revising ? "Düzeltmeyi gönder (yeni sürüm)" : "Formu gönder";
    if (step === 5) renderSummary();
    $("#error-summary").hidden = true;
    updateProgress();
    if (push) { history.pushState({ step }, "", location.pathname); state.dirty = true; }
    if (focus) $(`#h${step}`).focus();
    scheduleSave();
  }

  function next() {
    const errors = validateStep(state.step);
    if (Object.keys(errors).length) { showErrors(errors); return; }
    goto(Math.min(5, state.step + 1));
  }
  function back() { if (state.step > 1) history.back(); }

  window.addEventListener("popstate", (ev) => {
    if (!$("#result").hidden) return;
    const step = ev.state && ev.state.step ? ev.state.step : 1;
    goto(step, false);
  });

  // ---------- para alanları: canlı binlik ayırıcı ----------
  const MONEY_INPUT = new Set(["fiyat", "aidat", "depozito", "kira_getirisi"]);
  const curLabel = (c) => ({ TRY: "TL" })[c] || c || "";  // kayıtta TRY kalır, ekranda TL
  // "1250000" → "1.250.000"; virgülden sonrası (kuruş) en çok 2 hane. Sunucu/yerel doğrulama bu biçimi zaten kabul eder.
  function groupMoney(raw) {
    const t = String(raw).replace(/[^0-9,]/g, "");
    if (!t) return "";
    const i = t.indexOf(",");
    let whole = (i < 0 ? t : t.slice(0, i)).replace(/^0+(?=\d)/, "");
    const frac = i < 0 ? null : t.slice(i + 1).replace(/,/g, "").slice(0, 2);
    whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return frac === null ? whole : `${whole || "0"},${frac}`;
  }
  function liveGroup(input) {
    const before = input.value, caret = input.selectionStart ?? before.length;
    const digitsLeft = before.slice(0, caret).replace(/[^0-9,]/g, "").length;
    const after = groupMoney(before);
    if (after === before) return;
    input.value = after;
    let pos = 0, seen = 0;                   // imleç aynı rakamın arkasında kalsın
    while (pos < after.length && seen < digitsLeft) { if (/[0-9,]/.test(after[pos])) seen++; pos++; }
    try { input.setSelectionRange(pos, pos); } catch (_) { /* bazı tarayıcılar */ }
  }

  // ---------- özet ----------
  function displayValue(n) {
    const v = state.fields[n];
    if (state.status[n] === "bilinmiyor") return "Bilinmiyor";
    if (v === null || v === undefined || String(v).trim() === "") return "—";
    const f = fdef(n);
    let s = String(v);
    if (f.type === "decimal" || f.type === "integer") { const num = parseTr(s); if (num !== null) s = num; }
    if (f.unit && (f.type === "decimal" || f.type === "integer")) s += ` ${f.unit}`;
    if (n === "fiyat" || n === "depozito") s += ` ${curLabel(state.fields.para_birimi)}`;
    if (n === "para_birimi") s = curLabel(s);
    if (n === "mahalle" && state.status.mahalle === "manuel") s += " (manuel giriş)";
    if (f.type === "date") { const [y, m, d] = s.split("-"); s = `${d}.${m}.${y}`; }
    return s;
  }
  // Sunucudaki parse_decimal ile aynı kurallar: "1.250.000,50", "1250000.5", "1.250" (binlik)
  function parseTr(raw) {
    let t = String(raw).replace(/[\s\u00a0]/g, "");
    if (!/^[0-9.,]+$/.test(t)) return null;
    if (t.includes(",") && t.includes(".")) t = t.replace(/\./g, "").replace(",", ".");
    else if (t.includes(",")) { if ((t.match(/,/g) || []).length > 1) return null; t = t.replace(",", "."); }
    else if ((t.match(/\./g) || []).length > 1 || /^[0-9]{1,3}\.[0-9]{3}$/.test(t)) t = t.replace(/\./g, "");
    const [w, fr = ""] = t.split(".");
    if (!/^[0-9]+$/.test(w) || !/^[0-9]*$/.test(fr)) return null;
    const grouped = w.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const frac = fr.replace(/0+$/, "");
    return frac ? `${grouped},${frac}` : grouped;
  }
  function renderSummary() {
    const box = $("#summary");
    box.textContent = "";
    const groups = [[1, "İşlem ve tür", [["İşlem", state.meta.transactions[state.transaction]], ["Mülk türü", state.meta.property_types[state.property_type]]]]];
    for (const [s, title] of [[2, "Konum"], [3, "Teknik özellikler"], [4, "Fiyat ve iletişim"]]) {
      groups.push([s, title, combo().filter((n) => fdef(n).step === s).map((n) => [label(n), displayValue(n)])]);
    }
    for (const [s, title, rows] of groups) {
      const dl = el("dl");
      for (const [k, v] of rows) dl.append(el("dt", { text: k }), el("dd", { text: v }));
      const edit = el("button", { type: "button", text: "Düzenle", "aria-label": `${title} bölümünü düzenle` });
      edit.addEventListener("click", () => goto(s));
      box.append(el("section", {}, el("h4", {}, el("span", { text: title }), edit), dl));
    }
  }

  // ---------- taslak kaydı ----------
  function onChange() { state.dirty = true; scheduleSave(); }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 900);
  }
  async function saveDraft() {
    if (!state.dirty || state.saving || !state.meta || (state.submittedStatus && !state.revising)) return;
    if (!state.transaction && !Object.keys(state.fields).length) return;
    state.saving = true; state.dirty = false;
    const body = { form: payload(), step: state.step };
    try {
      if (!state.token) {
        const r = await api("POST", "/api/drafts", body);
        state.token = r.token;
        localStorage.setItem(TOKEN_KEY, r.token);
        showResume(r.expires_at);
      } else if (!state.submittedStatus) {
        const r = await api("PUT", "/api/drafts/current", body);
        showResume(r.expires_at);
      }
    } catch (e) {
      state.dirty = true;
      if (e.status === 401 || e.status === 410) { forgetToken(); notify(e.message, true); }
      else $("#save-state").textContent = "Otomatik kayıt şu an yapılamadı; bilgileriniz bu sayfada duruyor.";
    } finally { state.saving = false; }
  }
  function showResume(expiresAt) {
    $("#resume-box").hidden = false;
    if (LOCAL) {
      $("#resume-box .resume-row").hidden = true;
      $("#resume-intro").textContent = "Taslak bu telefonda otomatik kaydediliyor. Sayfayı kapatsanız da aynı telefon ve tarayıcıdan açınca kaldığınız yerden devam edersiniz.";
      $("#save-state").textContent = `Son kayıt: ${fmtTime(new Date().toISOString())} · Taslak ${fmtTime(expiresAt)} tarihine kadar saklanır.`;
      return;
    }
    $("#resume-link").value = `${location.origin}/#devam=${state.token}`;
    $("#save-state").textContent = `Taslak kaydedildi (${fmtTime(new Date().toISOString())}). Son geçerlilik: ${fmtTime(expiresAt)}`;
  }
  function forgetToken() { state.token = null; localStorage.removeItem(TOKEN_KEY); $("#resume-box").hidden = true; }

  function applyData(d) {
    state.transaction = d.transaction || null;
    state.property_type = d.property_type || null;
    state.fields = { ...state.meta.defaults, ...(d.fields || {}) };
    for (const k of Object.keys(state.fields)) if (state.fields[k] === null) state.fields[k] = "";
    state.status = { ...(d.field_status || {}) };
    for (const name of ["transaction", "property_type"]) {
      const r = state[name] && $(`#opt-${name}-${state[name]}`);
      if (r) r.checked = true;
    }
    renderDynamic();
  }

  async function resume() {
    try {
      const d = await api("GET", "/api/drafts/current");
      applyData(d.data);
      if (d.status === "submitted" && d.records.length) {
        state.submittedStatus = "submitted";
        showResult(d.records[d.records.length - 1]);
        if (localStorage.getItem(SENT_KEY) === state.record.portfolio_no) showSent();  // zaten gönderilmiş
      } else {
        notify("Taslağınız geri yüklendi. Kaldığınız yerden devam edebilirsiniz.");
        showResume(d.expires_at);
        goto(d.data.step || 1, false, false);
        history.replaceState({ step: state.step }, "", location.pathname);
      }
    } catch (e) {
      forgetToken();
      notify(e.status === 410 ? "Taslağın süresi dolmuş. Yeni bir form başlattık." :
        e.status === 401 ? "Devam bağlantısı geçersiz. Yeni bir form başlattık." : "Taslak yüklenemedi.", true);
      applyData({});
      goto(1, false, false);
    }
  }

  // ---------- gönderim ----------
  let idemKey = null;
  async function submit(ev) {
    ev.preventDefault();
    const errors = validateStep(5);
    if (Object.keys(errors).length) { showErrors(errors); return; }
    const btn = $("#btn-submit");
    if (btn.disabled) return;           // çift tıklama koruması
    btn.disabled = true; btn.textContent = LOCAL ? "Dosyalar hazırlanıyor…" : "Gönderiliyor…";
    clearTimeout(saveTimer);
    try {
      if (!state.token) { state.dirty = true; await saveDraft(); }
      if (!state.token) throw new Error("Taslak oluşturulamadı.");
      idemKey = idemKey || uuid();
      const r = await api("POST", "/api/submit", { form: payload(), notice_ack: true,
        notice_version: state.meta.notice.version, idempotency_key: idemKey, revise: state.revising });
      idemKey = null; state.revising = false; state.submittedStatus = "submitted";
      showResult(r.record);
    } catch (e) {
      if (e.status === 422 && e.data && e.data.errors) {
        const errs = e.data.errors;
        const first = Object.keys(errs).map((n) => (state.meta.fields[n] ? fdef(n).step : 1)).sort()[0];
        if (first && first !== 5) goto(first);
        showErrors(errs);
      } else { idemKey = null; showErrors({ _form: e.message }); }
    } finally {
      btn.disabled = false;
      btn.textContent = state.revising ? "Düzeltmeyi gönder (yeni sürüm)" : "Formu gönder";
    }
  }

  // ---------- sonuç, indirme ve paylaşım ----------
  async function fetchFile(name) {
    const r = state.record;
    let blob;
    if (LOCAL) blob = await LOCAL.file(state.token, r.revision, name);
    else {
      const res = await fetch(`/api/files/${r.revision}/${encodeURIComponent(name)}`, { headers: { "X-Draft-Token": state.token }, cache: "no-store" });
      if (!res.ok) throw new Error("Dosya indirilemedi.");
      blob = await res.blob();
    }
    const fname = name.endsWith(".zip") ? name : `${r.portfolio_no}_v${String(r.revision).padStart(3, "0")}_${name}`;
    return new File([blob], fname, { type: blob.type });
  }
  async function download(name) {
    try {
      const f = await fetchFile(name);
      const url = URL.createObjectURL(f);
      const a = el("a", { href: url, download: f.name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { notify(e.message, true); }
  }
  function canShareFiles() {
    try {
      return !!(navigator.canShare && navigator.share &&
        navigator.canShare({ files: [new File(["x"], "test.zip", { type: "application/zip" })] }));
    } catch (_) { return false; }
  }
  function showShareHelp() { $("#share-fallback").hidden = false; $("#share-help").open = true; }
  async function share() {
    try {
      const [pdf, zip] = await Promise.all([fetchFile("form.pdf"), fetchFile(state.record.zip_name)]);
      const data = { files: [pdf, zip], title: state.record.portfolio_no, text: shareText() };
      // Bazı cihazlar çoklu dosya veya ZIP kabul etmez: PDF+ZIP → yalnız ZIP → yalnız PDF
      if (!navigator.canShare(data)) data.files = [zip];
      if (!navigator.canShare(data)) data.files = [pdf];
      if (!navigator.canShare(data)) { showShareHelp(); return; }
      await navigator.share(data);               // kullanıcı paylaşım ekranında WhatsApp'ı ve kişiyi kendisi seçer
      showSent();                                // paylaşım tamamlandı (vazgeçilirse AbortError → bu ekranda kalır)
    } catch (e) {
      if (e.name !== "AbortError") { showShareHelp(); notify("Paylaşım açılamadı; ZIP indirip WhatsApp'ta elle ekleyin.", true); }
    }
  }
  const shareText = () => `Merhaba, ${state.record.portfolio_no} numaralı portföy formumu ekte gönderiyorum.`;

  // ---------- doğrudan gönderim (D51): paket → işletmenin Google hesabı; WhatsApp yalnız yedek ----------
  const DIRECT_KEY = "dede_direct_ok";
  let directBusy = false, directRetry = null;
  async function b64(blob) {
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function summaryText(rec) {
    const env = rec.envelope || {}, f = env.fields || {}, m = state.meta;
    const parts = [m.transactions && m.transactions[env.transaction], m.property_types && m.property_types[env.property_type]]
      .filter(Boolean).join(" ");
    return [parts, f.mahalle].filter(Boolean).join(" – ");
  }
  async function sendDirect() {
    const url = state.meta && state.meta.send_url;
    if (!url || directBusy || !state.record) return;
    directBusy = true;
    const st = $("#direct-state"), btn = $("#btn-direct");
    st.textContent = "İşletmeye gönderiliyor…"; st.classList.remove("err"); btn.hidden = true;
    try {
      const rec = state.record;
      const [pdf, zip] = await Promise.all([fetchFile("form.pdf"), fetchFile(rec.zip_name)]);
      const body = JSON.stringify({ tip: "portfoy", ad: rec.zip_name, zip: await b64(zip), pdf: await b64(pdf), ozet: summaryText(rec) });
      const ctl = new AbortController(), zt = setTimeout(() => ctl.abort(), 90000);
      // text/plain gövde: ön kontrol (CORS preflight) olmaz; Apps Script doğrudan alır
      const r = await fetch(url, { method: "POST", body, signal: ctl.signal });
      clearTimeout(zt);
      const j = await r.json();
      if (!j || j.ok !== true || j.kaydedildi !== true || j.ad !== rec.zip_name) throw new Error(j && j.hata || "kayit");
      localStorage.setItem(DIRECT_KEY, rec.zip_name);
      showSent("Kayıt işletmeye gönderildi. Ayrıca bir şey yapmanız gerekmez.");
    } catch (e) {
      st.textContent = navigator.onLine === false
        ? "İnternet yok. Bağlantı gelince kendiliğinden yeniden denenecek; isterseniz “Tekrar dene”ye basın."
        : "Gönderilemedi. Kayıt bu telefonda saklı; dakikada bir kendiliğinden yeniden denenecek. “Tekrar dene”ye de basabilirsiniz.";
      st.classList.add("err"); btn.hidden = false;
      clearTimeout(directRetry);
      directRetry = setTimeout(sendDirect, 60000);
    } finally { directBusy = false; }
  }

  // Gönderildi ekranı: paylaşımdan sonra; sayfa yeniden açılınca da bu ekran gelir. Boş form yalnız düğmeyle açılır.
  const SENT_KEY = "dede_sent_pno";
  function showSent(note) {
    if (typeof note === "string") $("#sent-note").textContent = note;
    else if (localStorage.getItem(DIRECT_KEY) && state.record && localStorage.getItem(DIRECT_KEY) === state.record.zip_name)
      $("#sent-note").textContent = "Kayıt işletmeye gönderildi. Ayrıca bir şey yapmanız gerekmez.";
    const pno = state.record ? state.record.portfolio_no : localStorage.getItem(SENT_KEY);
    if (pno) localStorage.setItem(SENT_KEY, pno);
    $("#portfolio-form").hidden = true;
    $(".progress").hidden = true;
    $("#resume-box").hidden = true;
    $("#result").hidden = true;
    $("#sent").hidden = false;
    $("#sent-pno").textContent = pno || "";
    window.scrollTo(0, 0);
    $("#sent-title").focus();
  }
  function startFresh() {
    forgetToken();
    localStorage.removeItem(SENT_KEY);
    localStorage.removeItem(DIRECT_KEY);
    location.href = location.pathname;
  }

  function showResult(rec) {
    state.record = rec;
    $("#portfolio-form").hidden = true;
    $(".progress").hidden = true;
    $("#resume-box").hidden = true;
    $("#result").hidden = false;
    $("#res-pno").textContent = rec.portfolio_no;
    const can = canShareFiles();
    $("#share-main").hidden = !can;              // tek ana yol: WhatsApp ile gönder
    $("#share-fallback").hidden = can;
    $("#share-help").open = !can;                // paylaşım yoksa yedek adımlar açık gelir
    const num = (state.meta.whatsapp_number || "").replace(/^\+/, "");
    $("#wa-link").href = `https://wa.me/${num}?text=${encodeURIComponent(shareText())}`;
    $("#wa-note").textContent = num ? `Alıcı: +${num}. Bağlantı yalnız sohbeti açar; dosyayı siz ekler ve siz gönderirsiniz.`
      : "Alıcı numarası tanımlı değil; sohbeti açınca kişiyi kendiniz seçin. Mesaj otomatik gönderilmez.";
    $("#result-title").focus();
    const direct = !!(state.meta && state.meta.send_url);
    $("#direct-box").hidden = !direct;
    if (direct) {                                // yalnız doğrudan gönderim (WhatsApp yolu yok, kullanıcı kararı)
      $("#share-main").hidden = true;
      $("#share-help").hidden = true;
      if (localStorage.getItem(DIRECT_KEY) !== rec.zip_name) sendDirect();
    }
  }

  function newForm() {
    if (!confirm("Yeni boş form başlatılsın mı? Mevcut kaydın gönderildiğinden emin olun.")) return;
    startFresh();
  }

  // ---------- başlangıç ----------
  async function init() {
    try { state.meta = await api("GET", "/api/meta"); }
    catch (e) { notify("Form yüklenemedi. Lütfen sayfayı yenileyin.", true); return; }
    buildCards();
    $("#notice-text").textContent = state.meta.notice.text;
    $("#notice-summary").textContent = state.meta.notice.summary || "";
    $("#notice-summary").hidden = !state.meta.notice.summary;
    if (!state.meta.notice.summary) $("#notice-full").open = true;   // özet yoksa tam metin doğrudan görünür
    $("#notice-version").textContent = state.meta.notice.version;
    $("#btn-next").addEventListener("click", next);
    $("#btn-back").addEventListener("click", back);
    $("#portfolio-form").addEventListener("submit", submit);
    $("#portfolio-form").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && ev.target.tagName === "INPUT" && state.step < 5) { ev.preventDefault(); next(); }
    });
    $("#notice_ack").addEventListener("change", () => clearError("notice_ack"));
    $("#btn-zip").addEventListener("click", () => download(state.record.zip_name));
    $("#btn-share").addEventListener("click", share);
    $("#btn-direct").addEventListener("click", sendDirect);
    window.addEventListener("online", () => { if (!$("#result").hidden && !$("#btn-direct").hidden) sendDirect(); });
    document.querySelectorAll("[data-file]").forEach((b) => b.addEventListener("click", () => download(b.dataset.file)));
    $("#btn-new").addEventListener("click", newForm);
    $("#btn-new-sent").addEventListener("click", startFresh);
    $("#btn-sent").addEventListener("click", showSent);
    $("#btn-copy").addEventListener("click", async () => {
      const i = $("#resume-link");
      try { await navigator.clipboard.writeText(i.value); $("#save-state").textContent = "Bağlantı kopyalandı."; }
      catch (_) { i.select(); }
    });
    window.addEventListener("beforeunload", () => { if (state.dirty) saveDraft(); });

    const m = location.hash.match(/^#devam=([A-Za-z0-9_-]{20,128})$/);
    if (m) { localStorage.setItem(TOKEN_KEY, m[1]); history.replaceState(null, "", location.pathname); }
    state.token = localStorage.getItem(TOKEN_KEY);
    if (state.token) await resume();
    else { applyData({}); goto(1, false, false); history.replaceState({ step: 1 }, "", location.pathname); }
    document.body.dataset.ready = "1";
  }
  document.addEventListener("DOMContentLoaded", init);
})();
