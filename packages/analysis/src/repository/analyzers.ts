import type { RepositoryInspection, AnalysisTarget } from './types.js';
export interface RepositoryAnalyzer {
  readonly id:string; readonly version:string;
  readonly targets:readonly AnalysisTarget['kind'][];
  analyze(input:Pick<RepositoryInspection,'target'|'inventory'|'acquisition'|'graph'>): {status:'complete'|'partial';note:string} | Promise<{status:'complete'|'partial';note:string}>;
}
/** Current-source checks extend through registration, separately from change-only plugins. */
export class RepositoryAnalyzers {
  private readonly entries=new Map<string,RepositoryAnalyzer>();
  constructor(analyzers:RepositoryAnalyzer[]=[]){for(const analyzer of analyzers)this.register(analyzer);}
  register(analyzer:RepositoryAnalyzer):this {
    if(!analyzer.id||!analyzer.version||this.entries.has(analyzer.id)||!analyzer.targets.length)throw new Error('Repository analyzer needs a unique ID, version and supported targets.');
    this.entries.set(analyzer.id,analyzer);return this;
  }
  async analyze(input:Parameters<RepositoryAnalyzer['analyze']>[0]):Promise<RepositoryInspection['checks']>{
    const results:RepositoryInspection['checks']=[];
    for(const analyzer of this.entries.values()){
      if(!analyzer.targets.includes(input.target.kind)){results.push({id:analyzer.id,version:analyzer.version,status:'not-applicable',note:'No comparison was supplied; this analyzer requires '+analyzer.targets.join(', ')+'.'});continue;}
      try{const result=await analyzer.analyze(input);if(!['complete','partial'].includes(result.status)||typeof result.note!=='string')throw new Error('Invalid analyzer result.');results.push({id:analyzer.id,version:analyzer.version,...result});}
      catch{results.push({id:analyzer.id,version:analyzer.version,status:'partial',note:'Analyzer did not complete; this is not a clean check.'});}
    }
    return results;
  }
}
export function repositoryAnalyzers():RepositoryAnalyzers{return new RepositoryAnalyzers([
  {id:'source-inventory',version:'1',targets:['snapshot'],analyze:input=>({status:input.acquisition.omitted.length?'partial':'complete',note:'Pinned current-source inventory; unsupported syntax is retained without semantic claims.'})},
  {id:'static-dependencies',version:'1',targets:['snapshot'],analyze:input=>({status:input.acquisition.omitted.length||input.inventory.some(file=>file.role==='source'&&!file.syntaxSupported)?'partial':'complete',note:'Registered static import/declaration subsets, not all runtime calls.'})},
  {id:'change-only-checks',version:'1',targets:['comparison'],analyze:()=>{throw new Error('Comparison checks run through the existing AnalysisPlugins interface.');}},
]);}
