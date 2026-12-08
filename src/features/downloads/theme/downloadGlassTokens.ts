import { Platform } from 'react-native';
import type { LibraryPalette } from '../../library/types/library.types';
import type { SupportedPlatformId } from '../types/universalDownload.types';

export interface DownloadGlassTokens {
  isDark: boolean;
  blurTint: 'systemChromeMaterialDark' | 'systemChromeMaterialLight' | 'dark' | 'light';
  blurIntensity: number;
  backdropScrim: string;
  sheetFill: string;
  sheetBorder: string;
  sheetTopHighlight: string;
  handleColor: string;
  pillTrackBg: string;
  pillTrackBorder: string;
  pillActiveBg: string;
  pillActiveBorder: string;
  controlBg: string;
  controlBorder: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  ctaBg: string;
  ctaText: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  hairline: string;
  closeBg: string;
}

/**
 * Resolves high-contrast accent colors calibrated for both Light Mode & Dark Mode
 * (e.g. Snapchat yellow & TikTok cyan stay vivid on dark glass and darken cleanly on light glass).
 */
export function resolveAdaptivePlatformAccent(
  platform: SupportedPlatformId | null | undefined,
  rawAccent: string | undefined,
  isDark: boolean
): { accent: string; softBg: string; onAccentText: string } {
  if (platform === 'snapchat') {
    return isDark
      ? { accent: '#FACC15', softBg: 'rgba(250, 204, 21, 0.18)', onAccentText: '#0F172A' }
      : { accent: '#CA8A04', softBg: 'rgba(202, 138, 4, 0.14)', onAccentText: '#FFFFFF' };
  }
  if (platform === 'tiktok') {
    return isDark
      ? { accent: '#25F4EE', softBg: 'rgba(37, 244, 238, 0.16)', onAccentText: '#0B1117' }
      : { accent: '#0D9488', softBg: 'rgba(13, 148, 136, 0.13)', onAccentText: '#FFFFFF' };
  }
  const fallback = rawAccent || (isDark ? '#38BDF8' : '#007AFF');
  return {
    accent: fallback,
    softBg: `${fallback}${isDark ? '24' : '18'}`,
    onAccentText: '#FFFFFF',
  };
}

/**
 * Unified Apple Liquid Glass tokens for all download sheets, pills, and modals.
 * Automatically adapts opacity, specular borders, and text contrast between Light & Dark Mode.
 */
export function buildDownloadGlassTokens(
  isDark: boolean,
  platform?: SupportedPlatformId | null,
  rawPlatformAccent?: string
): DownloadGlassTokens {
  const { accent, softBg, onAccentText } = resolveAdaptivePlatformAccent(
    platform,
    rawPlatformAccent,
    isDark
  );

  if (isDark) {
    return {
      isDark: true,
      blurTint: Platform.OS === 'ios' ? 'systemChromeMaterialDark' : 'dark',
      blurIntensity: Platform.OS === 'ios' ? 78 : 42,
      backdropScrim: 'rgba(0, 0, 0, 0.56)',
      sheetFill: 'rgba(20, 20, 24, 0.72)',
      sheetBorder: 'rgba(255, 255, 255, 0.10)',
      sheetTopHighlight: 'rgba(255, 255, 255, 0.12)',
      handleColor: 'rgba(255, 255, 255, 0.26)',
      pillTrackBg: 'rgba(255, 255, 255, 0.08)',
      pillTrackBorder: 'rgba(255, 255, 255, 0.10)',
      pillActiveBg: 'rgba(255, 255, 255, 0.18)',
      pillActiveBorder: 'rgba(255, 255, 255, 0.18)',
      controlBg: 'rgba(255, 255, 255, 0.075)',
      controlBorder: 'rgba(255, 255, 255, 0.12)',
      textPrimary: '#FFFFFF',
      textSecondary: 'rgba(255, 255, 255, 0.68)',
      textMuted: 'rgba(255, 255, 255, 0.44)',
      ctaBg: accent,
      ctaText: onAccentText,
      accent,
      accentSoft: softBg,
      accentText: accent,
      hairline: 'rgba(255, 255, 255, 0.10)',
      closeBg: 'rgba(255, 255, 255, 0.10)',
    };
  }

  return {
    isDark: false,
    blurTint: Platform.OS === 'ios' ? 'systemChromeMaterialLight' : 'light',
    blurIntensity: Platform.OS === 'ios' ? 82 : 45,
    backdropScrim: 'rgba(15, 23, 42, 0.28)',
    sheetFill: 'rgba(252, 253, 255, 0.80)',
    sheetBorder: 'rgba(15, 23, 42, 0.09)',
    sheetTopHighlight: 'rgba(255, 255, 255, 0.92)',
    handleColor: 'rgba(15, 23, 42, 0.18)',
    pillTrackBg: 'rgba(15, 23, 42, 0.06)',
    pillTrackBorder: 'rgba(15, 23, 42, 0.09)',
    pillActiveBg: 'rgba(255, 255, 255, 0.94)',
    pillActiveBorder: 'rgba(15, 23, 42, 0.10)',
    controlBg: 'rgba(15, 23, 42, 0.048)',
    controlBorder: 'rgba(15, 23, 42, 0.085)',
    textPrimary: '#0F172A',
    textSecondary: 'rgba(15, 23, 42, 0.62)',
    textMuted: 'rgba(15, 23, 42, 0.42)',
    ctaBg: accent,
    ctaText: onAccentText,
    accent,
    accentSoft: softBg,
    accentText: accent,
    hairline: 'rgba(15, 23, 42, 0.08)',
    closeBg: 'rgba(15, 23, 42, 0.065)',
  };
}

export function buildStandaloneLibraryPalette(isDark: boolean): LibraryPalette {
  if (isDark) {
    return {
      baseBg: '#0B0D14',
      surface: '#141822',
      surfaceSubtle: 'rgba(255, 255, 255, 0.08)',
      glassBg: 'rgba(22, 25, 36, 0.78)',
      glassBorder: 'rgba(255, 255, 255, 0.16)',
      hairline: 'rgba(255, 255, 255, 0.10)',
      textPrimary: '#FFFFFF',
      textSecondary: 'rgba(255, 255, 255, 0.66)',
      textMuted: 'rgba(255, 255, 255, 0.42)',
      accent: '#38BDF8',
      accentSoft: 'rgba(56, 189, 248, 0.18)',
      activeHighlight: 'rgba(255, 255, 255, 0.12)',
      downloadGreen: '#34D399',
    };
  }
  return {
    baseBg: '#F4F6FA',
    surface: '#FFFFFF',
    surfaceSubtle: 'rgba(15, 23, 42, 0.055)',
    glassBg: 'rgba(255, 255, 255, 0.84)',
    glassBorder: 'rgba(15, 23, 42, 0.10)',
    hairline: 'rgba(15, 23, 42, 0.08)',
    textPrimary: '#0F172A',
    textSecondary: 'rgba(15, 23, 42, 0.62)',
    textMuted: 'rgba(15, 23, 42, 0.42)',
    accent: '#007AFF',
    accentSoft: 'rgba(0, 122, 255, 0.12)',
    activeHighlight: 'rgba(15, 23, 42, 0.06)',
    downloadGreen: '#10B981',
  };
}
