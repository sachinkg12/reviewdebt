import type { RepositorySource } from '../ports/repository.js';
import type { ComponentRule } from '@reviewdebt/graph';
export async function sourceConfiguration(source:RepositorySource,ref:string):Promise<{components?:ComponentRule[];testRoots:string[]}> {
  const raw=await source.read(ref,'.reviewdebt.graph.json');if(!raw)return{testRoots:[]};
  if(Buffer.byteLength(raw)>128000)throw new Error('Source configuration exceeds 128 KB.');
  const data=JSON.parse(raw) as {components?:ComponentRule[];testRoots?:string[]};
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('Source configuration must be an object.');
  if(data.components!==undefined&&(!Array.isArray(data.components)||data.components.some(row=>!row||typeof row.name!=='string'||typeof row.prefix!=='string'||!row.name||!row.prefix)))throw new Error('Components require nonempty name and prefix strings.');
  if(data.testRoots!==undefined&&(!Array.isArray(data.testRoots)||data.testRoots.length>100||data.testRoots.some(root=>typeof root!=='string'||!root||root.length>500||root.startsWith('/')||/[\\\x00-\x1f]/.test(root)||root.split('/').some(part=>!part||part==='.'||part==='..'))))throw new Error('Test roots require safe relative directory prefixes.');
  return{components:data.components,testRoots:data.testRoots??[]};
}
