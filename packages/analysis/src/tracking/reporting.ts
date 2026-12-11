import type { ReviewDebtSnapshot, TrackingTrend } from './types.js';
const safe = (text: string) => text.replace(/[\r\n`<>|*_[\]\\]/g, ' ').replaceAll('@', '@\u200b');
/** Contains counts and metadata only; never copies source or imported report bodies. */
export function renderReviewDebt(snapshot: ReviewDebtSnapshot, repositoryUrl?: string, trend?: TrackingTrend): string {
    const c = snapshot.counts, s = snapshot.score;
    const index = s.value === null ? `${s.status}; possible range ${s.lower}–${s.upper}` : `${s.value}/100`;
    const files = snapshot.files.filter(file => file.counts.addedSourceLines).slice(0, 30).map(file => {
        const gap = file.ranges.find(range => range.kind === 'uncovered' || range.kind === 'no-review-evidence') ?? file.ranges[0];
        const url = repositoryUrl && /^https:\/\//.test(repositoryUrl) ? `${repositoryUrl.replace(/\/$/, '')}/blob/${encodeURIComponent(snapshot.headRef)}/${file.path.split('/').map(encodeURIComponent).join('/')}#L${gap?.startLine ?? 1}` : undefined;
        return `| ${url ? `[${safe(file.path)}](${url})` : safe(file.path)} | ${file.counts.addedSourceLines} | ${file.counts.noReviewEvidenceLines} / ${file.counts.reviewUnknownLines} | ${file.counts.uncoveredChangedLines} / ${file.counts.coverageUnknownLines} |`;
    });
    const trendText = trend ? `Retained observations: ${trend.observations}; ${trend.omittedEntries} older observations omitted. First local observation: ${safe(trend.firstObservedAt)}; age ${trend.ageSeconds}s. This is not historical PR creation time.\n\n` +
        (trend.previous ? `Previous head ${safe(trend.previous.headRef.slice(0, 12))}: ${trend.previous.counts.addedSourceLines} added source lines; current ${snapshot.counts.addedSourceLines}. Index change: ${trend.comparable ? trend.scoreDelta ?? 'unknown (incomplete input)' : 'not comparable (policy changed)'}. A changed workload is not proof of completed review.\n\n` : 'No previous observation to compare.\n\n') : 'No local trend supplied. Record observations explicitly to track age and changes.\n\n';
    return `### Review debt tracking\n\nEvidence-gap index: **${index}**. Higher means more recorded gaps. This is separate from the original triage score.\n\n` + trendText +
        `| Observation | Lines |\n| --- | ---: |\n| Added source / deleted source | ${c.addedSourceLines} / ${c.deletedSourceLines} |\n| Declared AI / human / unknown attribution | ${c.aiLines} / ${c.humanAttributedLines} / ${c.attributionUnknownLines} |\n| Human review evidence / no recorded evidence / unknown | ${c.reviewEvidenceLines} / ${c.noReviewEvidenceLines} / ${c.reviewUnknownLines} |\n| AI with no recorded human review / unknown review | ${c.aiWithoutReviewEvidenceLines} / ${c.aiReviewUnknownLines} |\n| Covered / uncovered / unknown changed lines | ${c.coveredChangedLines} / ${c.uncoveredChangedLines} / ${c.coverageUnknownLines} |\n| Not instrumented in complete supplied coverage | ${c.nonInstrumentedChangedLines} |\n| AI + no review evidence + uncovered (overlap) | ${c.aiNoReviewAndUncoveredLines} |\n\n` +
        `Policy: ${safe(s.policy.id)} v${s.policy.version}; review ${s.policy.reviewWeight}%, coverage ${s.policy.coverageWeight}%. Head: ${safe(snapshot.headRef)}. Observed: ${safe(snapshot.observedAt)}. Eligibility ${safe(snapshot.sourcePolicy.id)} v${snapshot.sourcePolicy.version}. Source acquisition ${snapshot.sourceComplete ? 'complete' : 'incomplete'}.\n\n` +
        `${s.note}\n\n` + (files.length ? `| Source | Added | No review / unknown | Uncovered / unknown |\n| --- | ---: | ---: | ---: |\n${files.join('\n')}\n\n` : '') +
        snapshot.evidence.map(item => `- ${safe(item.channel)}: ${safe(item.status)}; ${safe(item.producer)}; observed ${safe(item.observedAt)}; digest ${item.digest}. ${item.notes.map(safe).join(' ')}`).join('\n') + '\n\n' +
        snapshot.limitations.map(item => `- ${safe(item)}`).join('\n') + '\n\n';
}
