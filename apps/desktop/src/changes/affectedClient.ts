import type {
  MetaprojectCatalog, MetaprojectNeighbors, MetaprojectRequest,
} from "../../../../src/integrations/metaproject-explorer-contract";
import { requestMetaproject } from "../platform/metaproject";
import type { AffectedClient } from "./affected";

/** Binds the loader's two calls to one checkout through the Desktop Metaproject client. */
export function createAffectedClient(cwd: string): AffectedClient {
  return {
    catalog: () => requestMetaproject<MetaprojectCatalog>(cwd, { action: "catalog" }),
    neighbors: (request: Extract<MetaprojectRequest, { action: "neighbors" }>) =>
      requestMetaproject<MetaprojectNeighbors>(cwd, request),
  };
}
