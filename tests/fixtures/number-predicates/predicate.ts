"use strict";

function numberPredicate(value: unknown, predicate: number): boolean {
  if (typeof value !== "number") return false;
  if (predicate === 0) return value - value === 0;
  if (predicate === 3) return value !== value;
  if (value % 1 !== 0) return false;
  return (
    predicate === 1 || (value >= -9007199254740991 && value <= 9007199254740991)
  );
}
