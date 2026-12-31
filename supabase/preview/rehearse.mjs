// Local-only database branches. Never construct a client from a URL or an environment variable.
import { PGlite } from '@electric-sql/pglite';
import { postgis } from '@electric-sql/pglite-postgis';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const dir = name => new URL(name, import.meta.url);
const read = name => readFileSync(dir(name), 'utf8');
const files = folder => readdirSync(dir(folder)).filter(f => f.endsWith('.sql')).sort();
const baseline = '20261231195456_patient_documents.sql';
const migrations = files('../migrations/');
const tests = files('../tests/');
const split = migrations.indexOf(baseline) + 1;
const database = options => new PGlite({ extensions: { postgis }, ...options });
let stage = 'setup';

async function replay(db, names) {
  for (const name of names) {
    stage = name;
    if (name === '20261229225657_portal_reliability.sql') await db.exec(read('zones.sql'));
    const sql = read('../migrations/' + name)
      .replace(/^create extension if not exists pg_(net|cron)\b[^;]*;/gmi, '');
    await db.transaction(tx => tx.exec(sql));
  }
}

// These statements run only inside this process. No network extensions are installed.
async function isolate(db) {
  stage = 'isolation';
  await db.exec(`
    update cron.job set active=false;
    create or replace function private.ping_notify() returns void
      language plpgsql set search_path='' as $$begin return; end$$;
    create or replace function private.ping_push() returns trigger
      language plpgsql set search_path='' as $$begin return null; end$$;
  `);
  await checkIsolation(db);
}

async function checkIsolation(db) {
  const { rows: [r] } = await db.query(`
    select (select count(*)::int from cron.job where active) active,
      (select array_agg(jobname order by jobname) from cron.job) jobs,
      (select count(*)::int from pg_extension where extname in ('pg_net','http','pg_cron')) external,
      (select count(*)::int from pg_proc where pronamespace in ('public'::regnamespace,'private'::regnamespace)
       and prosrc ~* '(net[.]http|supabase[.]co|http_request|http_post)') outbound,
      (select count(*)::int from vault.decrypted_secrets) secrets,
      (select count(*)::int from auth.users) accounts,
      (select count(*)::int from public.patients) patients,
      (select count(*)::int from public.profiles) profiles,
      (select count(*)::int from public.email_settings where enabled) email
  `);
  assert.deepEqual(r, { active:0, jobs:['change-log-retention','doctor-week-summary',
    'messages-retention','nile-notify-email','notifications-retention','visits-open-reminder'],
    external:0, outbound:0, secrets:0,
    accounts:0, patients:0, profiles:0, email:0 }, 'Unexpected database state before seeding');
}

async function exerciseGuards(branch) {
  stage = 'isolation guard tests';
  for (const statement of [
    "update cron.job set active=true where jobname='nile-notify-email'",
    "create function public.mock_sender() returns text language sql as $$select 'net.http_post'::text$$",
    "insert into auth.users(id) values(gen_random_uuid())"
  ]) {
    await branch.exec('begin');
    try {
      await branch.exec(statement);
      await assert.rejects(checkIsolation(branch), { code: 'ERR_ASSERTION' });
    } finally {
      await branch.exec('rollback');
    }
  }
  await checkIsolation(branch);
  console.log('PASS rejected active job, outbound marker and existing account');
}

async function suite(db, file) {
  stage = file;
  const sql = read('../tests/' + file);
  // Older tests use a specific exception as a successful rollback signal.
  const signal = sql.match(/raise exception '([^'\n]*PASSED[^'\n]*)'/i)?.[1];
  await db.exec('begin');
  try {
    await db.exec(sql);
    assert(!signal, 'Expected rollback signal missing');
  } catch (error) {
    if (!signal || error.code !== 'P0001' || error.message !== signal) throw error;
  } finally {
    await db.exec('rollback');
  }
  console.log('PASS', file);
}

async function run() {
  assert.equal(process.argv.length, 2, 'This command accepts no targets');
  assert(split && tests.length >= 15);
  const base = database();
  let branch;
  try {
    await base.exec(read('bootstrap.sql'));
    await replay(base, migrations.slice(0, split));
    await isolate(base);
    console.log('Baseline ready:', split, 'migrations, 6 inert jobs, no outbound functions or user records');
    stage = 'fork';
    branch = database({ loadDataDir: await base.dumpDataDir('none') });
    await branch.exec('set search_path=public,extensions');
    await checkIsolation(branch);
    await exerciseGuards(branch);
    await replay(branch, migrations.slice(split));
    // Fail on new integrations or unexpected data before loading test fixtures.
    stage = 'post-migration isolation';
    await checkIsolation(branch);
    console.log('Branch ready:', migrations.length - split, 'candidate migrations');
    stage = 'fixtures';
    await branch.exec(read('fixtures.sql'));
    // The old upsert targets a unique constraint removed when doctors gained multiple areas.
    const areas = read('../seed_areas.sql').replace(/on conflict \(doctor_id\)[^;]+;/i, ';');
    await branch.exec(areas);
    assert.equal((await branch.query('select count(*)::int n from public.doctor_areas')).rows[0].n, 4);
    for (const file of tests) await suite(branch, file);
    stage = 'branch independence';
    await checkIsolation(base);
    console.log('PASS', tests.length, 'suites. Baseline remained empty.');
  } finally {
    try { if (branch) await branch.close(); } finally { await base.close(); }
    console.log('Local databases closed.');
  }
}

run().catch(error => {
  // No SQL statements, values or credentials in test output.
  console.error('FAIL', stage, error.code ?? error.name);
  process.exitCode = 1;
});
