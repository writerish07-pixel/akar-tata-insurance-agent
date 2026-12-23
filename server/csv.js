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

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

export function normalizeHeader(value) {
  return String(value || "")
    .replace(/^\uFEFF/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export function parseCsv(text) {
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
  const hasDueField =
    mapping.warrantyEnd != null || mapping.lastService != null || mapping.extendedEnd != null || mapping.nextService != null;
  return hasId && hasDueField;
}

function makeDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

export function parseDate(value) {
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
  return null;
}

export function toIso(date) {
  if (!date) return "";
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

export function todayIso(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDaysIso(iso, days) {
  const date = parseDate(iso);
  if (!date) return "";
  date.setUTCDate(date.getUTCDate() + days);
  return toIso(date);
}

export function diffDays(fromIso, toIsoValue) {
  const from = parseDate(fromIso);
  const to = parseDate(toIsoValue);
  if (!from || !to) return null;
  return Math.round((to - from) / 86400000);
}

function cell(row, mapping, field) {
  const index = mapping[field];
  return index == null ? "" : String(row[index] || "").trim();
}

function dateCell(row, mapping, field) {
  const raw = cell(row, mapping, field);
  const parsed = parseDate(raw);
  if (parsed) return toIso(parsed);
  const serial = Number(raw);
  if (Number.isFinite(serial) && serial > 20000 && serial < 80000) {
    return toIso(new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000));
  }
  return "";
}

export function vehiclesFromRows(rows, sourceLabel = "CSV") {
  if (!rows || rows.length < 2) {
    throw new Error(`${sourceLabel} needs a header row and at least one vehicle.`);
  }
  const mapping = autoMap(rows[0]);
  if (!mappingIsUsable(mapping)) {
    throw new Error(`${sourceLabel} headers were not recognised. Need chassis or registration, plus a service or warranty date.`);
  }
  const vehicles = [];
  let skipped = 0;
  rows.slice(1).forEach((row) => {
    const chassis = cell(row, mapping, "chassis") || cell(row, mapping, "registration");
    if (!chassis) {
      skipped += 1;
      return;
    }
    vehicles.push({
      chassis,
      registration: cell(row, mapping, "registration"),
      name: cell(row, mapping, "customer") || "Unknown customer",
      mobile: cleanMobile(cell(row, mapping, "mobile")),
      model: cell(row, mapping, "model"),
      warrantyEnd: dateCell(row, mapping, "warrantyEnd"),
      lastService: dateCell(row, mapping, "lastService"),
      extendedEnd: dateCell(row, mapping, "extendedEnd"),
      nextService: dateCell(row, mapping, "nextService"),
    });
  });
  return { vehicles, skipped };
}

// Reports write the same number as 98290..., 098290..., +91 98290... or two numbers in one cell.
// Keep the first real mobile as 10 digits. Anything else keeps its digits, so staff can see and correct it.
export function cleanMobile(value) {
  const text = String(value || "");
  for (const part of [text, ...text.split(/[,;/&|\n]+/)]) {
    const digits = part.replace(/\D/g, "").replace(/^0+/, "");
    const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
    if (/^[6-9]\d{9}$/.test(local)) return local;
  }
  return text.replace(/\D/g, "");
}

export function vehiclesFromCsv(text) {
  return vehiclesFromRows(parseCsv(text), "CSV");
}
