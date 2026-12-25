import { analyzeClientHeuristics } from "../domain/clientHeuristics.ts";
import type { HeuristicFinding } from "../domain/types.ts";
import {
  parseClientYamlFiles,
  type DropzoneFileInput,
  type DropzoneParseResult,
} from "./parseClientYaml.ts";

export interface DropzoneWorkerRequest {
  id: number;
  files: DropzoneFileInput[];
}

export interface DropzoneWorkerPayload extends DropzoneParseResult {
  findings: HeuristicFinding[];
}

export type DropzoneWorkerResponse =
  | { id: number; ok: true; result: DropzoneWorkerPayload }
  | { id: number; ok: false; error: string };

interface WorkerSelfScope {
  onmessage: ((event: MessageEvent<DropzoneWorkerRequest>) => void) | null;
  postMessage: (message: DropzoneWorkerResponse) => void;
}

const workerScope = globalThis as unknown as WorkerSelfScope;

workerScope.onmessage = (event: MessageEvent<DropzoneWorkerRequest>) => {
  const { id, files } = event.data;
  try {
    const parsed = parseClientYamlFiles(files);
    const findings = analyzeClientHeuristics(parsed.topology);
    workerScope.postMessage({
      id,
      ok: true,
      result: { ...parsed, findings },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to parse YAML input.";
    workerScope.postMessage({
      id,
      ok: false,
      error: message,
    });
  }
};
