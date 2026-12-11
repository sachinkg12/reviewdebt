import type { StateStore } from '../ports/storage.js';
import type { ChangeAnalysis } from '../types.js';
import { collectFindings, reviewAttention } from '../domain/findings.js';
import { ReviewHistoryRepository } from './repository.js';
export async function attachReviewHistory(analysis: ChangeAnalysis, store: StateStore, scope: string,
  isAncestor: (previous: string, current: string) => Promise<boolean>): Promise<void> {
  analysis.findingReview = collectFindings(analysis, analysis.semanticReview); analysis.attention = reviewAttention(analysis);
  const history = new ReviewHistoryRepository(store), repositoryId = analysis.repositoryId ?? analysis.repository;
  const previous = await history.get(repositoryId, scope);
  if (previous && previous.headRef !== analysis.graph.headRef && !await isAncestor(previous.headRef, analysis.graph.headRef)) throw new Error('The requested revision is not a verified successor of this history. Choose a new scope for a rewritten or unrelated branch.');
  analysis.history = await history.record(analysis, scope, previous?.headRef);
}
