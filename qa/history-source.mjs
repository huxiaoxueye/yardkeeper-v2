import {execFileSync} from 'node:child_process'

// Release trees verified against the complete published source at the given version.
// Commit IDs can differ between distribution histories; source tree IDs may not.
const RELEASE_TREES=Object.freeze({
 'v0.1.0':'2ec81586f505d67058d481babf2bc3a636fb6b22',
 'v0.1.1':'9c6b68ef69a99044dab1a0dc701c4464ea73b298',
 'v0.2.0':'d3d0779658e770c085a6971bb5e7384150989ed9',
 'v0.3.0':'9b13dfacd9001d5b98048da5bcbaf320ff5f0eb2',
 'v0.3.1':'86f8de1b70f7a35db1bd699cea3c222e402235fc',
 'v0.4.0':'82e809043bd8b7cc767b5cc2c1b3105172047ec4',
 'v0.5.0':'eb1c4208e5ef79f6517c00ef45ae4eef6d91ef11',
 'v0.5.1':'b4fcfd8bdd4bcae415e813f9fbb624cc8f5a4b08',
 'v0.5.2':'cc5e8e230e3934bacb9a8e65e92eba3a31d74ebb',
 'v0.5.3':'e45745c6c8c2dfad161f188ffc9524d3e1f33936',
 'v0.5.4':'3b1488fafbc9921893130b9ae6f25ae38be7714d',
 'v0.6.2':'9b659c7610534c7952874c530ebfa7372e1b7913',
 'v0.6.5':'87482f45d898f44c3b0c023cbaccb42951a7df5b',
 'v0.6.6':'f05b449ad855e27f01dff07615b671aa7c4064df'
})
const git=(repo,args,buffer=false)=>execFileSync('git',['--no-replace-objects',...args],{
 cwd:repo,encoding:buffer?undefined:'utf8',maxBuffer:32*1024*1024,
 stdio:['ignore','pipe','pipe']
})
export function historicalBackend(repo,version){
 const expected=RELEASE_TREES[version]
 if(!expected)throw Error('Historical source is not pinned for '+version)
 const missing=()=>Error('Cannot locate verified historical source '+version+' (tree '+expected+') in HEAD ancestry; use a complete, verified history checkout.')
 let commit
 // Do not choose by version text or search unrelated refs, even if a same-name tag exists.
 // A tag is only a convenient pointer: the exact source tree and ancestry remain authoritative.
 const history=git(repo,['log','--format=%H %T','HEAD']).trim().split('\n').map(line=>line.split(' '))
 const tag=git(repo,['tag','--list',version]).trim()
 if(tag){
   const tagged=git(repo,['rev-parse','refs/tags/'+version+'^{commit}']).trim()
   if(!history.some(([c,t])=>c===tagged&&t===expected))throw Error('Historical tag '+version+' is not a verified reachable source tree: '+expected)
   commit=tagged
 }else{
   commit=history.find(([,t])=>t===expected)?.[0]
 }
 if(!commit)throw missing()
 if(git(repo,['rev-parse',commit+'^{tree}']).trim()!==expected)throw missing()
 const manifest=JSON.parse(git(repo,['show',commit+':backend/package.json']))
 if(manifest.version!==version.slice(1))throw Error('Pinned historical tree does not declare '+version)
 return {commit,tree:expected,archive:git(repo,['archive','--format=tar',commit,'backend'],true)}
}
