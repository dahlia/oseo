import { inject, parse } from "regexparam";

const { keys, pattern } = parse("/books/:id/:chapter?");
console.log(JSON.stringify(keys));
console.log(JSON.stringify(pattern.exec("/books/42/intro")));
console.log(pattern.test("/authors/42"));
console.log(inject("/books/:id/:chapter?", { id: 42 }));
