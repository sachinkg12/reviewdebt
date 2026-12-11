import { analyzeGraph, planReview } from '@reviewdebt/graph';
import { sourceCompatibilityPlugin, collectFindings, reviewAttention } from '@reviewdebt/analysis';
import { builtinChecks, defaultConfig, scan } from '@reviewdebt/core';
import type { ChangedFile } from '@reviewdebt/core';
import type { Analysis } from './types.js';

/** Synthetic example, never presented as production adoption or measured impact. */
export function demoAnalysis(revision: 'initial' | 'followup' = 'initial'): Analysis {
  const old: Record<string, string> = {
    'src/api/payments.ts': "import { charge } from '../billing/charge';\nexport async function createPayment(id: string, amount: number) {\n  return charge(id, amount);\n}\n",
    'src/billing/charge.ts': "import { savePayment } from '../storage/payments';\nexport async function charge(id: string, amount: number) {\n  return savePayment(id, amount);\n}\n",
    'src/storage/payments.ts': "export async function savePayment(id: string, amount: number) {\n  return { id, amount, status: 'paid' };\n}\n",
    'src/auth/authorize.ts': "export function authorize(user: string) {\n  return user.length > 0;\n}\n",
    'src/checkout/submit.ts': "import { createPayment } from '../api/payments';\nexport const submitOrder = (id: string) => createPayment(id, 100);\n",
    'src/billing/charge.test.ts': "import { charge } from './charge';\nexport async function testCharge() {\n  const payment = await charge('order-1', 100);\n  if (payment.status !== 'paid') throw new Error('Expected paid');\n}\n",
  };
  const updated: Record<string, string> = { ...old,
    'src/api/payments.ts': "import { charge } from '../billing/charge';\nimport { authorize } from '../auth/authorize';\nexport async function createPayment(id: string, amount: number, user: string) {\n  if (!authorize(user)) throw new Error('Unauthorized');\n  return charge(id, amount);\n}\n",
    'src/billing/charge.ts': "import { savePayment, findPayment } from '../storage/payments';\nexport async function charge(id: string, amount: number) {\n  const existing = await findPayment(id);\n  if (existing) return existing;\n  return savePayment(id, amount);\n}\n",
    'src/storage/payments.ts': "const payments = new Map<string, { id: string; amount: number; status: string }>();\nexport async function findPayment(id: string) {\n  return payments.get(id);\n}\nexport async function savePayment(id: string, amount: number) {\n  const payment = { id, amount, status: 'paid' };\n  payments.set(id, payment);\n  return payment;\n}\n",
  };
  if (revision === 'followup') {
    updated['src/checkout/submit.ts'] = "import { createPayment } from '../api/payments';\nexport const submitOrder = (id: string, user: string) => createPayment(id, 100, user);\n";
    updated['src/billing/charge.test.ts'] = "import { charge } from './charge';\nexport async function testCharge() {\n  const first = await charge('order-1', 100);\n  const second = await charge('order-1', 100);\n  if (first.id !== second.id) throw new Error('Expected same payment');\n}\n";
  }
  const changedFiles: ChangedFile[] = Object.keys(updated).filter((p) => old[p] !== updated[p as keyof typeof updated]).map((path) => ({ path, status: 'modified', addedLines: updated[path as keyof typeof updated].split('\n').length, deletedLines: old[path]!.split('\n').length, isBinary: false, isGenerated: false }));
  const before = { ref: 'demo-base', files: Object.entries(old).map(([path, content]) => ({ path, content })) };
  const after = { ref: revision === 'initial' ? 'demo-head' : 'demo-head-2', files: Object.entries(updated).map(([path, content]) => ({ path, content })) };
  const files = changedFiles.map((f) => ({ path: f.path, before: old[f.path]!, after: updated[f.path as keyof typeof updated],
    patch: `--- a/${f.path}\n+++ b/${f.path}\n@@ -1,${old[f.path]!.split('\n').length - 1} +1,${updated[f.path as keyof typeof updated].split('\n').length - 1} @@\n` + old[f.path]!.split('\n').filter(Boolean).map((l) => '-' + l).join('\n') + '\n' + updated[f.path as keyof typeof updated].split('\n').filter(Boolean).map((l) => '+' + l).join('\n') }));
  const context = { baseRef: before.ref, headRef: after.ref, changedFiles, fileDiffs: files.map((f) => ({ path: f.path, patch: f.patch, isBinary: false })),
    commits: [], prTitle: 'Add payment lookup and authorization', prBody: 'Add a lookup before saving a payment and require a user at the API boundary.',
    prLabels: [], prBranchName: 'feature/payment-lookup', linkedIssues: [], ciChecks: [], ciOverallStatus: 'unavailable' as const, repositoryMetadata: {} };
  const graph = analyzeGraph(before, after, changedFiles);
  for (const [path, content] of Object.entries(updated)) if (!files.some((f) => f.path === path)) {
    files.push({ path, patch: '', before: old[path]!, after: content });
  }
  const analysis: Analysis = { id: revision === 'initial' ? 'demo-payments' : 'demo-payments-followup', title: context.prTitle, description: context.prBody, repository: 'example / commerce', demo: true,
    contributions: [sourceCompatibilityPlugin.analyze({ before, after, changed: changedFiles, graph })],
    graph, plan: planReview(graph, files), report: scan({ context, config: defaultConfig(), checks: builtinChecks }), files,
    warnings: ['Synthetic example. No production data, usage, or experiment result is implied.',
      'The lookup and save are separate operations; the example does not establish concurrency-safe idempotency.',
      'The existing score is a heuristic, not a measured probability or validated estimate of review time.'] };
  analysis.findingReview = collectFindings(analysis); analysis.attention = reviewAttention(analysis); return analysis;
}

