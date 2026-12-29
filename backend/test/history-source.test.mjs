import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {historicalBackend} from '../../qa/history-source.mjs'
test('all released historical backend archives resolve to verified trees in current history',()=>{
 const repo=fileURLToPath(new URL('../..',import.meta.url))
 for(const version of ['v0.1.0','v0.1.1','v0.2.0','v0.3.0','v0.3.1','v0.4.0','v0.5.0','v0.5.1','v0.5.2','v0.5.3','v0.5.4']){
  const r=historicalBackend(repo,version)
  assert.equal(execFileSync('git',['rev-parse',r.commit+'^{tree}'],{cwd:repo,encoding:'utf8'}).trim(),r.tree)
  assert.ok(Buffer.isBuffer(r.archive)&&r.archive.length>0)
 }
 assert.throws(()=>historicalBackend(repo,'v0.0.0'),/not pinned/)
})
test('missing exact history and incorrect same-name tag fail explicitly, rather than skipping or selecting a different source',()=>{
 const dir=mkdtempSync(join(tmpdir(),'yk-missing-history-'))
 const run=(...args)=>execFileSync('git',args,{cwd:dir,stdio:'pipe',env:{...process.env,GIT_AUTHOR_NAME:'QA',GIT_AUTHOR_EMAIL:'qa@example.invalid',GIT_COMMITTER_NAME:'QA',GIT_COMMITTER_EMAIL:'qa@example.invalid'}})
 try{
  run('init','-q');run('commit','--allow-empty','-m','different history')
  assert.throws(()=>historicalBackend(dir,'v0.5.2'),/Cannot locate verified historical source/)
  run('tag','v0.5.2')
  assert.throws(()=>historicalBackend(dir,'v0.5.2'),/not a verified reachable source tree/)
 }finally{rmSync(dir,{recursive:true,force:true})}
})
