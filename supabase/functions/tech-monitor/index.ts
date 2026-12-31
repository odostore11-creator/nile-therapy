import { admin, asUser, bearer, HttpError, serve } from '../_shared/common.ts';
import { checkSource } from './sources.ts';

serve(async req => {
  const token = bearer(req);
  if (!token || token.startsWith('sb_')) throw new HttpError(401, 'Please log in');
  const { data, error } = await admin.auth.getUser(token);
  // A service outage must not trigger the portal's 401 sign-out path.
  if (error && error.status !== 401 && error.status !== 403) throw new HttpError(503, 'Auth unavailable');
  if (error || !data.user) throw new HttpError(401, 'Please log in again');

  // The RPC enforces active tech membership, MFA and session revocation before external reads.
  const snapshot = await asUser(req).rpc('tech_monitor');
  if (snapshot.error || !snapshot.data) {
    throw new HttpError(snapshot.error?.code === '42501' ? 403 : 503, 'Monitoring unavailable');
  }
  const ref = new URL(Deno.env.get('SUPABASE_URL')!).hostname.split('.')[0];
  const [daily, weekly] = await Promise.all([
    checkSource('daily', 'https://api.supabase.com/v1/projects/'+ref+'/database/backups',
      Deno.env.get('MONITOR_BACKUPS_READ')),
    checkSource('weekly', 'https://api.github.com/repos/odostore11-creator/nile-backups/actions/workflows/backup.yml/runs?branch=main&per_page=30',
      Deno.env.get('MONITOR_ACTIONS_READ')),
  ]);
  return { ...snapshot.data, daily, weekly };
});
