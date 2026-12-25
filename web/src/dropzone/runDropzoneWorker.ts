import type {
  DropzoneWorkerPayload,
  DropzoneWorkerRequest,
  DropzoneWorkerResponse,
} from "./dropzoneWorker.ts";
import type { DropzoneFileInput } from "./parseClientYaml.ts";

let nextRequestId = 1;

export function isDropzoneDisabled(search?: string): boolean {
  const flag = (globalThis as { __AINE_DROPZONE_DISABLED__?: boolean }).__AINE_DROPZONE_DISABLED__;
  if (flag === true) {
    return true;
  }
  const raw =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  const qs = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
  const values = qs.getAll("dropzone").map((v) => v.trim().toLowerCase());
  return values.some((v) => v === "0" || v === "false");
}

export interface RunDropzoneOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Parses YAML files inside an isolated module Web Worker with a hard timeout
 * and immediate termination on completion, error, timeout, or abort.
 */
export function parseInDropzoneWorker(
  files: DropzoneFileInput[],
  options: RunDropzoneOptions = {}
): Promise<DropzoneWorkerPayload> {
  if (isDropzoneDisabled()) {
    return Promise.reject(new Error("Local Dropzone is disabled by configuration."));
  }

  const timeoutMs = options.timeoutMs ?? 2000;
  const signal = options.signal;

  if (signal?.aborted) {
    return Promise.reject(new Error("Parsing canceled."));
  }

  return new Promise<DropzoneWorkerPayload>((resolve, reject) => {
    const id = nextRequestId++;
    let settled = false;
    const worker = new Worker(new URL("./dropzoneWorker.ts", import.meta.url), {
      type: "module",
    });

    const cleanup = () => {
      window.clearTimeout(timer);
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      worker.onmessage = null;
      worker.onmessageerror = null;
      worker.onerror = null;
      worker.terminate();
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      finishError(new Error("Parsing canceled."));
    };

    const timer = window.setTimeout(() => {
      finishError(
        new Error(`YAML parsing exceeded ${timeoutMs} ms timeout and was terminated.`)
      );
    }, timeoutMs);

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<DropzoneWorkerResponse>) => {
      const msg = event.data;
      if (!msg || msg.id !== id || settled) return;
      settled = true;
      cleanup();
      if (msg.ok) {
        resolve(msg.result);
      } else {
        reject(new Error(msg.error));
      }
    };

    worker.onmessageerror = () => {
      finishError(new Error("Worker failed to deserialize parsed topology."));
    };

    worker.onerror = (event) => {
      finishError(new Error(event.message || "Worker failed while parsing YAML."));
    };

    const req: DropzoneWorkerRequest = { id, files };
    try {
      worker.postMessage(req);
    } catch (err) {
      finishError(
        new Error(err instanceof Error ? err.message : "Failed to dispatch YAML to worker.")
      );
    }
  });
}
