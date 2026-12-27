import type { WorkCommand } from './types';

export type PreparedAction = Omit<WorkCommand, 'operationId'> & {
  title: string;
  help: string;
  plan?: {
    criteria: string[];
    results: { title: string; deliverable: string; criteria: string[] }[];
  };
  scopeFlowId?: string;
};
