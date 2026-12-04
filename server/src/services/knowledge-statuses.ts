import type { Db } from "../db/db.js";
import { KnowledgeEvaluationService } from "./knowledge-evaluations.js";
export type { KnowledgeStatusesView } from "./knowledge-evaluations.js";

/**
 * Legacy parent markings remain in their original table for provenance, but
 * are never a source of inferred mastery or training labels.
 */
export class KnowledgeStatusesService {
  private readonly evaluations: KnowledgeEvaluationService;
  constructor(db: Db) { this.evaluations = new KnowledgeEvaluationService(db); }

  list(user: string) { return this.evaluations.read(user); }
}
