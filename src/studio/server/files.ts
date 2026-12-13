import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { getMimeType } from "hono/utils/mime";

function publicPath(path: string) {
  return path.length > 0 && path.split(/[\\/]/).every((part) => part && !part.startsWith("."));
}

function within(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

export async function publicFile(root: string, path: string, project = root, strictlyLocal = false) {
  if (!publicPath(path)) return;
  try {
    const directory = await realpath(root);
    const boundary = await realpath(project);
    if (!within(boundary, directory)) return;
    if (directory !== boundary && !publicPath(relative(boundary, directory))) return;
    const target = resolve(directory, path);
    const file = await realpath(target);
    if (strictlyLocal && (file !== target || directory !== resolve(boundary, relative(project, root)))) return;
    if (within(directory, file) && publicPath(relative(directory, file))) return file;
  } catch {
    return;
  }
}

function fileRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || size === 0 || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= 0 && start <= end) return { start, end };
}

export async function sendFile(file: string | undefined, request: Request, strictlyLocal = false): Promise<Response> {
  if (!file) return new Response(null, { status: 404 });
  const handle = await open(file, strictlyLocal ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : "r").catch(() => undefined);
  if (!handle) return new Response(null, { status: 404 });
  let streaming = false;
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || (strictlyLocal && stats.nlink !== 1)) return new Response(null, { status: 404 });
    const headers = new Headers({
      "Content-Type": getMimeType(file) ?? "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Length": String(stats.size),
    });
    const requested = request.headers.get("Range");
    const range = requested ? fileRange(requested, stats.size) : undefined;
    if (requested && !range) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${stats.size}` },
      });
    }
    if (range) {
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${stats.size}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
    }
    const status = range ? 206 : 200;
    if (request.method === "HEAD") return new Response(null, { status, headers });
    const body = Readable.toWeb(handle.createReadStream(range)) as ReadableStream<Uint8Array>;
    streaming = true;
    return new Response(body, { status, headers });
  } finally {
    if (!streaming) await handle.close();
  }
}
