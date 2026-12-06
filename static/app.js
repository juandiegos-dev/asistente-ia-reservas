/* Clínica Dental Sonrisa — Recepción digital y libro de agenda (vanilla JS) */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const DIAS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"];
  const POLL_MS = 5000;
  const SLOT_STEP = 30;
  const WEEK_DAYS = 7;

  const state = {
    negocio: null,
    reservas: [],
    history: [],
    sending: false,
    selectedDate: "",
    scope: "all", // "all" muestra todas las próximas; "day" filtra por el día activo
    showCanceladas: false,
    lastSig: "",
    justCreatedId: null,
    feedbackTimer: null,
  };

  // ------------------------------------------------------------------ utilidades
  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
  const soles = (n) => "S/ " + Number(n || 0).toLocaleString("es-PE", { maximumFractionDigits: 0 });
  const pad = (n) => String(n).padStart(2, "0");
  const toMin = (hhmm) => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  };
  const toHHMM = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

  const dateToISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayISO = () => dateToISO(new Date());
  const addDaysISO = (iso, days) => {
    const d = new Date(iso + "T00:00:00");
    d.setDate(d.getDate() + days);
    return dateToISO(d);
  };
  const dayKey = (iso) => DIAS[(new Date(iso + "T00:00:00").getDay() + 6) % 7];

  function nextOpenISO(fromISO) {
    if (!state.negocio) return fromISO;
    let cur = fromISO;
    for (let i = 0; i < 14; i++) {
      if (state.negocio.horario_atencion[dayKey(cur)]) return cur;
      cur = addDaysISO(cur, 1);
    }
    return fromISO;
  }

  function errorMessage(data, fallback) {
    if (!data) return fallback;
    if (typeof data.detail === "string") return data.detail;
    if (Array.isArray(data.detail) && data.detail.length) {
      const d = data.detail[0];
      const field = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "";
      return field ? `Revisa el campo "${field}": ${d.msg}` : d.msg;
    }
    return fallback;
  }

  async function api(path, options = {}) {
    const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* respuesta vacía */
    }
    if (!res.ok) throw new Error(errorMessage(data, `No se pudo completar la solicitud (${res.status}).`));
    return data;
  }

  // ------------------------------------------------------------------ feedback claro en contexto
  const banner = $("#feedback-banner");
  const bannerIcon = $("#feedback-icon");
  const bannerText = $("#feedback-text");

  function showFeedback(htmlMessage, variant = "ok") {
    clearTimeout(state.feedbackTimer);
    banner.classList.remove("is-cancel", "is-error");
    if (variant === "cancel") banner.classList.add("is-cancel");
    if (variant === "error") banner.classList.add("is-error");

    const iconId = variant === "error" || variant === "cancel" ? "i-alert" : "i-check";
    bannerIcon.innerHTML = `<svg><use href="#${iconId}"/></svg>`;
    bannerText.innerHTML = htmlMessage;
    banner.hidden = false;

    state.feedbackTimer = setTimeout(() => {
      banner.hidden = true;
    }, 7000);
  }

  $("#feedback-close").addEventListener("click", () => {
    clearTimeout(state.feedbackTimer);
    banner.hidden = true;
  });

  // ------------------------------------------------------------------ estado de apertura en vivo
  function updateOpenStatus() {
    if (!state.negocio) return;
    const now = new Date();
    const horario = state.negocio.horario_atencion[dayKey(todayISO())];
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const box = $("#open-status");
    const txt = $("#open-status-text");

    if (horario && nowMin >= toMin(horario.apertura) && nowMin < toMin(horario.cierre)) {
      box.classList.remove("is-closed");
      txt.textContent = `Abierto ahora, hasta las ${horario.cierre}`;
    } else if (horario && nowMin < toMin(horario.apertura)) {
      box.classList.add("is-closed");
      txt.textContent = `Cerrado, abre hoy a las ${horario.apertura}`;
    } else {
      const next = nextOpenISO(addDaysISO(todayISO(), 1));
      const nextH = state.negocio.horario_atencion[dayKey(next)];
      const diaNombre = new Date(next + "T00:00:00").toLocaleDateString("es-PE", { weekday: "long" });
      box.classList.add("is-closed");
      txt.textContent = nextH ? `Cerrado, abre el ${diaNombre} ${nextH.apertura}` : "Cerrado en este momento";
    }
  }

  // ------------------------------------------------------------------ markdown seguro para el chat
  function renderMarkdown(text) {
    const inline = (s) =>
      escapeHtml(s)
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<em>$2</em>");
    const lines = String(text).split(/\r?\n/);
    let html = "";
    let inList = false;
    let para = [];
    const flushPara = () => {
      if (para.length) {
        html += `<p>${para.map(inline).join("<br>")}</p>`;
        para = [];
      }
    };
    for (const raw of lines) {
      const line = raw.trim();
      const li = line.match(/^(?:[-*•]|\d+\.)\s+(.*)$/);
      if (li) {
        flushPara();
        if (!inList) {
          html += "<ul>";
          inList = true;
        }
        html += `<li>${inline(li[1])}</li>`;
      } else {
        if (inList) {
          html += "</ul>";
          inList = false;
        }
        if (line === "") flushPara();
        else para.push(line);
      }
    }
    flushPara();
    if (inList) html += "</ul>";
    return html;
  }

  // ------------------------------------------------------------------ chat IA
  const chatBody = $("#chat-body");
  const chatInput = $("#chat-input");
  const btnSend = $("#btn-send");

  function addTurn(role, text, isError = false) {
    const art = document.createElement("article");
    art.className = `turn turn-${role}${isError ? " turn-error" : ""}`;
    const body = document.createElement("div");
    body.className = "turn-body";
    if (role === "assistant") body.innerHTML = renderMarkdown(text);
    else body.textContent = text;
    art.appendChild(body);
    chatBody.appendChild(art);
    chatBody.scrollTop = chatBody.scrollHeight;
  }

  function showTyping() {
    const art = document.createElement("article");
    art.className = "turn turn-assistant turn-typing";
    art.id = "typing-indicator";
    art.innerHTML =
      '<div class="turn-body"><span class="typing-bars" aria-hidden="true"><i></i><i></i><i></i></span><span class="typing-caption">Sonri está escribiendo…</span></div>';
    chatBody.appendChild(art);
    chatBody.scrollTop = chatBody.scrollHeight;
  }

  const hideTyping = () => $("#typing-indicator")?.remove();

  function autosize() {
    chatInput.style.height = "auto";
    const nextH = Math.min(chatInput.scrollHeight, 132);
    chatInput.style.height = nextH + "px";
    chatInput.style.overflowY = chatInput.scrollHeight > 132 ? "auto" : "hidden";
  }

  async function sendMessage(text) {
    const clean = text.trim();
    if (!clean || state.sending) return;
    state.sending = true;
    btnSend.disabled = true;
    addTurn("user", clean);
    chatInput.value = "";
    autosize();
    showTyping();

    try {
      const data = await api("/chat", {
        method: "POST",
        body: JSON.stringify({ message: clean, history: state.history.slice(-12) }),
      });
      hideTyping();
      addTurn("assistant", data.reply);
      state.history.push({ role: "user", content: clean }, { role: "assistant", content: data.reply });
    } catch (err) {
      hideTyping();
      addTurn("assistant", err.message || "No fue posible consultar al asistente en este momento.", true);
    } finally {
      state.sending = false;
      btnSend.disabled = false;
      chatInput.focus();
    }
  }

  function focusBookingForm() {
    const panel = $("#booking-panel");
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    panel.classList.add("is-highlighted");
    setTimeout(() => panel.classList.remove("is-highlighted"), 1600);
    setTimeout(() => $("#f-nombre").focus({ preventScroll: true }), 260);
  }

  $("#chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage(chatInput.value);
  });

  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage(chatInput.value);
    }
  });

  chatInput.addEventListener("input", autosize);

  $("#suggestions").addEventListener("click", (e) => {
    const btn = e.target.closest(".prompt-pill");
    if (!btn) return;
    if (btn.dataset.action === "focus-booking") {
      focusBookingForm();
    }
    if (btn.dataset.q) {
      sendMessage(btn.dataset.q);
    }
  });

  $("#btn-reset-chat").addEventListener("click", () => {
    state.history = [];
    chatBody.innerHTML = "";
    addTurn("assistant", "Conversación reiniciada. ¿Qué tratamiento, precio u horario necesitas consultar?");
  });

  // ------------------------------------------------------------------ datos del negocio
  function servicioInfo(nombre) {
    return state.negocio?.servicios.find((s) => s.nombre === nombre) || null;
  }

  async function loadNegocio() {
    const n = await api("/negocio");
    state.negocio = n;
    $("#brand-name").textContent = n.nombre;
    $("#brand-address").textContent = n.direccion;
    const phoneEl = $("#brand-phone");
    phoneEl.textContent = n.telefono;
    phoneEl.href = "tel:" + n.telefono.replace(/\s+/g, "");

    const sel = $("#f-servicio");
    for (const s of n.servicios) {
      const opt = document.createElement("option");
      opt.value = s.nombre;
      opt.textContent = `${s.nombre}: ${soles(s.precio)} (${s.duracion_min} min)`;
      sel.appendChild(opt);
    }
    updateOpenStatus();
  }

  // ------------------------------------------------------------------ tira semanal con ocupación
  const weekStrip = $("#week-strip");
  const fFecha = $("#f-fecha");
  const fServicio = $("#f-servicio");
  const fHora = $("#f-hora");
  const slotGrid = $("#slot-grid");
  const slotHint = $("#slot-hint");

  function dayCapacityMinutes(iso) {
    const h = state.negocio?.horario_atencion[dayKey(iso)];
    if (!h) return 0;
    return Math.max(0, toMin(h.cierre) - toMin(h.apertura));
  }

  function renderWeekStrip() {
    if (!state.negocio) return;
    const start = todayISO();
    const cells = [];

    for (let i = 0; i < WEEK_DAYS; i++) {
      const iso = addDaysISO(start, i);
      const d = new Date(iso + "T00:00:00");
      const dow = d.toLocaleDateString("es-PE", { weekday: "short" }).replace(".", "");
      const num = pad(d.getDate());
      const cap = dayCapacityMinutes(iso);
      const closed = cap === 0;
      const citasDia = state.reservas.filter((r) => r.fecha === iso && r.estado !== "cancelada");
      const minutosOcupados = citasDia.reduce((acc, r) => acc + (r.duracion_min || 45), 0);
      const pct = closed ? 0 : Math.min(100, Math.round((minutosOcupados / cap) * 100));
      const selected = iso === state.selectedDate;

      let countLabel = "Cerrado";
      if (!closed) {
        countLabel = citasDia.length === 0 ? "Libre" : citasDia.length === 1 ? "1 cita" : `${citasDia.length} citas`;
      }

      cells.push(`
        <button
          type="button"
          role="tab"
          aria-selected="${selected}"
          class="day-cell${closed ? " is-closed" : ""}${selected ? " is-selected" : ""}"
          data-date="${iso}"
        >
          <span class="day-cell-top">
            <span class="day-dow">${escapeHtml(dow)}</span>
            ${i === 0 ? '<span class="day-today-tag">Hoy</span>' : ""}
          </span>
          <span class="day-num">${num}</span>
          <span class="day-load-track" aria-hidden="true">
            <span class="day-load-fill" style="width:${pct}%"></span>
          </span>
          <span class="day-count">${countLabel}</span>
        </button>
      `);
    }
    weekStrip.innerHTML = cells.join("");
  }

  function selectDate(iso, { switchToDayScope = false } = {}) {
    state.selectedDate = iso;
    fFecha.value = iso;
    if (switchToDayScope) {
      setScope("day");
    }
    renderWeekStrip();
    renderSheetHeader();
    renderLedger();
    buildSlotGrid();
  }

  weekStrip.addEventListener("click", (e) => {
    const cell = e.target.closest(".day-cell");
    if (!cell) return;
    selectDate(cell.dataset.date, { switchToDayScope: true });
  });

  function setScope(nextScope) {
    state.scope = nextScope;
    $("#scope-all").classList.toggle("is-active", nextScope === "all");
    $("#scope-day").classList.toggle("is-active", nextScope === "day");
    renderSheetHeader();
    renderLedger();
  }

  $("#scope-all").addEventListener("click", () => setScope("all"));
  $("#scope-day").addEventListener("click", () => setScope("day"));

  // ------------------------------------------------------------------ hoja de agenda (lista en vivo)
  const listEl = $("#reservas-list");

  function renderSheetHeader() {
    const heading = $("#sheet-day-heading");
    const sub = $("#sheet-day-hours");
    const hoy = todayISO();

    if (state.scope === "all") {
      const activas = state.reservas.filter((r) => r.estado !== "cancelada" && r.fecha >= hoy);
      const totalSoles = activas.reduce((acc, r) => acc + (r.precio || 0), 0);
      heading.textContent = "Próximas citas agendadas";
      sub.textContent = activas.length
        ? `${activas.length} ${activas.length === 1 ? "turno activo" : "turnos activos"}, ${soles(totalSoles)} en agenda`
        : "Sin turnos futuros registrados";
      return;
    }

    const d = new Date(state.selectedDate + "T00:00:00");
    const fullLabel = d.toLocaleDateString("es-PE", { weekday: "long", day: "numeric", month: "long" });
    heading.textContent = capFirst(fullLabel);
    const h = state.negocio?.horario_atencion[dayKey(state.selectedDate)];
    sub.textContent = h ? `Atención de ${h.apertura} a ${h.cierre}` : "Sin atención (domingo o feriado)";
  }

  function formatShortDate(iso) {
    const d = new Date(iso + "T00:00:00");
    const dow = capFirst(d.toLocaleDateString("es-PE", { weekday: "short" }).replace(".", ""));
    const mon = d.toLocaleDateString("es-PE", { month: "short" }).replace(".", "").toLowerCase();
    return `${dow} ${pad(d.getDate())} ${mon}`;
  }

  function renderLedger() {
    const items = state.reservas.filter((r) => {
      if (!state.showCanceladas && r.estado === "cancelada") return false;
      if (state.scope === "day" && r.fecha !== state.selectedDate) return false;
      return true;
    });

    if (!items.length) {
      const msg =
        state.scope === "day"
          ? "No hay citas registradas en esta fecha."
          : "No hay citas activas en la agenda.";
      listEl.innerHTML = `
        <li class="ledger-empty">
          <div>
            <strong>${msg}</strong>
            <span>Usa el formulario de abajo para asignar un horario libre.</span>
          </div>
          <button type="button" class="secondary-btn" data-jump-form>Agendar turno</button>
        </li>`;
      return;
    }

    listEl.innerHTML = items
      .map((r) => {
        const cancelada = r.estado === "cancelada";
        const createdFlash = r.id === state.justCreatedId ? " is-just-created" : "";
        const metaPrice = r.precio ? soles(r.precio) : "";
        const metaDur = r.duracion_min ? `${r.duracion_min} min` : "";
        return `
          <li class="ledger-row${cancelada ? " is-cancelada" : ""}${createdFlash}" data-id="${r.id}">
            <div class="ledger-time">
              <span class="ledger-hour">${escapeHtml(r.hora)}</span>
              <span class="ledger-date-mini">${escapeHtml(formatShortDate(r.fecha))}</span>
            </div>
            <div class="ledger-main">
              <div class="ledger-patient">${escapeHtml(r.nombre)}</div>
              <div class="ledger-detail">
                <span class="ledger-service">${escapeHtml(r.servicio)}</span>
                ${metaPrice ? `<span>${escapeHtml(metaPrice)}</span>` : ""}
                ${metaDur ? `<span>${escapeHtml(metaDur)}</span>` : ""}
                <span>${escapeHtml(r.telefono)}</span>
              </div>
            </div>
            <div class="ledger-side">
              <span class="state-tag state-${escapeHtml(r.estado)}">${escapeHtml(r.estado)}</span>
              ${
                cancelada
                  ? ""
                  : `<button type="button" class="cancel-btn" data-cancel="${r.id}" data-patient="${escapeHtml(r.nombre)}">Cancelar</button>`
              }
            </div>
          </li>`;
      })
      .join("");
  }

  $("#toggle-canceladas").addEventListener("change", (e) => {
    state.showCanceladas = e.target.checked;
    renderLedger();
  });

  listEl.addEventListener("click", async (e) => {
    if (e.target.closest("[data-jump-form]")) {
      focusBookingForm();
      return;
    }
    const btn = e.target.closest("[data-cancel]");
    if (!btn) return;

    if (!btn.classList.contains("is-confirming")) {
      btn.classList.add("is-confirming");
      btn.textContent = "Confirmar";
      setTimeout(() => {
        if (btn.isConnected) {
          btn.classList.remove("is-confirming");
          btn.textContent = "Cancelar";
        }
      }, 3200);
      return;
    }

    btn.disabled = true;
    try {
      const r = await api(`/reservas/${btn.dataset.cancel}`, { method: "DELETE" });
      showFeedback(
        `Cita cancelada: <strong>${escapeHtml(r.nombre)}</strong> (${escapeHtml(r.fecha)}, ${escapeHtml(r.hora)}). El horario quedó libre nuevamente.`,
        "cancel"
      );
      await loadReservas({ force: true });
    } catch (err) {
      showFeedback(escapeHtml(err.message), "error");
      btn.disabled = false;
    }
  });

  // ------------------------------------------------------------------ cuadrícula de horarios libres
  function updatePricePreview() {
    const s = servicioInfo(fServicio.value);
    const badge = $("#price-preview");
    if (!s) {
      badge.hidden = true;
      return;
    }
    badge.textContent = `${soles(s.precio)} (${s.duracion_min} min)`;
    badge.hidden = false;
  }

  function buildSlotGrid() {
    updatePricePreview();
    const servicio = servicioInfo(fServicio.value);
    const fecha = fFecha.value;
    const prevHora = fHora.value;
    fHora.value = "";

    if (!state.negocio || !fecha) {
      slotHint.textContent = "Selecciona una fecha válida";
      slotGrid.innerHTML = '<div class="slot-placeholder">Elige una fecha en el calendario superior.</div>';
      return;
    }

    const horario = state.negocio.horario_atencion[dayKey(fecha)];
    if (!horario) {
      slotHint.textContent = "Sin atención este día";
      slotGrid.innerHTML =
        '<div class="slot-placeholder">La clínica permanece cerrada los domingos. Selecciona otro día en la barra semanal.</div>';
      return;
    }

    if (!servicio) {
      slotHint.textContent = `Horario ${horario.apertura}–${horario.cierre}`;
      slotGrid.innerHTML =
        '<div class="slot-placeholder">Selecciona primero el tratamiento para calcular los bloques libres según su duración.</div>';
      return;
    }

    const ocupados = state.reservas
      .filter((r) => r.fecha === fecha && r.estado !== "cancelada")
      .map((r) => {
        const ini = toMin(r.hora);
        return [ini, ini + (r.duracion_min || 30)];
      });

    const now = new Date();
    const nowMin = fecha === todayISO() ? now.getHours() * 60 + now.getMinutes() : -1;
    const open = toMin(horario.apertura);
    const close = toMin(horario.cierre);

    const buttons = [];
    let libres = 0;

    for (let t = open; t + servicio.duracion_min <= close; t += SLOT_STEP) {
      if (t <= nowMin) continue;
      const fin = t + servicio.duracion_min;
      const ocupado = ocupados.some(([a, b]) => t < b && a < fin);
      const hhmm = toHHMM(t);
      const picked = !ocupado && hhmm === prevHora;
      if (!ocupado) libres++;
      if (picked) fHora.value = hhmm;

      buttons.push(`
        <button
          type="button"
          role="radio"
          aria-checked="${picked}"
          class="slot-btn${picked ? " is-picked" : ""}"
          data-slot="${hhmm}"
          ${ocupado ? 'disabled title="Horario ocupado"' : ""}
        >${hhmm}</button>
      `);
    }

    if (!libres) {
      slotHint.textContent = "Sin cupos libres";
      slotGrid.innerHTML =
        '<div class="slot-placeholder">No quedan turnos libres para este tratamiento en la fecha elegida. Prueba con el día siguiente.</div>';
      return;
    }

    slotHint.textContent = `${libres} ${libres === 1 ? "horario libre" : "horarios libres"} (${servicio.duracion_min} min)`;
    slotGrid.innerHTML = buttons.join("");
  }

  slotGrid.addEventListener("click", (e) => {
    const btn = e.target.closest(".slot-btn");
    if (!btn || btn.disabled) return;
    $$(".slot-btn", slotGrid).forEach((b) => {
      b.classList.remove("is-picked");
      b.setAttribute("aria-checked", "false");
    });
    btn.classList.add("is-picked");
    btn.setAttribute("aria-checked", "true");
    fHora.value = btn.dataset.slot;
    $(".slot-field").classList.remove("invalid");
    $("#form-error").textContent = "";
  });

  fServicio.addEventListener("change", buildSlotGrid);
  fFecha.addEventListener("change", () => {
    if (fFecha.value) {
      state.selectedDate = fFecha.value;
      renderWeekStrip();
      renderSheetHeader();
      if (state.scope === "day") renderLedger();
    }
    buildSlotGrid();
  });

  // ------------------------------------------------------------------ sincronización de reservas
  async function loadReservas({ silent = true, force = false } = {}) {
    try {
      const data = await api("/reservas");
      const sig = JSON.stringify(data);
      if (force || sig !== state.lastSig) {
        state.lastSig = sig;
        state.reservas = data;
        renderWeekStrip();
        renderSheetHeader();
        renderLedger();
        buildSlotGrid();
      }
      $("#last-sync").textContent = new Date().toLocaleTimeString("es-PE", {
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (err) {
      if (!silent) showFeedback("No se pudo sincronizar la agenda: " + escapeHtml(err.message), "error");
    }
  }

  // ------------------------------------------------------------------ envío del formulario
  const form = $("#reserva-form");
  const formError = $("#form-error");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    formError.textContent = "";
    $$(".field, .slot-field", form).forEach((el) => el.classList.remove("invalid"));

    let firstInvalid = null;
    for (const el of [$("#f-nombre"), $("#f-telefono"), fServicio, fFecha]) {
      if (!el.checkValidity()) {
        el.closest(".field")?.classList.add("invalid");
        firstInvalid ??= el;
      }
    }

    if (!fHora.value) {
      $(".slot-field").classList.add("invalid");
      if (!firstInvalid) {
        formError.textContent = "Elige uno de los horarios disponibles antes de agendar.";
        return;
      }
    }

    if (firstInvalid) {
      formError.textContent = "Completa los datos marcados para registrar la cita.";
      firstInvalid.focus();
      return;
    }

    const payload = {
      nombre: $("#f-nombre").value.trim(),
      telefono: $("#f-telefono").value.trim(),
      servicio: fServicio.value,
      fecha: fFecha.value,
      hora: fHora.value,
    };

    const submitBtn = $("#btn-reservar");
    submitBtn.disabled = true;
    submitBtn.textContent = "Registrando…";

    try {
      const created = await api("/reservas", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      state.justCreatedId = created.id;
      showFeedback(
        `Cita agendada para <strong>${escapeHtml(created.nombre)}</strong>: ${escapeHtml(created.servicio)} el <strong>${escapeHtml(created.fecha)}</strong> a las <strong>${escapeHtml(created.hora)}</strong>.`,
        "ok"
      );

      $("#f-nombre").value = "";
      $("#f-telefono").value = "";
      fHora.value = "";
      fFecha.min = todayISO();

      await loadReservas({ force: true });
      setTimeout(() => {
        if (state.justCreatedId === created.id) {
          state.justCreatedId = null;
          renderLedger();
        }
      }, 4500);
    } catch (err) {
      formError.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Agendar cita";
    }
  });

  form.addEventListener("input", (e) => {
    e.target.closest(".field")?.classList.remove("invalid");
    formError.textContent = "";
  });

  // ------------------------------------------------------------------ arranque
  async function init() {
    const hoy = todayISO();
    fFecha.min = hoy;
    state.selectedDate = hoy;

    try {
      await loadNegocio();
      state.selectedDate = nextOpenISO(hoy);
      fFecha.value = state.selectedDate;
      // Seleccionar el primer servicio por defecto para mostrar de inmediato la cuadrícula de horarios
      if (state.negocio?.servicios.length) {
        fServicio.value = state.negocio.servicios[0].nombre;
      }
    } catch {
      showFeedback("No se pudo cargar la información del consultorio.", "error");
    }

    await loadReservas({ silent: false, force: true });

    setInterval(() => {
      if (!document.hidden) {
        updateOpenStatus();
        loadReservas();
      }
    }, POLL_MS);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) loadReservas();
    });
  }

  init();
})();
