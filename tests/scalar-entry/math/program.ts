/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/** Operands on each side of every branch in the four functions. */
export const mathEdges: readonly number[] = [
  0,
  0.5,
  0.49999999999999994,
  0.5000000000000001,
  1,
  1.5,
  2.5,
  3.4999999999999996,
  4.5,
  1e-300,
  5e-324,
  65535,
  65536,
  65537,
  8388608.5,
  2147483647,
  2147483647.5,
  2147483648,
  2147483649,
  4294967295,
  4294967295.5,
  4294967296,
  4294967297.5,
  2251799813685247.5,
  2251799813685248.5,
  4503599627370494.5,
  4503599627370495.5,
  4503599627370496,
  4503599627370497,
  9007199254740991,
  9007199254740992,
  1.8446744073709552e19,
  1.3835058055282164e19,
  1e300,
  1.7976931348623157e308,
  Infinity,
  NaN,
  ...Array.from({ length: 32 }, (_, bit) => 2 ** bit * 1.75),
].flatMap((n) => [n, -n]);

function literal(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return Object.is(n, -0) ? "-0" : n.toExponential();
}

/** Print the four functions, one line for each pair of operands. */
export function mathProgram(
  pairs: readonly (readonly [number, number])[],
): string {
  const rows = pairs.map(([x, y]) => `  [${literal(x)}, ${literal(y)}],`);
  return `const pairs = [
${rows.join("\n")}
];
function show(n) {
  return n === 0 && 1 / n < 0 ? "-0" : String(n);
}
for (let i = 0; i < pairs.length; i++) {
  const x = pairs[i][0];
  const y = pairs[i][1];
  console.log(
    show(Math.round(x)) +
      " " + show(Math.sign(x)) +
      " " + show(Math.clz32(x)) +
      " " + show(Math.imul(x, y)),
  );
}
`;
}
