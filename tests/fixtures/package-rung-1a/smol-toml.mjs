import { parse, stringify } from "smol-toml";

const parsed = parse('title = "Oseo"\n[database]\nports = [80, 443]\n');
console.log(JSON.stringify([parsed.title, parsed.database.ports]));
console.log(JSON.stringify(parse(stringify(parsed))));
