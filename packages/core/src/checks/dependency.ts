import type { Check, CheckResult, EvidenceItem } from '../types/check.js';

const CAP = 10;
const POINTS_LOCKFILE = 5;
const POINTS_MANIFEST_ONLY = 3;
const POINTS_MULTI_ECOSYSTEM = 3;
const MEDIUM_SEVERITY_THRESHOLD = 8;

interface ManifestEntry {
  pattern: RegExp;
  ecosystem: string;
  isLockfile: boolean;
}

const MANIFESTS: ManifestEntry[] = [
  { pattern: /(^|\/)package-lock\.json$/i, ecosystem: 'npm', isLockfile: true },
  { pattern: /(^|\/)pnpm-lock\.yaml$/i, ecosystem: 'pnpm', isLockfile: true },
  { pattern: /(^|\/)yarn\.lock$/i, ecosystem: 'yarn', isLockfile: true },
  { pattern: /(^|\/)package\.json$/i, ecosystem: 'npm', isLockfile: false },
  { pattern: /(^|\/)poetry\.lock$/i, ecosystem: 'python-poetry', isLockfile: true },
  { pattern: /(^|\/)Pipfile\.lock$/i, ecosystem: 'python-pipenv', isLockfile: true },
  { pattern: /(^|\/)requirements\.txt$/i, ecosystem: 'python-pip', isLockfile: false },
  { pattern: /(^|\/)Cargo\.lock$/i, ecosystem: 'rust', isLockfile: true },
  { pattern: /(^|\/)Cargo\.toml$/i, ecosystem: 'rust', isLockfile: false },
  { pattern: /(^|\/)go\.sum$/i, ecosystem: 'go', isLockfile: true },
  { pattern: /(^|\/)go\.mod$/i, ecosystem: 'go', isLockfile: false },
  { pattern: /(^|\/)Gemfile\.lock$/i, ecosystem: 'ruby', isLockfile: true },
  { pattern: /(^|\/)pom\.xml$/i, ecosystem: 'maven', isLockfile: false },
  { pattern: /(^|\/)build\.gradle(\.kts)?$/i, ecosystem: 'gradle', isLockfile: false },
  { pattern: /(^|\/)gradle\.lockfile$/i, ecosystem: 'gradle', isLockfile: true },
];

export const dependencyCheck: Check = {
  id: 'dependency',
  title: 'Dependency change',
  run(ctx): CheckResult | null {
    const hits: Array<{ path: string; manifest: ManifestEntry }> = [];
    for (const f of ctx.changedFiles) {
      for (const m of MANIFESTS) {
        if (m.pattern.test(f.path)) {
          hits.push({ path: f.path, manifest: m });
          break;
        }
      }
    }
    if (hits.length === 0) return null;

    const hasLockfile = hits.some((h) => h.manifest.isLockfile);
    const hasManifestOnly = !hasLockfile && hits.some((h) => !h.manifest.isLockfile);
    const ecosystems = new Set(hits.map((h) => h.manifest.ecosystem));
    const multiEcosystem = ecosystems.size > 1;

    let raw = 0;
    if (hasLockfile) raw += POINTS_LOCKFILE;
    if (hasManifestOnly) raw += POINTS_MANIFEST_ONLY;
    // The multi-ecosystem bonus scales by additional ecosystems because each
    // extra ecosystem adds separate review burden (different tooling, different
    // resolver semantics, different supply-chain surface).
    if (multiEcosystem) raw += (ecosystems.size - 1) * POINTS_MULTI_ECOSYSTEM;

    const points = Math.min(CAP, raw);

    const sortedHits = [...hits].sort((a, b) => a.path.localeCompare(b.path));
    const evidence: EvidenceItem[] = sortedHits.map((h) => ({
      kind: h.manifest.isLockfile ? 'lockfile' : 'manifest',
      detail: `${h.manifest.isLockfile ? 'Lockfile' : 'Manifest'} changed: ${h.path}`,
      path: h.path,
      meta: { ecosystem: h.manifest.ecosystem },
    }));
    if (multiEcosystem) {
      const sortedEcosystems = [...ecosystems].sort();
      evidence.push({
        kind: 'ecosystem-count',
        detail: `Dependency changes span ${ecosystems.size} ecosystems: ${sortedEcosystems.join(', ')}.`,
        meta: { ecosystemCount: ecosystems.size },
      });
    }

    return {
      id: 'dependency',
      title: 'Dependency change',
      severity: points >= MEDIUM_SEVERITY_THRESHOLD ? 'medium' : 'low',
      scoreImpact: points,
      evidence,
      explanation: 'Dependency manifests or lockfiles changed.',
      reviewerAction: 'Verify the dependency change is intentional and run dependency-review tooling separately.',
      authorAction: 'Explain why the dependency change is needed and whether it changes runtime behavior.',
    };
  },
};
