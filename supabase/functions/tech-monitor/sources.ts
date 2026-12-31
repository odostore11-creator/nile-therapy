type Entry = { at: string; state: string };
type Source = 'daily' | 'weekly';

// Only expose the newest outcome and most recent success, never provider responses.
export function summarize(source: Source, payload: any) {
  const items = source === 'daily' ? payload?.backups : payload?.workflow_runs;
  if (!Array.isArray(items)) throw Error('Malformed source');
  const rows: Entry[] = [];
  for (const item of items) {
    if (source === 'daily' && ['ARCHIVED','REMOVED'].includes(item.status)) continue;
    const raw = source === 'daily' ? item.inserted_at : item.created_at;
    if (typeof raw !== 'string' || !Number.isFinite(Date.parse(raw))) throw Error('Invalid date');
    const state = source === 'daily'
      ? ({ COMPLETED:'ok', FAILED:'failed', PENDING:'running', IN_PROGRESS:'running' } as Record<string,string>)[item.status]
      : item.status === 'completed' ? (item.conclusion === 'success' ? 'ok' : 'failed')
      : ['in_progress','queued','waiting','requested','pending'].includes(item.status) ? 'running' : 'unknown';
    rows.push({ at:new Date(raw).toISOString(), state:state || 'unknown' });
  }
  rows.sort((a,b)=>b.at.localeCompare(a.at));
  return { state:rows[0]?.state ?? 'empty', latest:rows[0]?.at ?? null,
    success:rows.find(r=>r.state==='ok')?.at ?? null };
}

export async function checkSource(source: Source, url: string, key?: string) {
  if (!key) return {state:'unconfigured'};
  try {
    const r = await fetch(url, { headers:{ Authorization:'Bearer '+key, 'User-Agent':'Nile-Portal-Monitor' },
      redirect:'error', signal:AbortSignal.timeout(6000) });
    if (!r.ok) return {state:'unknown'};
    return summarize(source, await r.json());
  } catch { return {state:'unknown'}; }
}
