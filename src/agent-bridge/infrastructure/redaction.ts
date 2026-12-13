// Quoted paths can contain spaces. Preserve surrounding markup and URL schemes.
const absolutePath = /(^|[\s(=[{,;>|&]|:(?=["'`]|\/(?!\/)))(?:(["'`])(?:file:[\\/]+|[a-z]:[\\/]|\\\\|\/)(?:(?!\2)[^\r\n])*(?:\2|(?=[\r\n]|$))|(?:file:[\\/]+|[a-z]:[\\/]|\\\\|\/)(?:\\[ \t]|[^\s"'`<>])*)/giu;
const pathPrefix = /(?:^|[\s(=[{,;>|&]|:(?=["'`]))((?:["'`](?:f(?:i(?:l(?:e:?)?)?)?|[a-z]:?|\\)?|f(?:i(?:l(?:e:?)?)?)?|[a-z]:?|\\))$/iu;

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
    display: (text: string) => redact(text).replace(absolutePath, "$1[path]"),
    stream(emit: (text: string) => void) {
      let pending = "";
      let pathTail = "";
      let context = "";
      function writeDisplay(text: string, done = false) {
        const source = context + pathTail + text;
        pathTail = "";
        let safe = source.replace(absolutePath, (value, lead: string, quote: string | undefined, offset: number) => {
          if (!done && offset + value.length === source.length && (!quote || !value.endsWith(quote))) {
            pathTail = quote ? `${quote}/` : value.endsWith("\\") ? "/\\" : "/";
            return lead;
          }
          return `${lead}[path]`;
        });
        if (!done && !pathTail) {
          pathTail = pathPrefix.exec(safe)?.[1] ?? "";
          if (pathTail) safe = safe.slice(0, -pathTail.length);
        }
        safe = safe.slice(context.length);
        if (safe) {
          // Keep the preceding delimiter so a chunk boundary cannot turn relative text into a path.
          const last = safe.slice(-1);
          context = /[\s(=[{,;>|&:]/u.test(last) ? last : "]";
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
          writeDisplay(redact(pending), true);
          pending = "";
          context = "";
        },
      };
    },
  };
}
