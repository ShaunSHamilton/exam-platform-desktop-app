import { Channel, invoke } from "@tauri-apps/api/core";
import { ExamApi, ExamError } from "./api";

type Reply =
  | { kind: "json"; value: unknown }
  | { kind: "audio"; bytes: number[]; mime: string; remaining: string | null }
  | { kind: "empty" };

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
            captured: new Channel<boolean>(operation.captured),
          }
        : { operation };
    const reply = await invoke<Reply>("deliver", args);
    switch (reply.kind) {
      case "json":
        return Response.json(reply.value);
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
