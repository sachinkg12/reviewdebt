import type { Command } from 'commander';
import { resolve } from 'node:path';
import { inspectReadiness } from '../readiness.js';
import { ConversationService, ConversationRepository, defaultConversationProviders } from '@reviewdebt/analysis';
import { demoAnalysis } from '../demo.js';
export function registerDoctorCommands(program: Command): void {
  program.command('doctor').description('Inspect local readiness without secrets, network/model calls or installation.').option('--repo <path>','Local repository',process.cwd()).option('--json','Structured diagnostic').action(async(options:{repo:string;json?:boolean})=>{
    const report=await inspectReadiness(resolve(options.repo));
    if(options.json)console.log(JSON.stringify(report,null,2)); else {console.log(report.note);for(const check of report.checks)console.log(`[${check.status}] ${check.id}: ${check.message}`);}
  });
  program.command('verify-provider').description('Make one consented live protocol check using only packaged synthetic source, never your repository.').requiredOption('--provider <id>','openai, anthropic or local').option('--consent','Explicitly permit transmitting the packaged fixture/question to the chosen destination; usage can be billed').action(async(options:{provider:string;consent?:boolean})=>{
    if(options.consent!==true)throw new Error('This check transmits packaged synthetic source and can incur provider charges. Supply --consent deliberately; no request was made.');
    const provider=defaultConversationProviders.create(options.provider), analysis=demoAnalysis(), service=new ConversationService(new ConversationRepository(),()=>provider), thread=await service.create(analysis,'live-protocol-fixture',options.provider);
    const preview=await service.prepare(analysis,'live-protocol-fixture',thread.id,{question:'Explain this caller from the supplied source. State what you cannot verify. This is a synthetic protocol check, not a real PR.',mode:'selected',attachments:[{kind:'file',path:'src/checkout/submit.ts',side:'after'}],limits:{maxRequests:1,outputTokens:1500,durationMs:90000}});
    const complete=await service.send(analysis,'live-protocol-fixture',preview.id,true), turn=complete.turns[0]!;
    console.log(JSON.stringify({status:turn.status,fixture:'packaged synthetic source, not the user repository',destination:provider.destination,answer:turn.answer,failure:turn.failure,accounting:turn.accounting,note:'This checks a live protocol response and reference format, not answer quality, privacy certification or product usefulness.'},null,2));
    if(turn.status!=='complete')process.exitCode=1;
  });
}
