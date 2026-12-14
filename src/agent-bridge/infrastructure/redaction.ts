// Quoted paths can contain spaces. Preserve surrounding markup and URL schemes.
const pathStart = String.raw`(?:file:[\\/]+|[a-z]:[\\/]|\\\\|(?<!:)(?:\\?/){2}|\\?/(?!\\?/))`;
const absolutePath = new RegExp(
  String.raw`(?:(\\"|(?<![\w.~/\\-])["'\x60])${pathStart}(?:(?!\1)[^\r\n])*(?:\1|(?=[\r\n]|$))|(?<![\w.~/\\-])(-I)?(?!(?<=<)/[a-z][\w:-]*[ \t]*>)${pathStart}(?:\\[ \t]|[^\s"'\x60<>*])*)`,
  "giu",
);
const pathPrefix = /((?:\\"|(?<![\w.~/\\-])(?:["'`]|-I?))(?:f(?:i(?:l(?:e:?)?)?)?|[a-z]:?|\\)?|(?<![\w.~/\\-])(?:f(?:i(?:l(?:e:?)?)?)?|[a-z]:?)|\\)$/iu;

export function secretRedaction(values: (string | undefined)[]) {
  const secrets = [...new Set(values.filter((value): value is string => Boolean(value)))];
  secrets.sort((first, second) => second.length - first.length);
  const marker = "[redacted]";

  function redact(text: string) {
    for (const secret of secrets) text = text.replaceAll(secret, marker);
    return text;
  }

  return {
    redact,
    display: (text: string) => redact(text).replace(absolutePath, "$2[path]"),
    stream(emit: (text: string) => void) {
      let pending = "";
      let pathTail = "";
      let context = "";
      function writeDisplay(text: string, done = false) {
        const source = context + pathTail + text;
        pathTail = "";
        let safe = source.replace(absolutePath, (value, quote: string | undefined, flag: string | undefined, offset: number) => {
          if (!done && offset + value.length === source.length && (!quote || !value.endsWith(quote))) {
            pathTail = value;
            return "";
          }
          return `${flag ?? ""}[path]`;
        });
        if (!done && !pathTail) {
          pathTail = pathPrefix.exec(safe)?.[1] ?? "";
          if (pathTail) safe = safe.slice(0, -pathTail.length);
        }
        safe = safe.slice(context.length);
        if (safe) {
          // Retain the preceding boundary without matching a path inside already emitted text.
          const last = safe.slice(-1);
          context = last === "<" || last === ":" ? last : /[\w.~/\\-]/u.test(last) ? "~" : " ";
          emit(safe);
        }
      }
      return {
        write(text: string) {
          pending += text;
          const safe = redact(pending);
          // Keep any suffix that could complete a secret in the next ACP update.
          let hold = 0;
          for (const secret of secrets) {
            for (let length = Math.min(safe.length, secret.length - 1); length > hold; length--) {
              if (safe.endsWith(secret.slice(0, length))) {
                hold = length;
                break;
              }
            }
          }
          if (safe.length > hold) writeDisplay(safe.slice(0, safe.length - hold));
          pending = hold ? safe.slice(-hold) : "";
        },
        flush() {
          writeDisplay(pending ? marker : "", true);
          pending = "";
          context = "";
        },
      };
    },
  };
}
