// The dashboard, as a screen.
//
// It started as a web page, which is where a dashboard belongs — until the
// platform said otherwise: Supabase serves edge-function HTML as text/plain
// with a sandbox CSP, deliberately, so it cannot be used to put pages on a
// supabase.co address. Everything else about that page worked; it was
// unreadable for a reason no amount of code changes.
//
// Hosting it properly needs the website that does not exist yet. In the
// meantime this is the same information with no hosting at all, and it
// arrives with one advantage the page never had: no token to copy, because
// the app is already signed in.
//
// Admin only, and the check that matters is in the database — admin_health()
// refuses anyone without the role. This screen hiding itself is a courtesy,
// not the lock.
import { useCallback, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, Alert,
  TextInput,
} from 'react-native';
import { router } from 'expo-router';
import {
  makeCreator, listCreators, type AdminCreator,
  listPayouts, markPayoutPaid, type AdminPayout,
} from '../lib/adminCreators';
import { useFocusEffect } from 'expo-router';
import { supabase } from '../lib/supabase';
import {
  listApplications, decideApplication, type PendingApplication,
} from '../lib/creatorApplications';
import { listReports, decideReport, type ContentReport } from '../lib/reports';
import { COLORS, FONTS } from '../lib/theme';
import { HEADER_TOP } from '../lib/layout';
import { goBackOr } from '../lib/nav';

const REASON_LABEL: Record<string, string> = { copyright: 'Rights complaint', unsafe: 'Unsafe to cook', offensive: 'Offensive', spam: 'Spam', other: 'Other' };

const RANGES = [
  { hours: 24, label: '24h' },
  { hours: 72, label: '3d' },
  { hours: 168, label: '7d' },
  { hours: 720, label: '30d' },
];

export default function AdminScreen() {
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<any>(null);
  const [apps, setApps] = useState<PendingApplication[]>([]);
  const [reports, setReports] = useState<ContentReport[]>([]);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Making the first creators, and preparing recipes for them.
  const [creators, setCreators] = useState<AdminCreator[]>([]);
  const [newEmail, setNewEmail] = useState('');
  const [promoting, setPromoting] = useState(false);
  const [payouts, setPayouts] = useState<AdminPayout[]>([]);
  // Which payout is having its reference typed. One at a time: the field is
  // the record of a transfer that has already left your bank, and two half-
  // filled ones is how the wrong reference lands on the wrong creator.
  const [clearing, setClearing] = useState<string | null>(null);
  const [reference, setReference] = useState('');

  const load = useCallback(async () => {
    // Two function names on purpose. admin_health_v2 is the extended reading;
    // admin_health is what every database had before it. Asking for the new
    // one and falling back keeps the migration additive — the old function is
    // never replaced, so a database that has not run monitoring_v2.sql still
    // renders this screen, and running it needs no coordination with a
    // release. The missing fields show as — rather than as zero.
    let d: any; let e: any;
    ({ data: d, error: e } = await supabase.rpc('admin_health_v2', { p_hours: hours }));
    // Falls back on ANY error from v2, not just "no such function". If the
    // new reading is broken for a reason nobody foresaw, this screen shows
    // the old numbers instead of a stack trace — a monitoring tool that goes
    // dark when something is wrong is the one you needed most that day.
    if (e) {
      ({ data: d, error: e } = await supabase.rpc('admin_health', { p_hours: hours }));
    }
    if (e) {
      // Names the two things it can be, because they have different fixes.
      setError(
        /admin_health/.test(e.message)
          ? 'monitoring.sql has not been run yet.'
          : e.message,
      );
    } else if (!d?.ok) {
      setError(d?.error === 'not_admin'
        ? 'This account does not have the admin role.'
        : String(d?.error ?? 'unknown'));
    } else {
      setError(null);
      setData(d);
    }
    // Applications are the one thing here that is a queue rather than a
    // reading: somebody is waiting on the other end of each row.
    setApps(await listApplications('pending'));
    // The queue the terms put a clock on: 48 hours from the report.
    setReports(await listReports('open'));
    // Empty until admin_creator_tools.sql has been run, which the section
    // itself says rather than leaving an unexplained blank.
    setCreators(await listCreators());
    setPayouts(await listPayouts('pending'));
    setLoading(false);
  }, [hours]);

  const promote = async () => {
    const email = newEmail.trim();
    if (!email) return;
    setPromoting(true);
    const r = await makeCreator(email, 'Invited directly from the dashboard.');
    setPromoting(false);
    if ('error' in r) {
      Alert.alert('Could not do that', r.error);
      return;
    }
    setNewEmail('');
    setCreators(await listCreators());
    Alert.alert(
      r.already ? 'Already a creator' : 'Done',
      r.already
        ? `${email} already had the creator role.`
        : `${email} is a creator now. They get the Studio tab the next time they open the app.`,
    );
  };

  /**
   * Open the import or upload screen with a creator attached.
   *
   * Whose recipe it becomes travels in the route, so the screen cannot be in
   * that mode without saying so. What comes back is a hidden, unpriced draft:
   * admin_draft_for_creator() forces it, and the update policy on recipes has
   * no admin clause, so this account cannot publish or price what it just
   * prepared. Only the creator can.
   */
  const draftFor = (c: AdminCreator, how: 'import' | 'upload') => {
    router.push({
      pathname: how === 'import' ? '/creator/import' : '/creator/upload',
      params: { for: c.id, forName: c.name },
    });
  };

  const confirmPaid = (p: AdminPayout) => {
    const ref = reference.trim();
    if (!ref) {
      Alert.alert('Reference missing', 'Write down how this transfer can be found again — a bank reference, a PayPal id, anything.');
      return;
    }
    Alert.alert(
      `Mark ${money(p.net_cents)} as paid?`,
      // Says the irreversible part out loud. run_payouts() will not recompute
      // a period already marked paid, so this closes that month for this
      // creator for good.
      `${p.creator} · ${p.period_start} to ${p.period_end}\n\nOnly do this after the money has actually left. The month is then closed for them — run_payouts() will not recalculate a period that has been paid against.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'It is paid',
          onPress: async () => {
            const r = await markPayoutPaid(p.id, ref);
            if ('error' in r) {
              Alert.alert('Could not save', r.error);
              return;
            }
            setClearing(null);
            setReference('');
            setPayouts(await listPayouts('pending'));
          },
        },
      ],
    );
  };

  const decide = (app: PendingApplication, approve: boolean) => {
    Alert.alert(
      approve ? 'Approve as creator?' : 'Reject application?',
      approve
        ? `${app.name || app.email} will be able to publish recipes, set prices and take payouts.`
        : `${app.name || app.email} can apply again later.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: approve ? 'Approve' : 'Reject',
          style: approve ? 'default' : 'destructive',
          onPress: async () => {
            setDeciding(app.user_id);
            const r = await decideApplication(app.user_id, approve);
            setDeciding(null);
            if (r.error) {
              Alert.alert('Could not save', r.error);
              return;
            }
            setApps(prev => prev.filter(a => a.user_id !== app.user_id));
          },
        },
      ],
    );
  };

  const judge = (r: ContentReport, remove: boolean) => {
    Alert.alert(
      remove ? 'Take this recipe down?' : 'Dismiss this report?',
      remove
        ? 'It is archived first, so this can be undone from removed_recipes. Buyers keep their purchase.'
        : 'The recipe stays up and the report is closed.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: remove ? 'Take down' : 'Dismiss',
          style: remove ? 'destructive' : 'default',
          onPress: async () => {
            setDeciding(r.id);
            const res = await decideReport(r.id, remove);
            setDeciding(null);
            if (res.error) {
              Alert.alert('Could not save', res.error);
              return;
            }
            // A takedown answers every open report about the same recipe.
            setReports(prev => prev.filter(x =>
              remove ? x.recipe_id !== r.recipe_id : x.id !== r.id));
          },
        },
      ],
    );
  };

  useFocusEffect(useCallback(() => { setLoading(true); load(); }, [load]));

  const money = (c: number) => `$${((c ?? 0) / 100).toFixed(2)}`;
  const u = data?.usage ?? {};
  const m = data?.money ?? {};
  // Which cards move with the 24h/3d/7d/30d switch and which are standing
  // totals was the most confusing thing about the first edition — "premium
  // active" looked like a figure for the last day and never was. Every
  // windowed card now carries the window in its own label.
  const win = RANGES.find(r => r.hours === hours)?.label ?? `${hours}h`;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => goBackOr('/settings')} style={styles.hBtn}>
          <Text style={styles.back}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Dashboard</Text>
        <View style={styles.hBtn} />
      </View>

      <View style={styles.ranges}>
        {RANGES.map(r => (
          <TouchableOpacity
            key={r.hours}
            style={[styles.range, hours === r.hours && styles.rangeOn]}
            onPress={() => setHours(r.hours)}
          >
            <Text style={[styles.rangeText, hours === r.hours && styles.rangeTextOn]}>{r.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={COLORS.orange} /></View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorTitle}>Nothing to show</Text>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={<RefreshControl refreshing={false} onRefresh={load} tintColor={COLORS.orange} />}
        >
          <Text style={[styles.section, styles.sectionFirst]}>People</Text>
          <View style={styles.cards}>
            <Stat n={u.total_users} l="users, all time" />
            <Stat n={u.signups} l={`new sign-ups · ${win}`} />
            <Stat n={u.logins} l={`signed in · ${win}`} />
            <Stat n={u.creators} l="creators" />
          </View>

          <Text style={styles.section}>Paying</Text>
          <View style={styles.cards}>
            {/* Paid and comped are deliberately two cards. One number for
                both was how 13 free test grants came to look like 13
                customers. */}
            <Stat n={m.premium_paid} l="premium — paid" />
            <Stat n={m.premium_comped} l="premium — free" tone={m.premium_comped ? 'warn' : undefined} />
            <Stat n={m.creator_subs_paid} l="creator subs — paid" />
            <Stat n={m.recipes_bought_total} l="recipes bought, all time" />
          </View>

          {m.premium_stale ? (
            <Text style={styles.note}>
              {m.premium_stale} premium {m.premium_stale === 1 ? 'row has' : 'rows have'} an end date in the
              past and still read active. Nothing sweeps that column: a row is only corrected the next time
              that one person opens the app. They are left out of the counts above.
            </Text>
          ) : null}

          <Text style={styles.section}>Cash · {win}</Text>
          <View style={styles.cards}>
            <Stat n={money(m.gross_cents)} l="gross taken" />
            <Stat n={money(m.net_cents)} l="net, after store fee" />
            <Stat n={m.purchases} l="purchases" />
            <Stat n={m.refunds} l="refunds" tone={m.refunds ? 'warn' : undefined} />
            <Stat n={m.recipes_bought} l="recipes bought" />
            <Stat n={money(m.recipes_bought_cents)} l="from recipe sales" />
            <Stat n={m.payouts_pending} l="payouts pending" />
            {/* Not money. Kept visible because its absence during an App
                Review is as informative as its presence. */}
            <Stat n={m.sandbox_events} l="sandbox events (no money)" tone={m.sandbox_events ? 'warn' : undefined} />
            {/* Rows our own server wrote without recording an environment.
                Neither counted as takings nor thrown away. */}
            <Stat n={money(m.unverified_cents)} l="unverified, env unknown" tone={m.unverified_events ? 'warn' : undefined} />
          </View>

          <Text style={styles.section}>Activity · {win}</Text>
          <View style={styles.cards}>
            <Stat n={u.cooks} l="meals cooked" />
            <Stat n={u.recipes_saved} l="recipes saved" />
            <Stat n={u.imports} l="imports" />
            <Stat n={u.fridge_scans} l="fridge scans" />
            {/* Follows are free and client-writable. Next to the paid cards
                they would read as revenue, so they sit here instead. */}
            <Stat n={m.creator_follows} l="creator follows (free)" />
          </View>

          <Text style={styles.section}>Payouts owed</Text>
          {payouts.length === 0 ? (
            <Text style={styles.empty}>
              Nothing owed. A month only appears here after it has been closed in the SQL editor:{'\n'}
              select public.run_payouts('2026-12-01');
            </Text>
          ) : (
            payouts.map(p => (
              <View key={p.id} style={styles.appCard}>
                <Text style={styles.rowTitle}>{p.creator} · {money(p.net_cents)}</Text>
                <Text style={styles.rowMeta}>
                  {p.email}{'\n'}
                  {p.period_start} – {p.period_end} · {money(p.gross_cents)} gross,
                  {' '}{money(p.platform_fee_cents)} kept
                </Text>

                {clearing === p.id ? (
                  <>
                    <TextInput
                      style={styles.refInput}
                      value={reference}
                      onChangeText={setReference}
                      placeholder="Transfer reference, PayPal id, or why not"
                      placeholderTextColor={COLORS.warmGray}
                      autoCapitalize="none"
                      autoFocus
                    />
                    <View style={styles.appActions}>
                      <TouchableOpacity
                        style={[styles.appBtn, styles.reject]}
                        onPress={() => { setClearing(null); setReference(''); }}
                      >
                        <Text style={styles.rejectText}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.appBtn} onPress={() => confirmPaid(p)}>
                        <Text style={styles.draftText}>Save as paid</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <View style={styles.appActions}>
                    <TouchableOpacity
                      style={styles.appBtn}
                      onPress={() => { setClearing(p.id); setReference(''); }}
                    >
                      <Text style={styles.draftText}>Mark as paid</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            ))
          )}

          <Text style={styles.section}>Creators</Text>

          <View style={styles.promoteBox}>
            <Text style={styles.promoteLabel}>Make someone a creator</Text>
            <Text style={styles.promoteHint}>
              For the ones you approached yourself. They need an account first — this finds it by email.
            </Text>
            <View style={styles.promoteRow}>
              <TextInput
                style={styles.promoteInput}
                value={newEmail}
                onChangeText={setNewEmail}
                placeholder="their@email.com"
                placeholderTextColor={COLORS.warmGray}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                editable={!promoting}
              />
              <TouchableOpacity
                style={[styles.promoteBtn, (!newEmail.trim() || promoting) && styles.promoteBtnOff]}
                onPress={promote}
                disabled={!newEmail.trim() || promoting}
              >
                <Text style={styles.promoteBtnText}>{promoting ? '…' : 'Add'}</Text>
              </TouchableOpacity>
            </View>
          </View>

          {creators.length === 0 ? (
            <Text style={styles.empty}>
              No creators yet — or admin_creator_tools.sql has not been run.
            </Text>
          ) : (
            creators.map(c => (
              <View key={c.id} style={styles.appCard}>
                <Text style={styles.rowTitle}>{c.name}</Text>
                <Text style={styles.rowMeta}>
                  {c.email}{c.username ? ` · @${c.username}` : ''}
                  {c.drafts > 0 ? ` · ${c.drafts} draft${c.drafts === 1 ? '' : 's'} waiting` : ''}
                </Text>
                {/* Both say "draft": this account prepares, it never
                    publishes. The database enforces that, not the label. */}
                <View style={styles.appActions}>
                  <TouchableOpacity style={styles.appBtn} onPress={() => draftFor(c, 'import')}>
                    <Text style={styles.draftText}>Draft from link/video</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.appBtn} onPress={() => draftFor(c, 'upload')}>
                    <Text style={styles.draftText}>Draft by hand</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}

          <Text style={styles.section}>
            Creator applications{apps.length ? ` (${apps.length})` : ''}
          </Text>
          {apps.length === 0 ? (
            <Text style={styles.empty}>Nobody waiting.</Text>
          ) : (
            apps.map(a => (
              <View key={a.user_id} style={styles.appCard}>
                <Text style={styles.rowTitle}>{a.name || a.email}</Text>
                <Text style={styles.rowMeta}>
                  {a.email}{a.username ? ` · @${a.username}` : ''} ·{' '}
                  {new Date(a.applied_at).toLocaleDateString()}
                </Text>
                {a.pitch ? <Text style={styles.pitch}>{a.pitch}</Text> : null}
                {a.links ? <Text style={styles.links}>{a.links}</Text> : null}
                <View style={styles.appActions}>
                  <TouchableOpacity
                    style={[styles.appBtn, styles.reject]}
                    onPress={() => decide(a, false)}
                    disabled={deciding === a.user_id}
                  >
                    <Text style={styles.rejectText}>Reject</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.appBtn, styles.approve]}
                    onPress={() => decide(a, true)}
                    disabled={deciding === a.user_id}
                  >
                    <Text style={styles.approveText}>
                      {deciding === a.user_id ? '…' : 'Approve'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}

          <Text style={styles.section}>
            Reported recipes{reports.length ? ` (${reports.length})` : ''}
          </Text>
          {reports.length === 0 ? (
            <Text style={styles.empty}>Nothing reported.</Text>
          ) : (
            reports.map(r => (
              <View key={r.id} style={styles.appCard}>
                <Text style={styles.rowTitle}>{r.recipe_title || r.recipe_id}</Text>
                <Text style={styles.rowMeta}>
                  {REASON_LABEL[r.reason] ?? r.reason}
                  {r.creator ? ` · by ${r.creator}` : ''}
                  {' · '}{new Date(r.created_at).toLocaleDateString()}
                  {r.recipe_exists ? '' : ' · already gone'}
                </Text>
                {r.detail ? <Text style={styles.pitch}>{r.detail}</Text> : null}
                {r.reporter ? <Text style={styles.links}>Reported by {r.reporter}</Text> : null}
                <View style={styles.appActions}>
                  <TouchableOpacity
                    style={[styles.appBtn, styles.approve]}
                    onPress={() => judge(r, false)}
                    disabled={deciding === r.id}
                  >
                    <Text style={styles.approveText}>Dismiss</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.appBtn, styles.reject]}
                    onPress={() => judge(r, true)}
                    disabled={deciding === r.id || !r.recipe_exists}
                  >
                    <Text style={styles.rejectText}>
                      {deciding === r.id ? '\u2026' : 'Take down'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}

          <Text style={styles.section}>AI gateway</Text>
          {(data.ops ?? []).length === 0 ? (
            <Text style={styles.empty}>
              No calls in this window. If that is a surprise, it is the finding.
            </Text>
          ) : (
            data.ops.map((o: any) => (
              <View key={o.op} style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle}>{o.op}</Text>
                  <Text style={styles.rowMeta}>
                    {o.calls} calls · p50 {o.p50_ms ?? '—'}ms · p95 {o.p95_ms ?? '—'}ms
                    {o.top_error ? ` · ${o.top_error}` : ''}
                  </Text>
                </View>
                <Text style={[styles.rate, Number(o.failure_rate) > 10 ? styles.bad : styles.good]}>
                  {o.failure_rate}%
                </Text>
              </View>
            ))
          )}

          <Text style={styles.section}>App errors</Text>
          {(data.errors ?? []).length === 0 ? (
            <Text style={styles.empty}>
              Nothing reported. Either it is quiet, or app_errors.sql has not been run.
            </Text>
          ) : (
            data.errors.map((e: any, i: number) => (
              <View key={i} style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle} numberOfLines={2}>{e.message}</Text>
                  <Text style={styles.rowMeta}>
                    {e.kind} · {e.users} {e.users === 1 ? 'person' : 'people'} ·{' '}
                    {String(e.update_id ?? '').slice(0, 8)}
                  </Text>
                </View>
                <Text style={[styles.rate, styles.bad]}>{e.count}</Text>
              </View>
            ))
          )}

          {m.comped > 0 && (
            <Text style={styles.warn}>
              {m.comped} comped account{m.comped === 1 ? '' : 's'} still active — clear these
              before launch.
            </Text>
          )}
          <View style={{ height: 40 }} />
        </ScrollView>
      )}
    </View>
  );
}

function Stat({ n, l, tone }: { n: unknown; l: string; tone?: 'warn' }) {
  // A missing field is not a zero. The first edition rendered `n ?? 0`, so a
  // database without recipe_purchases reported "0 recipes bought" — which
  // reads as a measurement when it is the absence of one. An em dash cannot
  // be mistaken for a number, and it is the signal that monitoring_v2.sql
  // has not been run yet.
  const missing = n === null || n === undefined;
  return (
    <View style={styles.card}>
      <Text
        style={[
          styles.cardN,
          missing && styles.cardNMissing,
          tone === 'warn' && !missing && styles.cardNWarn,
        ]}
      >
        {missing ? '—' : String(n)}
      </Text>
      <Text style={styles.cardL}>{l}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.cream },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingTop: HEADER_TOP, paddingBottom: 16,
    backgroundColor: '#FFF', borderBottomWidth: 1, borderBottomColor: '#F0F0F0',
  },
  hBtn: { width: 64 },
  back: { fontSize: 16, color: COLORS.orange, fontWeight: '600' },
  headerTitle: { fontFamily: FONTS.display, fontSize: 18, color: COLORS.navy },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 },
  errorTitle: { fontSize: 17, fontWeight: '700', color: COLORS.navy, marginBottom: 8 },
  errorText: { fontSize: 13.5, color: COLORS.warmGray, textAlign: 'center', lineHeight: 20 },

  ranges: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingVertical: 12 },
  range: {
    paddingHorizontal: 14, paddingVertical: 7, borderRadius: 10,
    backgroundColor: '#FFF', borderWidth: 1, borderColor: '#EFE7DC',
  },
  rangeOn: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  rangeText: { fontSize: 13, fontWeight: '700', color: COLORS.warmGray },
  rangeTextOn: { color: '#FFF' },

  body: { paddingHorizontal: 20, paddingBottom: 20 },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  card: {
    flexBasis: '47%', flexGrow: 1, backgroundColor: '#FFF', borderRadius: 14,
    padding: 14, borderWidth: 1, borderColor: '#EFE7DC',
  },
  cardN: { fontSize: 22, fontWeight: '800', color: COLORS.navy },
  cardNMissing: { color: '#C9BFB2' },
  cardNWarn: { color: '#C2410C' },
  cardL: { fontSize: 12, color: COLORS.warmGray, marginTop: 2 },
  note: {
    fontSize: 12, color: COLORS.warmGray, lineHeight: 18, marginTop: 10,
    backgroundColor: '#FFF7ED', borderRadius: 10, padding: 10,
    borderWidth: 1, borderColor: '#FDE4CC',
  },

  promoteBox: {
    backgroundColor: '#FFF', borderRadius: 12, padding: 12, marginBottom: 12,
    borderWidth: 1, borderColor: '#EFE7DC',
  },
  promoteLabel: { fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.navy },
  promoteHint: { fontSize: 12, color: COLORS.warmGray, lineHeight: 17, marginTop: 3, marginBottom: 9 },
  promoteRow: { flexDirection: 'row', gap: 8 },
  promoteInput: {
    flex: 1, borderWidth: 1, borderColor: '#EFE7DC', borderRadius: 9,
    paddingHorizontal: 11, paddingVertical: 9, fontSize: 14, color: COLORS.navy,
    backgroundColor: COLORS.cream,
  },
  promoteBtn: {
    paddingHorizontal: 18, justifyContent: 'center',
    borderRadius: 9, backgroundColor: COLORS.navy,
  },
  promoteBtnOff: { opacity: 0.4 },
  promoteBtnText: { color: '#FFF', fontWeight: '700', fontSize: 14 },
  draftText: { fontSize: 13, fontWeight: '600', color: COLORS.navy },
  refInput: {
    borderWidth: 1, borderColor: '#EFE7DC', borderRadius: 9, marginTop: 10,
    paddingHorizontal: 11, paddingVertical: 9, fontSize: 14, color: COLORS.navy,
    backgroundColor: COLORS.cream,
  },

  section: { fontFamily: FONTS.semibold, fontSize: 16, color: COLORS.navy, marginTop: 26, marginBottom: 10 },
  sectionFirst: { marginTop: 2 },
  empty: { fontSize: 13, color: COLORS.warmGray, lineHeight: 19 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: '#FFF', borderRadius: 12, padding: 12, marginBottom: 8,
    borderWidth: 1, borderColor: '#EFE7DC',
  },
  rowTitle: { fontSize: 13.5, fontWeight: '700', color: COLORS.navy },
  rowMeta: { fontSize: 11.5, color: COLORS.warmGray, marginTop: 3 },
  appCard: {
    backgroundColor: '#FFF', borderRadius: 12, padding: 14, marginBottom: 8,
    borderWidth: 1, borderColor: '#EFE7DC',
  },
  pitch: { fontSize: 13.5, color: COLORS.charcoal, lineHeight: 19, marginTop: 8 },
  links: { fontSize: 12.5, color: COLORS.orange, marginTop: 6 },
  appActions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  appBtn: { flex: 1, paddingVertical: 11, borderRadius: 10, alignItems: 'center' },
  reject: { backgroundColor: '#FFF', borderWidth: 1, borderColor: '#EFE7DC' },
  rejectText: { fontSize: 14, fontWeight: '700', color: '#B0402A' },
  approve: { backgroundColor: COLORS.green },
  approveText: { fontSize: 14, fontWeight: '700', color: '#FFF' },
  rate: { fontSize: 15, fontWeight: '800' },
  good: { color: COLORS.green },
  bad: { color: '#B0402A' },
  warn: {
    fontSize: 12.5, color: '#8A4B1E', backgroundColor: '#FFF3E9',
    padding: 12, borderRadius: 12, marginTop: 22, lineHeight: 18,
  },
});
