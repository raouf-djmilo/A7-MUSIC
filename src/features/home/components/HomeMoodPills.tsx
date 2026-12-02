import React, { memo } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { useTheme } from '../../../theme/ThemeContext';
import type { HomeMoodFilter } from '../../../services/recommendation/types';

interface MoodOption {
  id: HomeMoodFilter;
  labelEn: string;
  labelAr: string;
  icon: keyof typeof Ionicons.glyphMap;
}

const MOOD_OPTIONS: MoodOption[] = [
  { id: 'all', labelEn: 'For You', labelAr: 'لك', icon: 'sparkles' },
  { id: 'discover', labelEn: 'Discover', labelAr: 'اكتشاف', icon: 'compass-outline' },
  { id: 'energize', labelEn: 'Energize', labelAr: 'طاقة', icon: 'flash-outline' },
  { id: 'chill', labelEn: 'Chill', labelAr: 'استرخاء', icon: 'moon-outline' },
  { id: 'workout', labelEn: 'Workout', labelAr: 'تمارين', icon: 'pulse-outline' },
];

interface HomeMoodPillsProps {
  selectedMood: HomeMoodFilter;
  onSelectMood: (mood: HomeMoodFilter) => void;
  isAr: boolean;
  showConnectYouTubeBanner: boolean;
  youtubeSyncing: boolean;
  onConnectYouTube: () => void;
}

export const HomeMoodPills: React.FC<HomeMoodPillsProps> = memo(
  ({
    selectedMood,
    onSelectMood,
    isAr,
    showConnectYouTubeBanner,
    youtubeSyncing,
    onConnectYouTube,
  }) => {
    const { theme, isDark } = useTheme();
    const rowDirection = isAr ? 'row-reverse' : 'row';

    return (
      <View style={styles.container}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.scrollContent,
            { flexDirection: 'row' },
          ]}
        >
          {MOOD_OPTIONS.map((item) => {
            const active = selectedMood === item.id;
            return (
              <TouchableOpacity
                key={item.id}
                activeOpacity={0.82}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  onSelectMood(item.id);
                }}
              >
                <LiquidGlassSurface
                  glassStyle={active ? 'regular' : 'clear'}
                  isDark={isDark}
                  isInteractive
                  borderRadius={18}
                  style={[
                    styles.pill,
                    {
                      flexDirection: rowDirection,
                      borderColor: active
                        ? isDark
                          ? 'rgba(255, 255, 255, 0.45)'
                          : 'rgba(15, 23, 42, 0.25)'
                        : isDark
                          ? 'rgba(255,255,255,0.14)'
                          : 'rgba(15,23,42,0.10)',
                      backgroundColor: active
                        ? isDark
                          ? 'rgba(255, 255, 255, 0.22)'
                          : 'rgba(15, 23, 42, 0.12)'
                        : isDark
                          ? 'rgba(255,255,255,0.06)'
                          : 'rgba(255,255,255,0.65)',
                    },
                  ]}
                >
                  <Ionicons
                    name={item.icon}
                    size={14}
                    color={active ? (isDark ? '#FFFFFF' : '#0F172A') : theme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.pillText,
                      { color: active ? (isDark ? '#FFFFFF' : '#0F172A') : theme.textPrimary },
                    ]}
                  >
                    {isAr ? item.labelAr : item.labelEn}
                  </Text>
                </LiquidGlassSurface>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {showConnectYouTubeBanner ? (
          <TouchableOpacity
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onConnectYouTube();
            }}
            disabled={youtubeSyncing}
            activeOpacity={0.84}
            style={styles.bannerOuter}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={16}
              style={[
                styles.ytBanner,
                {
                  flexDirection: rowDirection,
                  borderColor: isDark
                    ? 'rgba(255, 255, 255, 0.22)'
                    : 'rgba(15, 23, 42, 0.12)',
                  backgroundColor: isDark
                    ? 'rgba(255, 255, 255, 0.08)'
                    : 'rgba(255, 255, 255, 0.72)',
                },
              ]}
            >
              <View
                style={[
                  styles.ytIconBadge,
                  {
                    backgroundColor: isDark
                      ? 'rgba(255, 255, 255, 0.14)'
                      : 'rgba(15, 23, 42, 0.07)',
                  },
                ]}
              >
                {youtubeSyncing ? (
                  <ActivityIndicator size="small" color={isDark ? '#FFFFFF' : '#0F172A'} />
                ) : (
                  <Ionicons name="logo-youtube" size={16} color={isDark ? '#FFFFFF' : '#0F172A'} />
                )}
              </View>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text
                  style={[
                    styles.ytTitle,
                    { color: theme.textPrimary, textAlign: isAr ? 'right' : 'left' },
                  ]}
                  numberOfLines={1}
                >
                  {isAr ? 'اربط YouTube Music' : 'Connect YouTube Music'}
                </Text>
                <Text
                  style={[
                    styles.ytSub,
                    { color: theme.textSecondary, textAlign: isAr ? 'right' : 'left' },
                  ]}
                  numberOfLines={1}
                >
                  {isAr
                    ? 'استورد إعجاباتك وقوائمك لتخصيص الصفحة الرئيسية'
                    : 'Sync your YouTube likes & playlists into your Home mix'}
                </Text>
              </View>
              <Ionicons
                name={isAr ? 'chevron-back' : 'chevron-forward'}
                size={16}
                color={theme.textSecondary}
              />
            </LiquidGlassSurface>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    marginBottom: 8,
  },
  scrollContent: {
    paddingHorizontal: 16,
    gap: 8,
    paddingVertical: 4,
  },
  pill: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  pillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  bannerOuter: {
    paddingHorizontal: 16,
    marginTop: 8,
  },
  ytBanner: {
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  ytIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ytTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  ytSub: {
    fontSize: 11.5,
    marginTop: 1,
  },
});
