import { parseCookie, stringifyCookie } from "cookie";

const parsed = parseCookie("theme=light; greeting=hello%20world; theme=dark");
console.log(JSON.stringify([parsed.theme, parsed.greeting]));
console.log(
  stringifyCookie({ greeting: parsed.greeting, theme: parsed.theme }),
);
