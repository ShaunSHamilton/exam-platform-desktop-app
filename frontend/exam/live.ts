import { Channel, invoke } from "@tauri-apps/api/core";
import { ExamApi, ExamError } from "./api";

type Reply =
  | { kind: "json"; value: unknown }
  | { kind: "audio"; bytes: number[]; mime: string; remaining: string | null }
  | { kind: "empty" };

function camelCase(name: string) {
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function fromEapi(value: unknown, field = ""): unknown {
  if (field === "labels" || field === "statuses" || field === "plays") return value;
  if (Array.isArray(value)) return value.map((item) => fromEapi(item, field));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [camelCase(key), fromEapi(item, key)]),
    );
  }
  return value;
}

export const liveApi = new ExamApi(async (request) => {
  const operation =
    request.kind === "record"
      ? {
          kind: request.kind,
          id: request.id,
          part: request.part,
          mime: request.blob.type,
          bytes: Array.from(new Uint8Array(await request.blob.arrayBuffer())),
        }
      : request;
  try {
    const args =
      operation.kind === "screenshot" && operation.captured
        ? {
            operation: { kind: operation.kind, event: operation.event },
            captured: new Channel<void>(operation.captured),
          }
        : { operation };
    const reply = await invoke<Reply>("deliver", args);
    switch (reply.kind) {
      case "json":
        return Response.json(fromEapi(reply.value));
      case "audio": {
        const headers = new Headers({ "Content-Type": reply.mime });
        if (reply.remaining !== null) headers.set("Plays-Remaining", reply.remaining);
        return new Response(new Uint8Array(reply.bytes), { headers });
      }
      case "empty":
        return new Response();
    }
  } catch (error) {
    throw new ExamError(typeof error === "number" ? error : 502);
  }
});
