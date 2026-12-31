import assert from 'node:assert/strict';
import {summarize, checkSource} from './sources.ts';

Deno.test('backup status, redaction and provider errors', async () => {
  const at=(h:number)=>new Date(Date.parse("2026-12-31T12:00:00Z")-h*36e5).toISOString();
  const payload={backups:[{status:'COMPLETED',inserted_at:at(12),id:7},{status:'FAILED',inserted_at:at(3)},
   {status:'REMOVED',inserted_at:at(1)}]};
  assert.deepEqual(summarize('daily',payload),{state:'failed',latest:at(3),success:at(12)});
  const github={workflow_runs:[{status:'queued',created_at:at(1)},{status:'completed',conclusion:'success',created_at:at(72)}]};
  assert.deepEqual(summarize('weekly',github),{state:'running',latest:at(1),success:at(72)});
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async()=>{throw Error('unreachable')};
    assert.equal((await checkSource('weekly','https://example.invalid')).state,'unconfigured');
    assert.equal((await checkSource('daily','https://example.invalid','fixture')).state,'unknown');
    globalThis.fetch=async()=>Response.json(payload);
    assert.equal((await checkSource('daily','https://example.invalid','fixture')).state,'failed');
    globalThis.fetch=async()=>Response.json({backups:[{}]});
    assert.equal((await checkSource('daily','https://example.invalid','fixture')).state,'unknown');
  } finally {globalThis.fetch=original}
});
