import React, { useState } from 'react';
import {
  Pressable,
  Text,
  TextInput,
  View,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useAuth } from '../src/context/AuthContext';
import { API_URL, useTheme, useThemedStyles, type ThemeTokens } from '../src/theme';
import { ReamarcLogo3D } from '../src/ui/ReamarcLogo3D';
import { KeyboardAvoidingContainer, KeyboardAwareScrollView } from '../src/ui/KeyboardAware';

export default function LoginScreen() {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const { login, resetDevice } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetSuccess, setResetSuccess] = useState(false);

  const isDeviceConflict = /registered to another|locked to another|device/i.test(error);

  const handleResetDevice = async () => {
    try {
      await resetDevice();
      setResetSuccess(true);
      setError('');
    } catch {
      setError('Could not reset device identifier.');
    }
  };

  const onSubmit = async () => {
    setError('');
    setResetSuccess(false);
    setBusy(true);
    try {
      await login(email.trim(), password);
    } catch (err: any) {
      setError(err?.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingContainer style={styles.root}>
      <KeyboardAwareScrollView
        contentContainerStyle={styles.wrap}
        showsVerticalScrollIndicator={false}
        extraScrollHeight={36}
        extraBottomPadding={32}
      >
        <View style={{ marginBottom: 16 }}>
          <ReamarcLogo3D size={64} />
        </View>
        <Text style={styles.brand}>OneWorkLane</Text>
        <Text style={styles.sub}>Check in from your phone only</Text>
        <TextInput
          autoCapitalize="none"
          keyboardType="email-address"
          placeholder="Work email"
          placeholderTextColor={theme.textMuted}
          keyboardAppearance={theme.isDark ? 'dark' : 'light'}
          style={styles.input}
          value={email}
          onChangeText={setEmail}
        />
        <TextInput
          placeholder="Password"
          placeholderTextColor={theme.textMuted}
          keyboardAppearance={theme.isDark ? 'dark' : 'light'}
          secureTextEntry
          style={styles.input}
          value={password}
          onChangeText={setPassword}
        />
        {!!error && <Text style={styles.error}>{error}</Text>}
        {resetSuccess ? (
          <Text style={styles.success}>Phone binding cleared! Tap "Sign in" to bind this phone to your account.</Text>
        ) : null}
        <Pressable style={[styles.btn, busy && { opacity: 0.6 }]} onPress={onSubmit} disabled={busy}>
          <Text style={styles.btnText}>{busy ? 'Signing in…' : 'Sign in'}</Text>
        </Pressable>
        {isDeviceConflict || __DEV__ ? (
          <Pressable style={styles.resetBtn} onPress={handleResetDevice}>
            <Text style={styles.resetBtnText}>Clear Device Binding on this Phone</Text>
          </Pressable>
        ) : null}
        {__DEV__ ? <Text style={styles.hint}>API: {API_URL}</Text> : null}
      </KeyboardAwareScrollView>
    </KeyboardAvoidingContainer>
  );
}

const createStyles = (t: ThemeTokens) =>
  ({
    root: { flex: 1, backgroundColor: t.bg },
    wrap: { flexGrow: 1, justifyContent: 'center', padding: 24 },
    brand: { fontSize: 32, fontWeight: '800', color: t.primary, marginBottom: 6 },
    sub: { color: t.textMuted, marginBottom: 28, fontSize: 15 },
    input: {
      backgroundColor: t.inputBg,
      borderWidth: 1,
      borderColor: t.borderStrong,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingVertical: 14,
      fontSize: 16,
      color: t.text,
      marginBottom: 12,
    },
    btn: {
      backgroundColor: t.primarySolid,
      borderRadius: 14,
      paddingVertical: 16,
      alignItems: 'center',
      marginTop: 8,
    },
    btnText: { color: t.onPrimary, fontWeight: '700', fontSize: 16 },
    error: { color: t.rose, marginBottom: 8 },
    success: { color: t.emerald, marginBottom: 8, fontSize: 13, lineHeight: 18 },
    resetBtn: {
      marginTop: 14,
      paddingVertical: 12,
      alignItems: 'center',
      borderRadius: 12,
      borderWidth: 1,
      borderColor: t.borderStrong,
    },
    resetBtnText: { color: t.primary, fontWeight: '600', fontSize: 14 },
    hint: { marginTop: 18, color: t.textMuted, fontSize: 13, lineHeight: 18 },
  }) satisfies Record<string, ViewStyle | TextStyle | ImageStyle>;
