// Text for sizes given by their base-2 logarithm, which may be far outside the
// float64 range: 2^-3321.9 reads "1.000e-1000".

export function formatLog2(log2: number, digits: number): string {
  const log10 = log2 * Math.log10(2);
  let exponent = Math.floor(log10);
  let mantissa = (10 ** (log10 - exponent)).toFixed(digits);
  if (mantissa.startsWith("10")) {
    exponent += 1;
    mantissa = (1).toFixed(digits);
  }
  return `${mantissa}e${exponent >= 0 ? "+" : ""}${exponent}`;
}

// Reads a positive decimal, with or without an exponent. NaN when it is not one.
export function parseLog2(text: string | null): number {
  const match = /^(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i.exec((text ?? "").trim());
  if (match === null) {
    return Number.NaN;
  }
  const mantissa = Number(match[1]);
  return mantissa > 0 ? Math.log2(mantissa) + Number(match[2] ?? 0) * Math.log2(10) : Number.NaN;
}
