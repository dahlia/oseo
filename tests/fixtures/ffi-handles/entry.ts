import { create, open, read, readSession } from "./handles.ffi.js";

export function probe(seed: number): number {
  const context = create(seed);
  if (context === null) return -1;
  const value = read(context);
  const alias = context;
  if (!alias.close() || context.close()) return -2;
  const opened = open(0);
  if (opened.length === 1) return -3;
  const session = readSession(opened[1]) + read(opened[2]);
  if (!opened[1].close() || !opened[2].close()) return -4;
  return value + session;
}
