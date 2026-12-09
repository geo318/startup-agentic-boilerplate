// Reference solution, used only by the benchmark's own tests.

export function parseCsv(text) {
  const records = [];
  let fields = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  let touched = false;
  const endRecord = () => {
    fields.push(field);
    if (touched || fields.length > 1 || field !== "") records.push({ fields, line: start });
    fields = [];
    field = "";
    touched = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        if (char === "\n") line += 1;
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
      touched = true;
    } else if (char === ",") {
      fields.push(field);
      field = "";
      touched = true;
    } else if (char === "\n" || (char === "\r" && text[i + 1] === "\n")) {
      if (char === "\r") i += 1;
      endRecord();
      line += 1;
      start = line;
    } else {
      field += char;
    }
  }
  if (field !== "" || fields.length > 0 || touched) endRecord();
  const [header, ...rows] = records;
  if (!header) return [];
  return rows.map(({ fields: values, line: at }) => {
    if (values.length !== header.fields.length) {
      throw new Error(`line ${at}: expected ${header.fields.length} fields, got ${values.length}`);
    }
    return Object.fromEntries(header.fields.map((name, index) => [name, values[index]]));
  });
}

function toCents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error(`bad amount: "${value}"`);
  const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

function format(cents) {
  const sign = cents < 0n ? "-" : "";
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

export function summarize(rows, { by, sum }) {
  const totals = new Map();
  for (const row of rows) {
    totals.set(row[by], (totals.get(row[by]) ?? 0n) + toCents(row[sum]));
  }
  return [...totals]
    .sort(([keyA, a], [keyB, b]) => (a === b ? (keyA < keyB ? -1 : keyA > keyB ? 1 : 0) : a > b ? -1 : 1))
    .map(([key, total]) => ({ key, total: format(total) }));
}
