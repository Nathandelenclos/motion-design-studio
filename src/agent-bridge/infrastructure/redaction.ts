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
    stream(emit: (text: string) => void) {
      let pending = "";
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
          if (safe.length > hold) emit(safe.slice(0, safe.length - hold));
          pending = hold ? safe.slice(-hold) : "";
        },
        flush() {
          if (pending) emit(redact(pending));
          pending = "";
        },
      };
    },
  };
}
