(() => {
  const STORAGE_KEY = "tata-service-reminders-v1";
  const SAMPLE_URL = "sample/insights-service-export.csv";
  const WARRANTY_OVERDUE_GRACE_DAYS = 30;
  const SERVICE_OVERDUE_LOOKBACK_DAYS = 365;
  const KIND_LABEL = {
    warranty: "Warranty ending",
    service: "Service due",
    extended: "Extended warranty",
  };

  const FIELD_ALIASES = {
    chassis: ["chassis", "chassisno", "chassisnumber", "vin", "vinno", "vinnumber", "frameno"],
    customer: ["customer", "customername", "custname", "owner", "ownername", "name"],
    mobile: ["mobile", "mobileno", "mobilenumber", "phone", "phoneno", "contact", "contactno", "contactnumber", "customermobile"],
    model: ["model", "vehiclemodel", "modelname", "variant"],
    warrantyEnd: ["warrantyend", "warrantyenddate", "warrantyexpiry", "warrantyexpirydate", "stdwarrantyend", "standardwarrantyenddate"],
    lastService: ["lastservice", "lastservicedate", "lastvisit", "lastvisitdate", "lastjobcarddate", "lastservicedt"],
    extendedEnd: ["extendedwarrantyenddate", "extendedwarrantyend", "ewenddate", "ewexpiry", "ewexpirydate", "extendedwarrantyexpiry", "amcenddate"],
    nextService: ["nextservicedue", "nextserviceduedate", "nextservicedate", "serviceduedate"],
    registration: ["registration", "registrationno", "regno", "vehicleno", "vehregno"],
  };

  const FIELD_LABELS = {
    chassis: "Chassis",
    customer: "Customer",
    mobile: "Mobile",
    model: "Model",
    warrantyEnd: "Warranty end",
    lastService: "Last service",
    extendedEnd: "Extended warranty end",
    nextService: "Next service due",
    registration: "Registration",
  };

  const els = {
    file: document.getElementById("csv-file"),
    loadSample: document.getElementById("load-sample"),
    clearData: document.getElementById("clear-data"),
    importStatus: document.getElementById("import-status"),
    mapper: document.getElementById("mapper"),
    stats: document.getElementById("stats"),
    search: document.getElementById("search"),
    statusFilter: document.getElementById("status-filter"),
    horizon: document.getElementById("horizon"),
    interval: document.getElementById("interval"),
    caption: document.getElementById("list-caption"),
    empty: document.getElementById("empty"),
    cards: document.getElementById("cards"),
    table: document.getElementById("table"),
    tableBody: document.getElementById("table-body"),
    tabs: [...document.querySelectorAll(".tab")],
  };

  const state = loadState();
  let pendingImport = null;
  let activeList = "all";

  function defaultState() {
    return {
      vehicles: [],
      reminders: {},
      settings: { horizonDays: 90, serviceIntervalDays: 180 },
      sourceName: "",
      importedAt: "",
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        settings: { ...defaultState().settings, ...(parsed.settings || {}) },
        reminders: parsed.reminders || {},
        vehicles: Array.isArray(parsed.vehicles) ? parsed.vehicles : [],
      };
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeHeader(value) {
    return String(value || "")
      .replace(/^\uFEFF/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let inQuotes = false;
    const input = String(text || "").replace(/^\uFEFF/, "");

    for (let i = 0; i < input.length; i += 1) {
      const ch = input[i];
      const next = input[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell.trim());
        cell = "";
      } else if (ch === "\n") {
        row.push(cell.trim());
        if (row.some((value) => value !== "")) rows.push(row);
        row = [];
        cell = "";
      } else if (ch !== "\r") {
        cell += ch;
      }
    }
    row.push(cell.trim());
    if (row.some((value) => value !== "")) rows.push(row);
    return rows;
  }

  function autoMap(headers) {
    const mapping = {};
    const used = new Set();
    Object.entries(FIELD_ALIASES).forEach(([field, aliases]) => {
      const index = headers.findIndex((header, i) => !used.has(i) && aliases.includes(normalizeHeader(header)));
      if (index >= 0) {
        mapping[field] = index;
        used.add(index);
      }
    });
    return mapping;
  }

  function mappingIsUsable(mapping) {
    const hasId = mapping.chassis != null || mapping.registration != null;
    const hasDueField = mapping.warrantyEnd != null || mapping.lastService != null || mapping.extendedEnd != null || mapping.nextService != null;
    return hasId && hasDueField;
  }

  const MONTHS = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };

  function parseDate(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;

    const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return makeDate(+iso[1], +iso[2], +iso[3]);

    const dmy = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
    if (dmy) {
      const year = dmy[3].length === 2 ? 2000 + +dmy[3] : +dmy[3];
      return makeDate(year, +dmy[2], +dmy[1]);
    }

    const named = raw.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3,9})[\s\-\/](\d{2,4})$/);
    if (named) {
      const month = MONTHS[named[2].slice(0, 3).toLowerCase()];
      const year = named[3].length === 2 ? 2000 + +named[3] : +named[3];
      if (month != null) return makeDate(year, month + 1, +named[1]);
    }

    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : startOfDay(parsed);
  }

  function makeDate(year, month, day) {
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return startOfDay(date);
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function today() {
    return startOfDay(new Date());
  }

  function addDays(date, days) {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return startOfDay(next);
  }

  function diffDays(from, to) {
    return Math.round((to - from) / 86400000);
  }

  function formatDate(date) {
    if (!date) return "—";
    return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  }

  function toIso(date) {
    if (!date) return "";
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
  }

  function digits(value) {
    return String(value || "").replace(/\D/g, "");
  }

  function reminderKey(chassis, kind) {
    return `${chassis}::${kind}`;
  }

  function getReminder(chassis, kind) {
    return state.reminders[reminderKey(chassis, kind)] || { status: "pending", note: "" };
  }

  function setReminder(chassis, kind, patch) {
    const key = reminderKey(chassis, kind);
    state.reminders[key] = { ...getReminder(chassis, kind), ...patch, updatedAt: new Date().toISOString() };
    saveState();
    render();
  }

  function cell(row, mapping, field) {
    const index = mapping[field];
    return index == null ? "" : String(row[index] || "").trim();
  }

  function rowsToVehicles(rows, mapping) {
    const vehicles = [];
    let skipped = 0;
    rows.forEach((row) => {
      const chassis = cell(row, mapping, "chassis") || cell(row, mapping, "registration");
      if (!chassis) {
        skipped += 1;
        return;
      }
      vehicles.push({
        chassis,
        registration: cell(row, mapping, "registration"),
        customer: cell(row, mapping, "customer") || "Unknown customer",
        mobile: cell(row, mapping, "mobile"),
        model: cell(row, mapping, "model"),
        warrantyEnd: toIso(parseDate(cell(row, mapping, "warrantyEnd"))),
        lastService: toIso(parseDate(cell(row, mapping, "lastService"))),
        extendedEnd: toIso(parseDate(cell(row, mapping, "extendedEnd"))),
        nextService: toIso(parseDate(cell(row, mapping, "nextService"))),
      });
    });
    return { vehicles, skipped };
  }

  function mergeVehicles(incoming) {
    const byChassis = new Map(state.vehicles.map((vehicle) => [vehicle.chassis, vehicle]));
    incoming.forEach((vehicle) => {
      byChassis.set(vehicle.chassis, { ...(byChassis.get(vehicle.chassis) || {}), ...vehicle });
    });
    state.vehicles = [...byChassis.values()].sort((a, b) => a.customer.localeCompare(b.customer));
  }

  function inWindow(dueDate, horizonDays, overdueLookbackDays) {
    if (!dueDate) return false;
    const days = diffDays(today(), dueDate);
    return days <= horizonDays && days >= -overdueLookbackDays;
  }

  function dueItems() {
    const horizon = Number(state.settings.horizonDays);
    const interval = Number(state.settings.serviceIntervalDays);
    const items = [];

    state.vehicles.forEach((vehicle) => {
      const warrantyEnd = parseDate(vehicle.warrantyEnd);
      const lastService = parseDate(vehicle.lastService);
      const extendedEnd = parseDate(vehicle.extendedEnd);
      const nextService = parseDate(vehicle.nextService) || (lastService ? addDays(lastService, interval) : null);

      if (inWindow(warrantyEnd, horizon, WARRANTY_OVERDUE_GRACE_DAYS)) {
        items.push(makeItem(vehicle, "warranty", warrantyEnd, warrantyEnd < today() ? "Standard warranty has ended" : "Standard warranty ending"));
      }

      if (inWindow(nextService, horizon, SERVICE_OVERDUE_LOOKBACK_DAYS)) {
        const leak = nextService < today();
        items.push(
          makeItem(
            vehicle,
            "service",
            nextService,
            leak ? "Service overdue — retention / leak follow-up" : "Service coming due",
          ),
        );
      }

      if (extendedEnd && inWindow(extendedEnd, horizon, WARRANTY_OVERDUE_GRACE_DAYS)) {
        items.push(makeItem(vehicle, "extended", extendedEnd, extendedEnd < today() ? "Extended warranty has ended" : "Extended warranty ending"));
      } else if (!extendedEnd && inWindow(warrantyEnd, horizon, WARRANTY_OVERDUE_GRACE_DAYS)) {
        items.push(makeItem(vehicle, "extended", warrantyEnd, "No extended warranty on file — pitch renewal"));
      }
    });

    return items.sort((a, b) => a.dueDate - b.dueDate || a.customer.localeCompare(b.customer));
  }

  function makeItem(vehicle, kind, dueDate, reason) {
    const reminder = getReminder(vehicle.chassis, kind);
    const days = diffDays(today(), dueDate);
    return {
      ...vehicle,
      kind,
      dueDate,
      days,
      reason,
      status: reminder.status || "pending",
      note: reminder.note || "",
    };
  }

  function visibleItems() {
    const query = els.search.value.trim().toLowerCase();
    const status = els.statusFilter.value;
    return dueItems().filter((item) => {
      if (activeList !== "all" && item.kind !== activeList) return false;
      if (status === "open" && item.status === "done") return false;
      if (status !== "open" && status !== "all" && item.status !== status) return false;
      if (!query) return true;
      return [item.customer, item.chassis, item.registration, item.mobile, item.model]
        .join(" ")
        .toLowerCase()
        .includes(query);
    });
  }

  function dueLabel(item) {
    if (item.days < 0) return `${Math.abs(item.days)} day${Math.abs(item.days) === 1 ? "" : "s"} overdue`;
    if (item.days === 0) return "Due today";
    return `Due in ${item.days} day${item.days === 1 ? "" : "s"}`;
  }

  function callLinks(item) {
    const phone = digits(item.mobile);
    if (!phone) return `<span class="muted">No mobile</span>`;
    const local = phone.length === 10 ? `91${phone}` : phone;
    return `
      <a class="call" href="tel:${escapeHtml(phone)}">Call</a>
      ·
      <a class="call" href="https://wa.me/${escapeHtml(local)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>
    `;
  }

  function statusButtons(item) {
    return ["pending", "contacted", "done"]
      .map(
        (status) =>
          `<button type="button" data-status="${status}" data-chassis="${escapeHtml(item.chassis)}" data-kind="${item.kind}" class="${item.status === status ? "active" : ""}">${status}</button>`,
      )
      .join("");
  }

  function renderStats(items) {
    const open = items.filter((item) => item.status !== "done");
    const count = (kind) => open.filter((item) => item.kind === kind).length;
    els.stats.innerHTML = [
      ["Vehicles loaded", state.vehicles.length],
      ["Warranty ending", count("warranty")],
      ["Service due", count("service")],
      ["Extended warranty", count("extended")],
    ]
      .map(([label, value]) => `<article class="stat"><strong>${value}</strong><span>${label}</span></article>`)
      .join("");
  }

  function render() {
    els.horizon.value = String(state.settings.horizonDays);
    els.interval.value = String(state.settings.serviceIntervalDays);

    const allDue = dueItems();
    renderStats(allDue);
    const items = visibleItems();
    const hasVehicles = state.vehicles.length > 0;

    els.empty.classList.toggle("hidden", hasVehicles && items.length > 0);
    if (!hasVehicles) {
      els.empty.innerHTML = `<p>No vehicles loaded yet.</p><p class="muted">Upload a CSV or load the sample export to start calling.</p>`;
    } else if (!items.length) {
      els.empty.innerHTML = `<p>No matching reminders.</p><p class="muted">Try another list, status, or a wider date window.</p>`;
    }

    els.caption.textContent = hasVehicles
      ? `${items.length} reminder${items.length === 1 ? "" : "s"} shown · imported ${state.vehicles.length} vehicle${state.vehicles.length === 1 ? "" : "s"}${state.sourceName ? ` from ${state.sourceName}` : ""}`
      : "Load data to see vehicles that need a call.";

    els.cards.innerHTML = items
      .map(
        (item) => `
        <article class="card">
          <header>
            <div>
              <h3>${escapeHtml(item.customer)}</h3>
              <p class="meta">${escapeHtml(item.model || "Model unknown")} · ${escapeHtml(item.registration || item.chassis)}</p>
            </div>
            <span class="badge ${item.status}">${escapeHtml(item.status)}</span>
          </header>
          <div class="badges">
            <span class="badge ${item.kind}">${KIND_LABEL[item.kind]}</span>
            ${item.days < 0 ? `<span class="badge overdue">${escapeHtml(dueLabel(item))}</span>` : ""}
          </div>
          <p class="due-copy">${escapeHtml(item.reason)} · ${escapeHtml(formatDate(item.dueDate))} · ${escapeHtml(dueLabel(item))}</p>
          <p class="meta">Chassis ${escapeHtml(item.chassis)} · Last service ${escapeHtml(formatDate(parseDate(item.lastService)))} · Warranty ${escapeHtml(formatDate(parseDate(item.warrantyEnd)))}</p>
          <div class="card-actions">${callLinks(item)}</div>
          <div class="status-btns">${statusButtons(item)}</div>
          <input class="note" type="text" maxlength="180" placeholder="Call note" value="${escapeHtml(item.note)}" data-note-chassis="${escapeHtml(item.chassis)}" data-note-kind="${item.kind}" />
        </article>`,
      )
      .join("");

    els.table.classList.toggle("hidden", !items.length);
    els.tableBody.innerHTML = items
      .map(
        (item) => `
        <tr>
          <td>
            <div class="who"><strong>${escapeHtml(item.customer)}</strong></div>
            <div class="meta">${escapeHtml(item.mobile || "No mobile")}</div>
          </td>
          <td>
            <div>${escapeHtml(item.model || "—")}</div>
            <div class="meta">${escapeHtml(item.registration || item.chassis)}</div>
          </td>
          <td>
            <div class="badges">
              <span class="badge ${item.kind}">${KIND_LABEL[item.kind]}</span>
              <span class="badge ${item.status}">${escapeHtml(item.status)}</span>
            </div>
            <div class="meta">${escapeHtml(item.reason)}</div>
            <div>${escapeHtml(formatDate(item.dueDate))} · ${escapeHtml(dueLabel(item))}</div>
          </td>
          <td>
            <div class="status-btns">${statusButtons(item)}</div>
            <input class="note" type="text" maxlength="180" placeholder="Call note" value="${escapeHtml(item.note)}" data-note-chassis="${escapeHtml(item.chassis)}" data-note-kind="${item.kind}" />
          </td>
          <td>${callLinks(item)}</td>
        </tr>`,
      )
      .join("");
  }

  function setImportStatus(message) {
    els.importStatus.textContent = message;
  }

  function hideMapper() {
    pendingImport = null;
    els.mapper.classList.add("hidden");
    els.mapper.innerHTML = "";
  }

  function showMapper(headers, rows, sourceName) {
    pendingImport = { headers, rows, sourceName };
    const mapping = autoMap(headers);
    els.mapper.classList.remove("hidden");
    els.mapper.innerHTML = `
      <p>Match CSV columns before importing <strong>${escapeHtml(sourceName)}</strong>.</p>
      <div class="mapper-grid">
        ${Object.keys(FIELD_LABELS)
          .map((field) => {
            const options = [`<option value="">— skip —</option>`]
              .concat(headers.map((header, index) => `<option value="${index}" ${mapping[field] === index ? "selected" : ""}>${escapeHtml(header)}</option>`))
              .join("");
            return `<label>${FIELD_LABELS[field]}<select data-map-field="${field}">${options}</select></label>`;
          })
          .join("")}
      </div>
      <div class="import-actions">
        <button type="button" class="btn secondary" id="apply-mapping">Import with this mapping</button>
        <button type="button" class="btn ghost" id="cancel-mapping">Cancel</button>
      </div>
    `;
  }

  function readMappingFromForm() {
    const mapping = {};
    els.mapper.querySelectorAll("[data-map-field]").forEach((select) => {
      if (select.value !== "") mapping[select.dataset.mapField] = Number(select.value);
    });
    return mapping;
  }

  function finishImport(rows, mapping, sourceName) {
    if (!mappingIsUsable(mapping)) {
      setImportStatus("Need a chassis or registration column, plus at least one date column (warranty, last service, next service, or extended warranty).");
      return false;
    }
    const { vehicles, skipped } = rowsToVehicles(rows, mapping);
    if (!vehicles.length) {
      setImportStatus("No usable rows found. Check that chassis values are present.");
      return false;
    }
    mergeVehicles(vehicles);
    state.sourceName = sourceName;
    state.importedAt = new Date().toISOString();
    saveState();
    hideMapper();
    setImportStatus(`Imported ${vehicles.length} vehicle${vehicles.length === 1 ? "" : "s"}${skipped ? ` · skipped ${skipped} row${skipped === 1 ? "" : "s"}` : ""}. Reminder status was kept for matching chassis numbers.`);
    render();
    return true;
  }

  function ingestCsv(text, sourceName) {
    const table = parseCsv(text);
    if (table.length < 2) {
      setImportStatus("That file has no data rows.");
      return;
    }
    const headers = table[0];
    const rows = table.slice(1);
    const mapping = autoMap(headers);
    if (mappingIsUsable(mapping) && (mapping.customer != null || mapping.mobile != null)) {
      finishImport(rows, mapping, sourceName);
      return;
    }
    showMapper(headers, rows, sourceName);
    setImportStatus("Some columns were not recognised. Map them, then import.");
  }

  async function loadSample() {
    try {
      const response = await fetch(SAMPLE_URL);
      if (!response.ok) throw new Error("missing sample");
      ingestCsv(await response.text(), "sample export");
    } catch {
      setImportStatus("Could not load the sample CSV. Serve the folder over HTTP, or upload sample/insights-service-export.csv.");
    }
  }

  els.file.addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    ingestCsv(await file.text(), file.name);
    event.target.value = "";
  });

  els.loadSample.addEventListener("click", loadSample);

  els.clearData.addEventListener("click", () => {
    if (!confirm("Clear imported vehicles and reminder status from this browser?")) return;
    Object.assign(state, defaultState());
    saveState();
    hideMapper();
    setImportStatus("Local data cleared.");
    render();
  });

  els.mapper.addEventListener("click", (event) => {
    if (event.target.id === "cancel-mapping") {
      hideMapper();
      setImportStatus("Import cancelled.");
    }
    if (event.target.id === "apply-mapping" && pendingImport) {
      finishImport(pendingImport.rows, readMappingFromForm(), pendingImport.sourceName);
    }
  });

  els.search.addEventListener("input", render);
  els.statusFilter.addEventListener("change", render);
  els.horizon.addEventListener("change", () => {
    state.settings.horizonDays = Number(els.horizon.value);
    saveState();
    render();
  });
  els.interval.addEventListener("change", () => {
    state.settings.serviceIntervalDays = Number(els.interval.value);
    saveState();
    render();
  });

  els.tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeList = tab.dataset.list;
      els.tabs.forEach((other) => other.classList.toggle("active", other === tab));
      render();
    });
  });

  document.body.addEventListener("click", (event) => {
    const button = event.target.closest("[data-status]");
    if (!button) return;
    setReminder(button.dataset.chassis, button.dataset.kind, { status: button.dataset.status });
  });

  document.body.addEventListener("change", (event) => {
    const input = event.target.closest("[data-note-chassis]");
    if (!input) return;
    setReminder(input.dataset.noteChassis, input.dataset.noteKind, { note: input.value.trim() });
  });

  if (state.vehicles.length) {
    setImportStatus(`Restored ${state.vehicles.length} vehicle${state.vehicles.length === 1 ? "" : "s"} from this browser.`);
  }
  render();
})();
