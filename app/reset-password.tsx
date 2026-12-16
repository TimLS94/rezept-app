import { useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, TextInput, TouchableOpacity, KeyboardAvoidingView,
  Platform, ScrollView, Alert, ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { HEADER_TOP } from '../lib/layout';
import { supabase, AUTH_REDIRECT } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { landAfterAuth } from '../lib/nav';
import { passwordProblem } from '../lib/password';

/**
 * Setting a new password after forgetting the old one.
 *
 * What this replaces: "Forgot your password?" used to call signInWithOtp — a
 * passwordless SIGN-IN. It signed you in and left your password exactly as it
 * was, with the real instruction ("open Settings") buried in an alert people
 * dismiss. A button that says it resets a password and does not reset a
 * password is the kind of thing nobody reports as a bug; they just leave.
 *
 * It also borrowed whichever email template matched the ACCOUNT's state —
 * "Magic link or OTP" for a confirmed address, "Confirm sign up" for an
 * unconfirmed one — so the same button produced different emails for
 * different people, and the template actually named "Reset password" was
 * never sent at all. resetPasswordForEmail sends that one, always.
 *
 * Two ways in, because email is read on whatever device is nearest:
 *   - the 6-digit code, typed here
 *   - the link, which lands on /auth-callback and arrives here with a
 *     recovery session already in place (step=password)
 */
export default function ResetPasswordScreen() {
  const params = useLocalSearchParams<{ email?: string; step?: string }>();
  const { refresh } = useAuth();

  const [email, setEmail] = useState(params.email ?? '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [step, setStep] = useState<'code' | 'password'>(
    params.step === 'password' ? 'password' : 'code',
  );
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  // Arriving from the link puts us straight at the password step. The session
  // is already set by /auth-callback, so there is nothing to verify.
  useEffect(() => {
    if (params.step === 'password') setStep('password');
  }, [params.step]);

  const sendCode = async () => {
    const target = email.trim();
    if (!target) {
      Alert.alert('Enter your email', 'We need the address your account uses.');
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(target, {
      redirectTo: AUTH_REDIRECT,
    });
    setBusy(false);
    if (error) {
      Alert.alert('Could not send the email', error.message);
      return;
    }
    setSent(true);
    // Supabase deliberately does not say whether an account exists, so neither
    // do we. Claiming "we sent it" for an address with no account would be a
    // lie, and naming the ones that do exist hands an attacker a user list.
    Alert.alert(
      'Check your email',
      `If ${target} has a SpoonDrop account, a message is on its way. It has a code and a link — either one works, and each works once.`,
    );
  };

  const verifyCode = async () => {
    const target = email.trim();
    const token = code.trim();
    if (!token) {
      Alert.alert('Enter the code', 'It is the code in the email we sent.');
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.verifyOtp({
      email: target,
      token,
      type: 'recovery',
    });
    setBusy(false);
    if (error) {
      // The server's reason, not a guess at it. Every failure here looks the
      // same from the outside — wrong code, expired code, and a code already
      // spent by opening the link all return the same 403 — so the only way
      // anyone learns which happened is to show what came back.
      const spent = /expired|invalid/i.test(error.message);
      Alert.alert(
        'That code did not work',
        spent
          ? `${error.message}\n\nA code is good once. If you opened the link in the same email, or asked for a newer one, this code is already spent — send a new one below.`
          : error.message,
      );
      return;
    }
    setStep('password');
  };

  const savePassword = async () => {
    const problem = passwordProblem(password, confirmation);
    if (problem) {
      Alert.alert('Check your password', problem);
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setBusy(false);
      Alert.alert('Could not set your password', error.message);
      return;
    }
    // Verifying the code signed them in, so there is nowhere to send them but
    // into the app. Asking them to log in again with a password they typed
    // ten seconds ago would be theatre.
    const role = await refresh();
    setBusy(false);
    Alert.alert('Password changed', 'You are signed in with your new password.');
    await landAfterAuth(role);
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <TouchableOpacity style={styles.back} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={24} color="#1A1A1A" />
        </TouchableOpacity>

        {step === 'code' ? (
          <>
            <Text style={styles.title}>Reset your password</Text>
            <Text style={styles.lede}>
              We will email you a code. Enter it below and you can pick a new password
              straight away — or open the link in the same email on this phone.
            </Text>

            <Text style={styles.label}>Email</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="you@example.com"
              placeholderTextColor="#999"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              editable={!sent}
            />

            {sent && (
              <>
                <Text style={styles.label}>Code from the email</Text>
                {/* No maxLength and no number pad. The length of this code is
                    a project setting (6 to 10 digits), and a field capped at
                    six silently throws away the rest of a longer one — which
                    reads to the person typing it as "the code is wrong". */}
                <TextInput
                  style={styles.input}
                  value={code}
                  onChangeText={setCode}
                  placeholder="The code we emailed you"
                  placeholderTextColor="#999"
                  autoCapitalize="none"
                  autoCorrect={false}
                  textContentType="oneTimeCode"
                  autoFocus
                />
              </>
            )}

            <TouchableOpacity
              style={[styles.primary, busy && styles.primaryDisabled]}
              onPress={sent ? verifyCode : sendCode}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="#FFF" />
              ) : (
                <Text style={styles.primaryText}>{sent ? 'Continue' : 'Email me a code'}</Text>
              )}
            </TouchableOpacity>

            {sent && (
              <>
                <TouchableOpacity
                  style={styles.secondary}
                  onPress={() => { setCode(''); sendCode(); }}
                  disabled={busy}
                >
                  <Text style={styles.secondaryText}>Send me a new code</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondary} onPress={() => { setSent(false); setCode(''); }}>
                  <Text style={styles.secondaryText}>Use a different address</Text>
                </TouchableOpacity>
              </>
            )}
          </>
        ) : (
          <>
            <Text style={styles.title}>Pick a new password</Text>
            <Text style={styles.lede}>
              This replaces your old one immediately. You stay signed in on this device.
            </Text>

            <Text style={styles.label}>New password</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="At least 6 characters"
              placeholderTextColor="#999"
              secureTextEntry
              autoFocus
            />

            <Text style={styles.label}>Repeat it</Text>
            <TextInput
              style={styles.input}
              value={confirmation}
              onChangeText={setConfirmation}
              placeholder="The same password again"
              placeholderTextColor="#999"
              secureTextEntry
            />

            <TouchableOpacity
              style={[styles.primary, busy && styles.primaryDisabled]}
              onPress={savePassword}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="#FFF" />
              ) : (
                <Text style={styles.primaryText}>Set new password</Text>
              )}
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFF' },
  scroll: { padding: 24, paddingTop: HEADER_TOP + 8, flexGrow: 1 },
  back: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: '#F5F0E8',
    alignItems: 'center', justifyContent: 'center', marginBottom: 20,
  },
  title: { fontSize: 28, fontWeight: '800', color: '#1A1A1A', marginBottom: 10 },
  lede: { fontSize: 15, lineHeight: 22, color: '#6B6459', marginBottom: 26 },
  label: { fontSize: 13, fontWeight: '700', color: '#888', marginBottom: 7, marginTop: 4 },
  input: {
    backgroundColor: '#FFF', borderRadius: 12, borderWidth: 1, borderColor: '#E0E0E0',
    padding: 14, fontSize: 15, marginBottom: 16, color: '#1A1A1A',
  },
  primary: {
    backgroundColor: '#F2701E', borderRadius: 14, paddingVertical: 16,
    alignItems: 'center', marginTop: 8,
  },
  primaryDisabled: { opacity: 0.6 },
  primaryText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  secondary: { alignItems: 'center', paddingVertical: 16 },
  secondaryText: { color: '#F2701E', fontSize: 14, fontWeight: '600' },
});
