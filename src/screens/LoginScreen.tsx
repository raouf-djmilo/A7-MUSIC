import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { useAuth } from '../providers/AuthProvider';
import { useTheme } from '../theme/ThemeContext';
import { useLanguageStore } from '../store/useLanguageStore';
import { ToastManager } from '../components/InAppToast';

const APP_ICON = require('../../assets/icon.png');

export const LoginScreen = ({ navigation }: any) => {
  const insets = useSafeAreaInsets();
  const { isDark } = useTheme();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const rowDirection = isAr ? 'row-reverse' : 'row';
  const writingDirection = isAr ? 'rtl' : 'ltr';

  const { signInWithGoogle } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const palette = isDark
    ? {
        bg: '#000000',
        textPrimary: '#FFFFFF',
        textSecondary: 'rgba(255, 255, 255, 0.55)',
        closeBg: 'rgba(255, 255, 255, 0.1)',
        guestBg: 'rgba(255, 255, 255, 0.08)',
        guestBorder: 'rgba(255, 255, 255, 0.14)',
      }
    : {
        bg: '#FFFFFF',
        textPrimary: '#000000',
        textSecondary: 'rgba(0, 0, 0, 0.5)',
        closeBg: 'rgba(0, 0, 0, 0.06)',
        guestBg: 'rgba(0, 0, 0, 0.05)',
        guestBorder: 'rgba(0, 0, 0, 0.08)',
      };

  const t = isAr
    ? {
        appName: 'A7 Music',
        googleBtn: 'المتابعة باستخدام Google',
        signingIn: 'جاري تسجيل الدخول...',
        guestBtn: 'المتابعة كضيف',
        successTitle: 'تم تسجيل الدخول',
      }
    : {
        appName: 'A7 Music',
        googleBtn: 'Continue with Google',
        signingIn: 'Signing in...',
        guestBtn: 'Continue as Guest',
        successTitle: 'Signed In',
      };

  const handleCloseOrGuest = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('MainTabs');
    }
  };

  const handleGoogleSignIn = async () => {
    if (signingIn) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setErrorMsg(null);
    setSigningIn(true);

    try {
      // Request clean verified Google sign-in first (no sensitive YouTube warning prompt on entry);
      // users can optionally connect YouTube later from Profile / Home.
      const { data, error } = await signInWithGoogle({ includeYouTubeScope: false });
      if (error || !data) {
        setErrorMsg(error || (isAr ? 'تعذر تسجيل الدخول.' : 'Sign in failed.'));
        return;
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      ToastManager.show({
        title: t.successTitle,
        icon: 'checkmark-circle',
        duration: 2400,
      });

      if (navigation.canGoBack()) {
        navigation.goBack();
      } else {
        navigation.navigate('MainTabs');
      }
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.bg }]}>
      {/* Top Close Button */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: insets.top + 12,
            justifyContent: isAr ? 'flex-start' : 'flex-end',
          },
        ]}
      >
        <TouchableOpacity
          onPress={handleCloseOrGuest}
          activeOpacity={0.7}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          style={[styles.closeBtn, { backgroundColor: palette.closeBg }]}
        >
          <Ionicons name="close" size={20} color={palette.textPrimary} />
        </TouchableOpacity>
      </View>

      {/* Center Clean Apple-Style Brand Identity */}
      <View style={styles.centerSection}>
        <View style={styles.logoShadow}>
          <Image
            source={APP_ICON}
            style={styles.logoImg}
            contentFit="cover"
          />
        </View>
        <Text style={[styles.brandTitle, { color: palette.textPrimary }]}>
          {t.appName}
        </Text>
      </View>

      {/* Bottom Simple Action Area */}
      <View style={[styles.bottomActions, { paddingBottom: Math.max(insets.bottom + 24, 36) }]}>
        {errorMsg ? (
          <Text style={[styles.errorText, { writingDirection }]}>{errorMsg}</Text>
        ) : null}

        <TouchableOpacity
          onPress={handleGoogleSignIn}
          disabled={signingIn}
          activeOpacity={0.86}
          style={styles.googleBtnWrap}
        >
          <LinearGradient
            colors={['#38BDF8', '#0284C7']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[styles.googleBtn, { flexDirection: rowDirection }]}
          >
            {signingIn ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="logo-google" size={19} color="#FFFFFF" />
            )}
            <Text style={[styles.googleBtnText, { writingDirection }]}>
              {signingIn ? t.signingIn : t.googleBtn}
            </Text>
          </LinearGradient>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleCloseOrGuest}
          disabled={signingIn}
          activeOpacity={0.75}
          style={[
            styles.guestBtn,
            {
              backgroundColor: palette.guestBg,
              borderColor: palette.guestBorder,
              flexDirection: rowDirection,
            },
          ]}
        >
          <Text style={[styles.guestBtnText, { color: palette.textPrimary, writingDirection }]}>
            {t.guestBtn}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 24,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  centerSection: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingBottom: 32,
  },
  logoShadow: {
    borderRadius: 22,
    marginBottom: 18,
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.25,
        shadowRadius: 20,
      },
      android: {
        elevation: 8,
      },
    }),
  },
  logoImg: {
    width: 88,
    height: 88,
    borderRadius: 22,
  },
  brandTitle: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  bottomActions: {
    width: '100%',
    gap: 12,
  },
  errorText: {
    color: '#EF4444',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 4,
  },
  googleBtnWrap: {
    width: '100%',
    borderRadius: 16,
    overflow: 'hidden',
  },
  googleBtn: {
    height: 54,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 20,
  },
  googleBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  guestBtn: {
    height: 52,
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  guestBtnText: {
    fontSize: 15,
    fontWeight: '600',
  },
});

export default LoginScreen;
