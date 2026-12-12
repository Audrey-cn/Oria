/**
 * ModelClient port — the model-provider boundary. Request and stream-event data
 * live in the owned model contract; this port only defines the core capability.
 */

import type { CoreModelRequest, ModelStreamChunk } from '../contracts/model';

export type {
  CoreToolSpec,
  CoreToolCall,
  CoreToolResult,
  CoreModelFilePart,
  CoreModelImagePart,
  CoreModelMessage,
  CoreModelRequest,
  ModelStreamChunk,
  ModelStopReason,
} from '../contracts/model';

export interface ModelClient {
  stream(request: CoreModelRequest): AsyncIterable<ModelStreamChunk>;
}
