import type { Check, EvidenceItem } from '../types/check.js';

const CAP = 25;
const POINTS_PER_CATEGORY = 5;

const BUILTIN_CATEGORY_ALIASES: Record<string, string[]> = {
  auth: ['auth', 'authentication', 'authorization', 'authorize'],
  security: ['security'],
  permissions: ['permissions', 'permission'],
  roles: ['roles', 'role'],
  database: ['database', 'databases'],
  migration: ['migration', 'migrations'],
  schema: ['schema', 'schemas'],
  config: ['config', 'configs', 'configuration'],
  infra: ['infra'],
  terraform: ['terraform'],
  helm: ['helm'],
  kubernetes: ['kubernetes', 'k8s'],
  ci: ['ci'],
  dependencies: ['dependencies'],
  lockfiles: ['lockfiles'],
  'public-api': ['public-api'],
  'api-contracts': ['api-contracts'],
  serialization: ['serialization'],
  deserialization: ['deserialization'],
  crypto: ['crypto'],
  secrets: ['secrets', 'secret'],
  logging: ['logging'],
  observability: ['observability'],
};

function aliasesFor(category: string): string[] {
  const key = category.toLowerCase();
  return BUILTIN_CATEGORY_ALIASES[key] ?? [key];
}

// Risk path matching is conservative. It uses exact category names and
// explicit aliases to avoid false positives such as `auth` matching
// `author`. Slash-containing categories (e.g. `.github/workflows`) keep
// the substring-on-full-path semantics. Hyphenated tokens (e.g. `public-api`)
// are treated as single segments — they do NOT split on `-`.
function matchesCategory(path: string, category: string): boolean {
  const cat = category.toLowerCase();
  if (cat.includes('/')) {
    return path.toLowerCase().includes(cat);
  }
  const aliases = aliasesFor(cat);
  const segments = path.toLowerCase().split('/').filter(Boolean);
  return segments.some((seg) => aliases.includes(seg));
}

export const riskPathsCheck: Check = {
  id: 'risk-paths',
  title: 'Risky paths',
  run(ctx, cfg) {
    const hitsByCategory = new Map<string, string[]>();
    for (const file of ctx.changedFiles) {
      for (const cat of cfg.riskPaths) {
        if (matchesCategory(file.path, cat)) {
          const list = hitsByCategory.get(cat) ?? [];
          list.push(file.path);
          hitsByCategory.set(cat, list);
        }
      }
    }
    if (hitsByCategory.size === 0) return null;

    const points = Math.min(CAP, hitsByCategory.size * POINTS_PER_CATEGORY);

    const sortedCategories = [...hitsByCategory.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const evidence: EvidenceItem[] = sortedCategories.map(([cat, paths]) => {
      const sortedPaths = [...paths].sort();
      return {
        kind: 'risky-category',
        detail: `Touches risky category: ${cat}`,
        path: sortedPaths[0]!,
        meta: { category: cat, fileCount: paths.length },
      };
    });

    return {
      id: 'risk-paths',
      title: 'Risky paths',
      severity: points >= 15 ? 'high' : 'medium',
      scoreImpact: points,
      evidence,
      explanation: `PR touches ${hitsByCategory.size} risky path categor${hitsByCategory.size === 1 ? 'y' : 'ies'}.`,
      reviewerAction: 'Review risky-category changes first.',
      authorAction: 'Call out why the risky-category change is needed and how it was validated.',
    };
  },
};
