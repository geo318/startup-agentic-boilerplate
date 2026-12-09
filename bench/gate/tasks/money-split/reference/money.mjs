// Reference solution, used only by the benchmark's own tests.

const DECIMALS = { JPY: 0, USD: 2, EUR: 2, KWD: 3 };

function decimals(currency) {
  if (!(currency in DECIMALS)) throw new Error(`unknown currency ${currency}`);
  return DECIMALS[currency];
}

function toMinor(amount, places) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match || (match[3] ?? "").length > places) throw new Error(`bad amount "${amount}"`);
  const minor = BigInt(match[2] + (match[3] ?? "").padEnd(places, "0"));
  return { negative: match[1] === "-", minor };
}

function format(minor, places, negative) {
  const text = minor.toString().padStart(places + 1, "0");
  const body = places === 0 ? text : `${text.slice(0, -places)}.${text.slice(-places)}`;
  return negative && minor !== 0n ? `-${body}` : body;
}

export function split(amount, currency, parts) {
  const places = decimals(currency);
  const { negative, minor } = toMinor(amount, places);
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError("parts must be a whole number of at least 1");
  const count = BigInt(parts);
  const base = minor / count;
  const extra = minor % count;
  return Array.from({ length: parts }, (_, index) => format(base + (BigInt(index) < extra ? 1n : 0n), places, negative));
}

// Weights become exact fractions by scaling their decimal digits to integers.
function scaled(weights) {
  const digits = Math.max(...weights.map((weight) => (String(weight).split(".")[1] ?? "").length));
  return weights.map((weight) => BigInt(Math.round(weight * 10 ** digits)));
}

export function allocate(amount, currency, weights) {
  const places = decimals(currency);
  const { negative, minor } = toMinor(amount, places);
  if (!Array.isArray(weights) || weights.length === 0 || weights.some((weight) => !(weight >= 0))) {
    throw new RangeError("weights must be non-negative numbers");
  }
  const units = scaled(weights);
  const total = units.reduce((sum, unit) => sum + unit, 0n);
  if (total === 0n) throw new RangeError("weights add up to zero");
  const shares = units.map((unit, index) => ({ index, floor: (minor * unit) / total, rest: (minor * unit) % total }));
  let left = minor - shares.reduce((sum, share) => sum + share.floor, 0n);
  const order = [...shares].sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1));
  for (const share of order) {
    if (left === 0n) break;
    share.floor += 1n;
    left -= 1n;
  }
  return shares.map((share) => format(share.floor, places, negative));
}
