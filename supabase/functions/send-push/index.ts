// Phone notifications (Web Push). Woken by the database each time a notification is created for someone who turned
// phone notifications on (trigger notifications_push). Each call sends whatever is still unsent (push_claim() hands each
// notification out once). No login needed to wake it: it takes no input and returns nothing but {ok}.
//
// The payload is encrypted end to end (only the person's own browser can read it). Lock screens can still show it, so,
// like the team emails, it never names a patient: visits and bookings say what happened and when; the details are in
// the portal behind a login. Chat messages show their text, like any messaging app.
//
// The signing keys (VAPID) are made here on the very first run and kept in Supabase Vault (push_store_keys / push_keys).
import webpush from 'npm:web-push@3.6.7';
import { admin, serve } from '../_shared/common.ts';

const PORTAL = 'https://niletherapyport.site/';
const PHOTOS = new Set(['mostafa', 'abdelrahman', 'ahmed']); // keep in step with PHOTOS in public/core.js

type Row = { id: number; user_id: string; kind: string; link: string; data: Record<string, unknown>; created_at: string; unread: number; actor_username: string | null };
type Sub = { id: number; user_id: string; endpoint: string; p256dh: string; auth: string; lang: 'ar' | 'en' };

let ready: Promise<void> | null = null;
function keys(): Promise<void> {
  return ready ??= (async () => {
    let { data } = await admin.rpc('push_keys').single<{ public_key: string | null; private_key: string | null }>();
    if (!data?.private_key) {
      const k = webpush.generateVAPIDKeys();
      await admin.rpc('push_store_keys', { p_public: k.publicKey, p_private: k.privateKey });
      ({ data } = await admin.rpc('push_keys').single<{ public_key: string | null; private_key: string | null }>()); // another call may have won
    }
    if (!data?.public_key || !data.private_key) throw new Error('no push keys');
    webpush.setVapidDetails('mailto:support@niletherapyport.site', data.public_key, data.private_key);
  })().catch(e => { ready = null; throw e; });
}

// ---------- words (same wording as the portal's notif.* texts) ----------
const W = {
  ar: {
    remind: (f: string) => `تذكير من ${f}`, remindDays: (n: unknown) => `آخر جلسة سجلتها كانت منذ ${n} يوم. برجاء تسجيل أي زيارات بعدها.`,
    remindNever: 'برجاء تسجيل كل زيارة على البوابة فور الانتهاء منها.',
    noteNew: (f: string) => `ملاحظة جديدة من ${f}`, noteReply: 'الفريق التقني رد على ملاحظتك', noteStatus: (s: string) => `حالة ملاحظتك الآن: ${s}`,
    st: { new: 'جديدة', in_progress: 'جارٍ العمل عليها', done: 'تمت' } as Record<string, string>,
    visitNew: 'زيارة جديدة محجوزة لك', visitMoved: 'تم تغيير موعد زيارة', visitCancelled: 'تم إلغاء زيارة', visitRemoved: 'تم نقل زيارة لطبيب آخر',
    newTime: (w: string) => `الموعد الجديد: ${w}`, by: (b: string) => `بواسطة ${b}`,
    bookingNew: 'حجز جديد من الموقع', bookingSub: 'افتح الوارد لتعيين طبيب.',
    referralNew: 'إحالة جديدة', from: (f: string) => `من ${f}`, referralStatus: 'تحديث بخصوص إحالتك',
    ps: { new: 'تم الاستلام', received: 'تم الاستلام', assigned: 'تم تعيين طبيب', treatment: 'قيد العلاج', closed: 'اكتمل العلاج', done: 'اكتمل العلاج', declined: 'لم يتم القبول' } as Record<string, string>,
    test: 'إشعارات الهاتف تعمل ✓', testSub: 'ستصلك التحديثات هنا حتى والبوابة مغلقة.', generic: 'تحديث جديد', open: 'فتح', reply: 'رد', schedule: 'الجدول', log: 'تسجيل جلسة',
    details: 'التفاصيل داخل البوابة.',
    visitsOpen: (n: number) => n === 1 ? 'لديك زيارة لم تُسجَّل بعد' : `لديك ${n} زيارات لم تُسجَّل بعد`, visitsOpenSub: 'اضغط «تمّت الزيارة» على كل زيارة، تأخذ ثواني.',
    week: 'ملخص أسبوعك', weekSub: (s: unknown, u: unknown) => `${s} جلسات مسجلة · ${u} زيارات قادمة`, weekOpen: (o: unknown) => ` · ${o} لم تُسجَّل`,
    weekNone: 'لم تُسجَّل جلسات الأسبوع الماضي. سجّل أي زيارات قمت بها.',
  },
  en: {
    remind: (f: string) => `Reminder from ${f}`, remindDays: (n: unknown) => `Your last logged session was ${n} days ago. Please log any visits since then.`,
    remindNever: 'Please log each visit in the portal right after you finish it.',
    noteNew: (f: string) => `New note from ${f}`, noteReply: 'The technical team replied to your note', noteStatus: (s: string) => `Your note is now: ${s}`,
    st: { new: 'New', in_progress: 'In progress', done: 'Done' } as Record<string, string>,
    visitNew: 'New visit booked for you', visitMoved: 'A visit was moved', visitCancelled: 'A visit was cancelled', visitRemoved: 'A visit went to another doctor',
    newTime: (w: string) => `New time: ${w}`, by: (b: string) => `by ${b}`,
    bookingNew: 'New website booking', bookingSub: 'Open the inbox to assign a doctor.',
    referralNew: 'New referral', from: (f: string) => `From ${f}`, referralStatus: 'Update on your referral',
    ps: { new: 'Received', received: 'Received', assigned: 'Doctor assigned', treatment: 'In treatment', closed: 'Completed', done: 'Completed', declined: 'Not accepted' } as Record<string, string>,
    test: 'Phone notifications are on ✓', testSub: "You'll get updates here even when the portal is closed.", generic: 'New update', open: 'Open', reply: 'Reply', schedule: 'Schedule', log: 'Log a session',
    details: 'Details are in the portal.',
    visitsOpen: (n: number) => n === 1 ? '1 visit still to log' : `${n} visits still to log`, visitsOpenSub: 'Tap "Mark done" on each one: it takes a few seconds.',
    week: 'Your week', weekSub: (s: unknown, u: unknown) => `${s} sessions logged · ${u} visits coming up`, weekOpen: (o: unknown) => ` · ${o} still to log`,
    weekNone: 'No sessions logged last week. Log any visits you did.',
  },
};

function when(lang: 'ar' | 'en', d: Record<string, unknown>) {
  const date = typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date)
    ? new Date(d.date + 'T12:00:00Z').toLocaleDateString(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : '';
  return [date, typeof d.time === 'string' ? d.time : ''].filter(Boolean).join(' · ');
}

/** What the phone shows. */
function content(r: Row, lang: 'ar' | 'en') {
  const w = W[lang], d = r.data ?? {}, s = (v: unknown) => String(v ?? '').trim();
  const photo = r.actor_username && PHOTOS.has(r.actor_username) ? `${PORTAL}img/people/${r.actor_username}.jpg` : '';
  const icon = (k: string) => `${PORTAL}push/${k}.png`;
  const open = { action: 'open', title: w.open };
  switch (r.kind) {
    case 'message': return { title: s(d.from) || w.generic, body: s(d.text), icon: photo || icon('message'), tag: `msg-${s(d.sender)}`, renotify: true,
      actions: [{ action: 'open', title: w.reply }] };
    case 'remind': return { title: w.remind(s(d.from)), body: d.days != null && d.days !== '' ? w.remindDays(d.days) : w.remindNever,
      icon: photo || icon('remind'), tag: 'remind', renotify: true, actions: [{ action: 'open', title: w.log }] };
    case 'visit_new': case 'visit_moved': case 'visit_cancelled': case 'visit_removed': {
      const title = { visit_new: w.visitNew, visit_moved: w.visitMoved, visit_cancelled: w.visitCancelled, visit_removed: w.visitRemoved }[r.kind]!;
      const t = when(lang, d), by = s(d.by) ? w.by(s(d.by)) : '';
      const body = [r.kind === 'visit_moved' && t ? w.newTime(t) : t, by].filter(Boolean).join('\n');
      return { title, body: body || w.details, icon: icon(r.kind === 'visit_cancelled' || r.kind === 'visit_removed' ? 'cancel' : 'visit'),
        tag: `visit-${r.id}`, actions: [{ action: 'open', title: w.schedule }] };
    }
    case 'note_new': return { title: w.noteNew(s(d.from)), body: s(d.text), icon: icon('note'), tag: `note-${r.id}`, actions: [open] };
    case 'note_reply': return { title: w.noteReply, body: s(d.text), icon: icon('note'), tag: `note-${r.id}`, actions: [open] };
    case 'note_status': return { title: w.noteStatus(w.st[s(d.status)] ?? s(d.status)), body: s(d.note), icon: icon('note'), tag: `note-${r.id}`, actions: [open] };
    case 'booking_new': return { title: w.bookingNew, body: w.bookingSub, icon: icon('booking'), tag: 'booking', renotify: true, actions: [open] };
    case 'referral_new': return { title: w.referralNew, body: s(d.from) ? w.from(s(d.from)) : w.details, icon: icon('referral'), tag: 'referral', renotify: true, actions: [open] };
    case 'referral_status': return { title: w.referralStatus, body: w.ps[s(d.status)] ?? w.details, icon: icon('referral'), tag: `ref-${r.id}`, actions: [open] };
    case 'push_test': return { title: w.test, body: w.testSub, icon: icon('test'), tag: 'test', actions: [] };
    case 'visits_open': return { title: w.visitsOpen(Number(d.n) || 0), body: w.visitsOpenSub, icon: icon('remind'), tag: 'visits-open', actions: [open] };
    case 'week_summary': {
      const n = (k: string) => Number(d[k]) || 0;
      const body = !n('sessions') && !n('upcoming') && !n('open') ? w.weekNone : w.weekSub(n('sessions'), n('upcoming')) + (n('open') ? w.weekOpen(n('open')) : '');
      return { title: w.week, body, icon: icon('visit'), tag: 'week', actions: [open] };
    }
    default: return { title: w.generic, body: w.details, icon: icon('test'), tag: `n-${r.id}`, actions: [open] };
  }
}

const URGENT = new Set(['message', 'remind', 'visit_new', 'visit_moved', 'visit_cancelled', 'visit_removed', 'booking_new']);

serve(async () => {
  await keys(); // also makes the keys on the very first call, so browsers can sign up before anything is sent
  const { data: rows, error } = await admin.rpc('push_claim');
  if (error) { console.error('push_claim', error); return { ok: true }; }
  const list = (rows ?? []) as Row[];
  if (!list.length) return { ok: true };
  const users = [...new Set(list.map(r => r.user_id))];
  const { data: subs } = await admin.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth, lang').in('user_id', users);
  const byUser = new Map<string, Sub[]>();
  for (const s of (subs ?? []) as Sub[]) byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]);

  const gone: number[] = [], ok: number[] = [];
  await Promise.allSettled(list.flatMap(r => (byUser.get(r.user_id) ?? []).map(async sub => {
    const c = content(r, sub.lang);
    const payload = JSON.stringify({ ...c, id: r.id, kind: r.kind, link: PORTAL + (r.link || ''), badge: `${PORTAL}push/badge.png`,
      ts: Date.parse(r.created_at), lang: sub.lang, dir: sub.lang === 'ar' ? 'rtl' : 'ltr', count: r.unread });
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload,
        { TTL: r.kind === 'push_test' ? 600 : 86400, urgency: URGENT.has(r.kind) ? 'high' : 'normal' });
      ok.push(sub.id);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) gone.push(sub.id); // the phone unsubscribed or the browser was reset
      else console.error('push', code, String((e as Error).message).slice(0, 200));
    }
  })));
  if (gone.length) await admin.from('push_subscriptions').delete().in('id', gone);
  if (ok.length) await admin.from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).in('id', [...new Set(ok)]);
  return { ok: true };
});
