import { useEffect, useState } from 'react';
import { fetchMemberships, renewsLabel, type Membership } from '../lib/memberships';
import { exportMyData } from '../lib/dataExport';
import Avatar from '../components/Avatar';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Image,
  Alert,
  ActivityIndicator,
  Linking,
  Platform,
} from 'react-native';
import { router } from 'expo-router';
import { supabase, getCurrentUser, AUTH_REDIRECT } from '../lib/supabase';
import { pickAndUploadImage } from '../lib/storage';
import { runtimeLabel } from '../lib/version';
import * as Updates from 'expo-updates';
import { useAuth, canUploadRecipes } from '../lib/auth';
import { normalizeHandle, handleProblem } from '../lib/creatorProfile';
import { passwordProblem } from '../lib/password';
import { restorePurchases, grantPlatformEntitlement, revokePlatformEntitlement } from '../lib/purchases';
import Paywall from '../components/Paywall';
import { HEADER_TOP } from '../lib/layout';


export default function SettingsScreen() {
  const { isPremium, role, refresh } = useAuth();
  // The public profile block — avatar, display name, @handle — exists
  // because a creator's page is seen by strangers. An admin has no public
  // page, so showing it there asks them to maintain something nobody reads.
  const isCreator = role === 'creator';
  const [loading, setLoading] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [showPaywall, setShowPaywall] = useState(false);
  const [checking, setChecking] = useState(false);



  /**
   * Fetch the newest bundle now, and restart into it.
   *
   * The automatic path checks at launch and applies at the *next* launch, so
   * a fix is two cold starts away and nothing on screen says whether it has
   * arrived. This collapses that into one tap and one honest answer.
   */
  const [memberships, setMemberships] = useState<Membership[]>([]);
  useEffect(() => { fetchMemberships().then(setMemberships); }, []);

  const [exporting, setExporting] = useState(false);

  // The privacy policy has promised this since it was written. Doing it by
  // hand was always allowed; having nothing behind the promise was the part
  // that would have been noticed at the wrong moment.
  const downloadMyData = async () => {
    if (exporting) return;
    setExporting(true);
    const { error } = await exportMyData();
    setExporting(false);
    if (error) Alert.alert('Could not export', error);
  };

  const checkForUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const result = await Updates.checkForUpdateAsync();
      if (!result.isAvailable) {
        setChecking(false);
        Alert.alert('Up to date', 'You are already running the newest version.');
        return;
      }
      await Updates.fetchUpdateAsync();
      // reloadAsync does not return — the app restarts into the new bundle.
      await Updates.reloadAsync();
    } catch (e: any) {
      setChecking(false);
      Alert.alert(
        'Could not check',
        e?.message ?? 'The update server could not be reached. Try again on a better connection.',
      );
    }
  };

  // IAP subscriptions can only be cancelled in the store, so we deep-link there.
  const manageSubscription = () => {
    const url = Platform.OS === 'ios'
      ? 'https://apps.apple.com/account/subscriptions'
      : 'https://play.google.com/store/account/subscriptions';
    Linking.openURL(url).catch(() => {});
  };

  // Debug/unlock: write the entitlement via the SQL RPC, reload, and show the
  // result + current entitlement rows so we can see the gate working.
  const debugSync = async () => {
    const g = await grantPlatformEntitlement('premium_monthly');
    await refresh();
    const { data, error } = await supabase
      .from('entitlements')
      .select('scope, status, current_period_end');
    Alert.alert(
      g.ok ? 'Unlocked ✓' : 'Failed',
      `grant: ${g.ok ? 'ok' : (g.error ?? 'error')}\n` +
      `rows: ${error ? error.message : JSON.stringify(data)}`
    );
  };

  // Testing counterpart to debugSync. Kept explicitly separate from "Manage /
  // cancel subscription": that one sends you to Apple and actually stops the
  // billing, this one only makes the app forget you're premium. Conflating them
  // would be how someone thinks they cancelled and keeps getting charged.
  const debugResetPremium = async () => {
    Alert.alert(
      'Reset Premium?',
      'For testing: the app will forget you have Premium so you can see the paywall again.\n\nThis does NOT cancel a real subscription — Apple keeps billing, and the next purchase sync will restore access.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            const r = await revokePlatformEntitlement();
            await refresh();
            Alert.alert(
              r.ok ? 'Premium reset ✓' : 'Failed',
              r.ok
                ? 'You are back to a free account.'
                : `${r.error ?? 'error'}\n\nIf this says the function is missing, run supabase/run_now.sql.`,
            );
          },
        },
      ],
    );
  };

  const handleRestore = async () => {
    const r = await restorePurchases();
    if (r === 'success') {
      await refresh();
      Alert.alert('Restored', 'Your subscription is active again.');
    } else if (r === 'unavailable') {
      Alert.alert('Not available', 'Restoring purchases works in a store/dev build.');
    } else {
      Alert.alert('No purchases found', "We couldn't restore an active subscription.");
    }
  };

  // Profile
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const chooseAvatar = async () => {
    setUploadingAvatar(true);
    const url = await pickAndUploadImage('avatars');
    setUploadingAvatar(false);
    if (url) setAvatarUrl(url);
  };

  // Email
  const [email, setEmail] = useState('');
  const [newEmail, setNewEmail] = useState('');
  // The address a confirmation is outstanding for, and the code typed to
  // finish it. Held in state rather than derived, because the account's email
  // does not change until the confirmation lands.
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [emailCode, setEmailCode] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // Password
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    loadAccount();
  }, []);

  const loadAccount = async () => {
    const user = await getCurrentUser();
    if (!user) {
      setLoading(false);
      return;
    }
    setUserId(user.id);
    setEmail(user.email || '');

    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name, username, avatar_url')
      .eq('id', user.id)
      .single();

    if (profile) {
      setFullName(profile.full_name || '');
      setUsername(profile.username || '');
      setAvatarUrl(profile.avatar_url || '');
    }
    setLoading(false);
  };

  const saveProfile = async () => {
    if (!userId) return;

    // A blank handle has to be stored as null, never as ''. To a unique index
    // two accounts both holding '' are two accounts holding the same handle,
    // so the second person to save would be refused for a reason they could
    // not possibly see: their handle field was empty.
    const handle = normalizeHandle(username);
    if (handle) {
      const problem = handleProblem(handle);
      if (problem) {
        Alert.alert('Check your handle', problem);
        return;
      }
    }

    setSavingProfile(true);
    const { error } = await supabase
      .from('profiles')
      .update({
        full_name: fullName.trim(),
        username: handle || null,
        avatar_url: avatarUrl.trim(),
      })
      .eq('id', userId);
    setSavingProfile(false);

    if (error) {
      Alert.alert(
        'Could not save',
        /profiles_username_unique|duplicate key/i.test(error.message)
          ? `@${handle} is already taken. Pick another handle.`
          : error.message,
      );
      return;
    }
    Alert.alert('Saved', 'Your profile has been updated.');
  };

  const changeEmail = async () => {
    const target = newEmail.trim();
    if (!target) return;
    setSavingEmail(true);
    // Without emailRedirectTo, Supabase falls back to the project's Site URL.
    // That is the app's own scheme, which a desktop browser cannot open — so
    // anyone confirming on a computer hit an error page while the same link
    // worked on a phone. This address is a real web page and is listed in the
    // association file, so iOS opens the app and everything else reads the
    // page.
    const { error } = await supabase.auth.updateUser(
      { email: target },
      { emailRedirectTo: AUTH_REDIRECT },
    );
    setSavingEmail(false);
    if (error) {
      Alert.alert('Could not change email', error.message);
      return;
    }
    setPendingEmail(target);
    setEmailCode('');
    Alert.alert(
      'Check your email',
      `We sent a message to ${target}. Tap the link in it, or type the code it contains below — either one works.`,
    );
  };

  /**
   * Finish the change with the code instead of the link.
   *
   * The link and the code are two doors to the same thing, and the code is
   * the one that works when the email is read on a different device from the
   * one holding the app.
   *
   * With Supabase's "Secure email change" on, both the old and the new
   * address have to confirm, so one code is not always enough. Rather than
   * claim success, this re-reads the account afterwards and says plainly when
   * the second one is still outstanding.
   */
  const confirmEmailCode = async () => {
    const code = emailCode.trim();
    if (!pendingEmail || !code) {
      Alert.alert('Enter the code', 'It is the code in the email we just sent.');
      return;
    }
    setSavingEmail(true);
    const { error } = await supabase.auth.verifyOtp({
      email: pendingEmail,
      token: code,
      type: 'email_change',
    });
    if (error) {
      setSavingEmail(false);
      Alert.alert('That code did not work', error.message);
      return;
    }

    const { data } = await supabase.auth.getUser();
    setSavingEmail(false);
    const account = data?.user;
    const now = account?.email ?? '';
    // Supabase clears new_email only once every required confirmation is in,
    // so it — not the address on the account — is what says whether we are done.
    const outstanding = account?.new_email ?? '';

    if (!outstanding) {
      setPendingEmail(null);
      setEmailCode('');
      setNewEmail('');
      await refresh();
      Alert.alert('Email changed', `Your account now uses ${now}.`);
      return;
    }

    // Each address gets its own code. Point the field at whichever one has
    // not confirmed yet, or the next code is checked against the wrong
    // address and fails for a reason nobody could have guessed.
    const next =
      pendingEmail.toLowerCase() === outstanding.toLowerCase() ? now : outstanding;
    setPendingEmail(next || pendingEmail);
    setEmailCode('');
    Alert.alert(
      'One more confirmation',
      `That code was accepted. This change also has to be confirmed from ${next || 'your other address'} — open the message there and use its code or its link.`,
    );
  };

  const changePassword = async () => {
    // Shared with the reset screen, so a password accepted in one place is
    // accepted in the other.
    const problem = passwordProblem(password, confirmPassword);
    if (problem) {
      Alert.alert('Check your password', problem);
      return;
    }
    setSavingPassword(true);
    const { error } = await supabase.auth.updateUser({ password });
    setSavingPassword(false);
    if (error) {
      Alert.alert('Could not change password', error.message);
      return;
    }
    setPassword('');
    setConfirmPassword('');
    Alert.alert('Password updated', 'Your password has been changed.');
  };

  const confirmDelete = () => {
    // A creator is told more, because deleting their account reaches people
    // who are not in the room. The old text listed what the account loses and
    // said nothing about what anyone else does.
    Alert.alert(
      'Delete Account',
      isCreator
        ? 'This permanently deletes your account, family members, shopping list and your published recipes.\n\n'
          + 'People who bought a recipe keep their copy. People who pay for a membership lose access immediately — '
          + 'and Apple keeps charging them until they cancel it themselves. We cannot cancel it for them, so tell '
          + 'them before you do this.\n\n'
          + 'This cannot be undone.'
        : 'This permanently deletes your account, family members, shopping list and uploaded recipes. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: deleteAccount },
      ]
    );
  };

  const deleteAccount = async () => {
    const { data, error } = await supabase.rpc('delete_account');
    if (error) {
      Alert.alert('Could not delete account', error.message);
      return;
    }

    // delete_account() used to return void and now answers. An older database
    // still returns null, which is the success it always was.
    if (data && data.ok === false) {
      if (data.error === 'payout_pending') {
        const owed = `$${(((data.net_cents as number) ?? 0) / 100).toFixed(2)}`;
        Alert.alert(
          'You are owed money',
          `${owed} has been worked out for you and not paid yet. Deleting now would delete the record of it along with the account.\n\n`
            + 'Write to team@spoondrop.app and we will settle it first.',
        );
        return;
      }
      Alert.alert('Could not delete account', String(data.error ?? 'unknown'));
      return;
    }

    const members = Number(data?.members_affected ?? 0);
    await supabase.auth.signOut();
    router.replace('/login');
    if (members > 0) {
      // After the redirect on purpose: it is the last thing they see, and it
      // is about other people rather than about them.
      Alert.alert(
        'Your members have lost access',
        `${members} ${members === 1 ? 'person was' : 'people were'} paying for a membership to you. `
          + 'Apple will keep charging them until they cancel it themselves. Please let them know.',
      );
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color="#F2701E" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Account & Settings</Text>
        <View style={{ width: 60 }} />
      </View>

      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Public profile (avatar, name, @handle) is only relevant for creators. */}
        {isCreator && (<>
        {/* Profile picture */}
        <View style={styles.avatarWrap}>
            <Avatar uri={avatarUrl.trim()} name={fullName} size={96} />
          <TouchableOpacity style={styles.avatarButton} onPress={chooseAvatar} disabled={uploadingAvatar}>
            {uploadingAvatar ? (
              <ActivityIndicator color="#F2701E" />
            ) : (
              <Text style={styles.avatarButtonText}>📷 Change photo</Text>
            )}
          </TouchableOpacity>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Profile</Text>

          <Text style={styles.label}>Profile picture URL</Text>
          <TextInput
            style={styles.input}
            value={avatarUrl}
            onChangeText={setAvatarUrl}
            placeholder="https://…"
            placeholderTextColor="#999"
            autoCapitalize="none"
          />

          <Text style={styles.label}>Display name</Text>
          <TextInput
            style={styles.input}
            value={fullName}
            onChangeText={setFullName}
            placeholder="Your name"
            placeholderTextColor="#999"
          />

          <Text style={styles.label}>Username</Text>
          <View style={styles.usernameRow}>
            <Text style={styles.at}>@</Text>
            <TextInput
              style={[styles.input, styles.usernameInput]}
              value={username}
              // Normalised as it is typed, so this field and the Creator
              // Studio cannot disagree about what the same handle is.
              onChangeText={t => setUsername(normalizeHandle(t))}
              placeholder="handle"
              placeholderTextColor="#999"
              autoCapitalize="none"
            />
          </View>

          <TouchableOpacity style={styles.primaryButton} onPress={saveProfile} disabled={savingProfile}>
            {savingProfile ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <Text style={styles.primaryButtonText}>Save Profile</Text>
            )}
          </TouchableOpacity>
        </View>
        </>)}

        {/* Email */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Email</Text>
          <Text style={styles.currentValue}>Current: {email || '—'}</Text>
          <TextInput
            style={styles.input}
            value={newEmail}
            onChangeText={setNewEmail}
            placeholder="new@email.com"
            placeholderTextColor="#999"
            autoCapitalize="none"
            keyboardType="email-address"
          />
          <TouchableOpacity style={styles.secondaryButton} onPress={changeEmail} disabled={savingEmail}>
            {savingEmail ? (
              <ActivityIndicator color="#F2701E" />
            ) : (
              <Text style={styles.secondaryButtonText}>
                {pendingEmail ? 'Send it again' : 'Change Email'}
              </Text>
            )}
          </TouchableOpacity>

          {pendingEmail && (
            <>
              <Text style={styles.currentValue}>
                Waiting on {pendingEmail}. Tap the link in the email, or type its code here.
              </Text>
              <TextInput
                style={styles.input}
                value={emailCode}
                // Digits only, but no length cap: the code is 8 here and the
                // setting allows up to 10. slice(0, 6) was the same bug as
                // maxLength, just harder to find.
                onChangeText={t => setEmailCode(t.replace(/\D/g, ''))}
                placeholder="Code from the email"
                placeholderTextColor="#999"
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
              />
              <TouchableOpacity
                style={styles.secondaryButton}
                onPress={confirmEmailCode}
                disabled={savingEmail || !emailCode.trim()}
              >
                <Text style={styles.secondaryButtonText}>Confirm with code</Text>
              </TouchableOpacity>
            </>
          )}
        </View>

        {/* Password */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Password</Text>
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder="New password"
            placeholderTextColor="#999"
            secureTextEntry
          />
          <TextInput
            style={styles.input}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            placeholder="Confirm new password"
            placeholderTextColor="#999"
            secureTextEntry
          />
          <TouchableOpacity style={styles.secondaryButton} onPress={changePassword} disabled={savingPassword}>
            {savingPassword ? (
              <ActivityIndicator color="#F2701E" />
            ) : (
              <Text style={styles.secondaryButtonText}>Change Password</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Subscription */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Subscription</Text>
          {isPremium ? (
            <>
              <Text style={styles.subActive}>✓ Premium active</Text>
              <Text style={styles.subHint}>
                Fridge Scan, recipe import, meal planning and family portions are unlocked.
                Creator recipes are bought separately from each creator.
              </Text>
              <TouchableOpacity style={styles.secondaryButton} onPress={manageSubscription}>
                <Text style={styles.secondaryButtonText}>Manage / cancel subscription</Text>
              </TouchableOpacity>
              <Text style={styles.subFootnote}>
                Cancelling happens in your {Platform.OS === 'ios' ? 'Apple' : 'Google'} account
                settings — we can't do it from inside the app.
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.subHint}>
                Unlock Fridge Scan, recipe import, meal planning and family portions.
                Creator recipes are sold by the creators themselves and aren't included.
              </Text>
              <TouchableOpacity style={styles.primaryButton} onPress={() => setShowPaywall(true)}>
                <Text style={styles.primaryButtonText}>Unlock Premium</Text>
              </TouchableOpacity>
            </>
          )}
          <TouchableOpacity style={styles.restoreLink} onPress={handleRestore}>
            <Text style={styles.restoreLinkText}>Restore purchases</Text>
          </TouchableOpacity>
          {/* Developer controls, behind __DEV__ so they cannot ship.
              They were visible in release builds until now, and the second
              one appeared precisely when someone bought Premium — so an App
              Review tester reached a dialog of raw entitlement JSON at the
              moment they were checking the purchase worked. The unlock
              itself was never open: the server refuses it unless
              ALLOW_DEV_UNLOCK is set, and it is not. This is about what a
              finished app shows, not about access. */}
          {__DEV__ && (
            <>
              <TouchableOpacity style={styles.restoreLink} onPress={debugSync}>
                <Text style={[styles.restoreLinkText, { color: '#888' }]}>Debug: unlock &amp; check status</Text>
              </TouchableOpacity>
              {isPremium && (
                <TouchableOpacity style={styles.restoreLink} onPress={debugResetPremium}>
                  <Text style={[styles.restoreLinkText, { color: '#888' }]}>Debug: reset Premium (testing)</Text>
                </TouchableOpacity>
              )}
            </>
          )}
        </View>

        {/* Legal */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Legal</Text>
          <TouchableOpacity style={styles.legalLink} onPress={() => router.push('/privacy')}>
            <Text style={styles.legalLinkText}>Privacy Policy</Text>
            <Text style={styles.legalArrow}>›</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.legalLink} onPress={() => router.push('/terms')}>
            <Text style={styles.legalLinkText}>Terms of Service</Text>
            <Text style={styles.legalArrow}>›</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.legalLink} onPress={() => router.push('/imprint')}>
            <Text style={styles.legalLinkText}>Legal Notice (Impressum)</Text>
            <Text style={styles.legalArrow}>›</Text>
          </TouchableOpacity>
        </View>

        {/* What you are paying for, and the way out.
            The app took memberships and then never mentioned them again —
            no list, no price, no route to the page that ends them. An app
            cannot cancel a store subscription itself, but leaving someone to
            find Apple's settings unaided is not the alternative. */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Subscriptions</Text>

          <View style={styles.subRow}>
            <Text style={styles.subName}>SpoonDrop Premium</Text>
            <Text style={[styles.subState, isPremium && styles.subStateOn]}>
              {isPremium ? 'Active' : 'Not active'}
            </Text>
          </View>

          {memberships.map(m => (
            <View key={m.creatorId} style={styles.subRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.subName}>{m.name}</Text>
                <Text style={styles.subMeta}>
                  {m.priceCents != null ? `$${(m.priceCents / 100).toFixed(2)}/mo` : 'Membership'}
                  {renewsLabel(m.renewsAt) ? ` · renews ${renewsLabel(m.renewsAt)}` : ''}
                </Text>
              </View>
              <Text style={[styles.subState, styles.subStateOn]}>Active</Text>
            </View>
          ))}

          {memberships.length === 0 && (
            <Text style={styles.subMeta}>No creator memberships.</Text>
          )}

          <TouchableOpacity style={styles.legalLink} onPress={manageSubscription}>
            <Text style={styles.legalLinkText}>Manage or cancel in the App Store</Text>
            <Text style={styles.legalArrow}>›</Text>
          </TouchableOpacity>
          <Text style={styles.subMeta}>
            Subscriptions are billed by Apple, so they are cancelled there. Cancelling keeps
            your access until the period you already paid for runs out.
          </Text>
        </View>

        {/* Your data — next to the legal pages that promise it, and above the
            delete button, because the order people want is "let me see what
            you have" and only then "now get rid of it". */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Your data</Text>
          <Text style={styles.dangerText}>
            A copy of everything stored under your account, as a file you can keep.
          </Text>
          <TouchableOpacity style={styles.legalLink} onPress={downloadMyData} disabled={exporting}>
            <Text style={styles.legalLinkText}>
              {exporting ? 'Preparing…' : 'Download my data'}
            </Text>
            <Text style={styles.legalArrow}>›</Text>
          </TouchableOpacity>
        </View>

        {/* Danger zone */}
        <View style={[styles.card, styles.dangerCard]}>
          <Text style={styles.dangerTitle}>Danger Zone</Text>
          <Text style={styles.dangerText}>
            Deleting your account removes all your data permanently.
          </Text>
          <TouchableOpacity style={styles.deleteButton} onPress={confirmDelete}>
            <Text style={styles.deleteButtonText}>Delete Account</Text>
          </TouchableOpacity>
        </View>

        {role === 'admin' && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Admin</Text>
            <TouchableOpacity style={styles.legalLink} onPress={() => router.push('/admin')}>
              <Text style={styles.legalLinkText}>Dashboard</Text>
              <Text style={styles.legalArrow}>›</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Version */}
        <View style={styles.versionContainer}>
          <Text style={styles.versionText}>SpoonDrop {runtimeLabel()}</Text>
          {/* Updates normally arrive on their own: the app checks at launch
              and applies what it found at the *next* launch, so a fix is two
              cold starts away and there is no way to tell whether it has
              landed. During a beta that is a lot of guessing about whether a
              bug is still a bug or just an old bundle. This does both halves
              at once. */}
          {Updates.isEnabled && (
            <TouchableOpacity onPress={checkForUpdate} disabled={checking}>
              <Text style={styles.updateLink}>
                {checking ? 'Checking…' : 'Check for updates'}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={{ height: 40 }} />
      </ScrollView>

      <Paywall visible={showPaywall} onClose={() => setShowPaywall(false)} onSubscribed={refresh} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFF9F2' },
  center: { justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingTop: HEADER_TOP, paddingBottom: 16 },
  backButton: { width: 60 },
  backText: { fontSize: 16, color: '#F2701E', fontWeight: '600' },
  headerTitle: { fontFamily: 'Anton_400Regular', fontSize: 20, color: '#0D2B63', letterSpacing: 0.3 },
  avatarWrap: { alignItems: 'center', marginTop: 8, marginBottom: 8 },
  avatar: { width: 96, height: 96, borderRadius: 48, borderWidth: 3, borderColor: '#F2701E', backgroundColor: '#EEE' },
  avatarButton: { marginTop: 10, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: '#F2701E', backgroundColor: '#FFF5F0' },
  avatarButtonText: { color: '#F2701E', fontSize: 14, fontWeight: '700' },
  card: { backgroundColor: '#FFF', marginHorizontal: 20, marginTop: 16, borderRadius: 16, padding: 18 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: '#1A1A1A', marginBottom: 12 },
  label: { fontSize: 13, fontWeight: '600', color: '#666', marginBottom: 6, marginTop: 8 },
  input: { backgroundColor: '#F7F7F7', borderRadius: 10, padding: 14, fontSize: 15, borderWidth: 1, borderColor: '#EEE', marginBottom: 4 },
  usernameRow: { flexDirection: 'row', alignItems: 'center' },
  at: { fontSize: 18, color: '#888', marginRight: 6 },
  usernameInput: { flex: 1 },
  currentValue: { fontSize: 14, color: '#888', marginBottom: 12 },
  primaryButton: { backgroundColor: '#F2701E', padding: 16, borderRadius: 12, alignItems: 'center', marginTop: 14 },
  primaryButtonText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  secondaryButton: { padding: 14, borderRadius: 12, alignItems: 'center', marginTop: 10, borderWidth: 1, borderColor: '#F2701E' },
  secondaryButtonText: { color: '#F2701E', fontSize: 15, fontWeight: '700' },
  dangerCard: { borderWidth: 1, borderColor: '#FFCDD2' },
  dangerTitle: { fontSize: 16, fontWeight: '700', color: '#E53935', marginBottom: 6 },
  dangerText: { fontSize: 13, color: '#888', marginBottom: 14 },
  deleteButton: { padding: 16, borderRadius: 12, alignItems: 'center', backgroundColor: '#E53935' },
  deleteButtonText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  legalLink: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#F0F0F0' },
  legalLinkText: { fontSize: 15, color: '#1A1A1A' },
  legalArrow: { fontSize: 20, color: '#CCC' },
  subActive: { fontSize: 16, fontWeight: '700', color: '#3C8D40', marginBottom: 6 },
  subHint: { fontSize: 13, color: '#888', marginBottom: 12, lineHeight: 19 },
  subFootnote: { fontSize: 11.5, color: '#999', lineHeight: 17, marginTop: 8 },
  restoreLink: { alignItems: 'center', paddingVertical: 12, marginTop: 6 },
  restoreLinkText: { fontSize: 14, color: '#0D2B63', fontWeight: '600' },
  subRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F2EFE9' },
  subName: { fontSize: 15, fontWeight: '600', color: '#1A1A1A' },
  subMeta: { fontSize: 12, color: '#8A8378', marginTop: 3, lineHeight: 17 },
  subState: { fontSize: 12, fontWeight: '700', color: '#8A8378' },
  subStateOn: { color: '#3C8D40' },
  versionContainer: { alignItems: 'center', marginTop: 24 },
  versionText: { fontSize: 13, color: '#AAA' },
  updateLink: { fontSize: 13, color: '#F2701E', fontWeight: '600', marginTop: 8 },
});
