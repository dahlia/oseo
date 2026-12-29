import {
  openRecord,
  recordAnswer,
  recordCall,
  recordHasCallable,
  recordLength,
  recordValue,
  // @ts-expect-error Only the composed runtime resolves this private module.
} from "oseo:private/record";

/**
 * Run the field initializers of one instance in order. The record holds the
 * instance, then a key and an initializer for each field. An answer inserts
 * the field natively before the next initializer runs, so that initializer
 * can already read it.
 */
export function initialize(token: symbol): number {
  const record = openRecord(token);
  const instance = recordValue(record, 0);
  const length = recordLength(record);
  let index = 1;
  while (index < length) {
    recordAnswer(
      record,
      index,
      recordHasCallable(record, index + 1)
        ? recordCall(record, index + 1, instance)
        : void 0,
    );
    index = index + 2;
  }
  return 0;
}
