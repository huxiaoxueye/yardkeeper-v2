import {readFileSync} from 'node:fs'
export function expectedSchema(){
 const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version
 const n=({'0.1.1':2,'0.2.0':3,'0.3.0':4,'0.3.1':5,'0.4.0':6,'0.5.0':7,'0.5.1':7,'0.5.2':8,'0.5.3':9,'0.5.4':9,'0.5.5':10,'0.6.0':10,'0.6.1':10,'0.6.2':10,'0.6.3':11,'0.6.4':11,'0.6.5':11,'0.6.6':11,'0.6.7':11})[version]
 if(!n)throw new Error('QA requires explicit known migration target for '+version)
 return Array.from({length:n},(_,i)=>i+1)
}
export const unknownSchema=()=>expectedSchema().length+1
