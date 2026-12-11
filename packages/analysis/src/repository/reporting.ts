import type { RepositoryInspection, RepositoryHistoryReport } from './types.js';
const safe=(value:unknown)=>String(value??'').replace(/[\r\n|`<>]/g,' ').replaceAll('@','@\u200b');
export function renderRepositoryInspection(report:RepositoryInspection):string {
  const c=report.meter.counts,s=report.meter.score;
  return `# Repository inspection\n\n${safe(report.repository.name)} at ${report.target.ref}. No PR or comparison required.\n\n`+
    `| Observation | Count |\n| --- | ---: |\n| Files loaded / eligible | ${report.acquisition.loaded} / ${report.acquisition.eligible} |\n| Production source / tests | ${report.summary.sourceFiles} / ${report.summary.testFiles} |\n| Components / represented relations | ${report.summary.components} / ${report.summary.representedRelationships} |\n| Current eligible source lines | ${c.currentSourceLines} |\n| Covered / uncovered / missing coverage | ${c.coveredChangedLines} / ${c.uncoveredChangedLines} / ${c.coverageUnknownLines} |\n| Uninstrumented / verified non-executable | ${c.nonInstrumentedChangedLines} / ${c.nonExecutableChangedLines} |\n| Human review records / no record / unknown | ${c.reviewEvidenceLines} / ${c.noReviewEvidenceLines} / ${c.reviewUnknownLines} |\n| Declared AI / unknown attribution | ${c.aiLines} / ${c.attributionUnknownLines} |\n\n`+
    `Current-source evidence index: ${s.value===null?`${s.status}, possible range ${s.lower}–${s.upper}`:`${s.value}/100`}. Policy ${safe(s.policy.id)} v${s.policy.version}.\n\n`+
    report.checks.map(check=>`- ${safe(check.id)}: ${check.status}. ${safe(check.note)}`).join('\n')+'\n\n'+report.limitations.map(text=>`- ${safe(text)}`).join('\n')+'\n';
}
export function renderRepositoryHistory(report:RepositoryHistoryReport):string {
  return `# Repository history\n\nPolicy ${report.target.policy}; ${report.activity.observedCommits} observed commits; acquisition ${report.target.complete?'complete':'limited'}.\n\nHistorical source additions/deletions: ${report.activity.sourceAddedLines}/${report.activity.sourceDeletedLines}. Repeated edits are activity, not current debt.\n\n`+
    `| Commit | Committed | Source + / − | Subject |\n| --- | --- | ---: | --- |\n`+report.commits.map(commit=>`| ${commit.ref.slice(0,12)} | ${commit.committedAt} | ${commit.sourceAddedLines} / ${commit.sourceDeletedLines} | ${safe(commit.subject)} |`).join('\n')+'\n\n'+report.limitations.map(safe).join('\n\n')+'\n\n'+renderRepositoryInspection(report.current);
}
