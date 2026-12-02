import React, { memo, useId, useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, {
  Defs,
  LinearGradient as SvgLinearGradient,
  RadialGradient,
  Stop,
  Path,
  Circle,
  Rect,
  Line,
  Ellipse,
} from 'react-native-svg';
import type { MixCoverSpec } from '../../../services/recommendation/types';

interface A7OfficialLogoMarkProps {
  color?: '#0A0C12' | '#FFFFFF';
  variant?: 'a7music' | 'music' | 'compact';
  accentWordColor?: string;
}

/**
 * Pure SVG vector version of the official 3-stem A7 Music app mark (`assets/icon.png`),
 * crisp at any DPI and transparent over any editorial gradient or portrait.
 */
const A7OfficialLogoMark: React.FC<A7OfficialLogoMarkProps> = memo(
  ({ color = '#0A0C12', variant = 'music', accentWordColor }) => {
    const iconSize = variant === 'compact' ? 17 : 15;
    return (
      <View style={styles.brandMarkRow}>
        <Svg width={iconSize} height={iconSize} viewBox="0 0 100 100">
          {/* 3 tilted upper noteheads rising left -> right */}
          <Ellipse
            cx={31.2}
            cy={33.5}
            rx={9.2}
            ry={5.6}
            rotation={-22}
            origin="31.2, 33.5"
            fill={color}
          />
          <Ellipse
            cx={50.2}
            cy={27.5}
            rx={9.2}
            ry={5.6}
            rotation={-22}
            origin="50.2, 27.5"
            fill={color}
          />
          <Ellipse
            cx={69.2}
            cy={21.5}
            rx={9.2}
            ry={5.6}
            rotation={-22}
            origin="69.2, 21.5"
            fill={color}
          />
          {/* 3 upright vertical stems + unified slanted solid bottom beam */}
          <Path
            d="M22.4 34 L29.6 34 L29.6 74 L41.4 70 L41.4 28 L48.6 28 L48.6 67.6 L60.4 63.6 L60.4 22 L67.6 22 L67.6 68.4 Q67.6 70.6 65.4 71.4 L24.6 84.8 Q22.4 85.4 22.4 83.2 Z"
            fill={color}
          />
        </Svg>

        {variant === 'a7music' ? (
          <Text style={[styles.brandWordmarkStation, { color }]}>
            A7{' '}
            <Text style={{ color: accentWordColor || '#FA233B', fontWeight: '800' }}>
              Music
            </Text>
          </Text>
        ) : variant === 'music' ? (
          <Text style={[styles.brandWordmark, { color }]}>Music</Text>
        ) : null}
      </View>
    );
  }
);

interface MixEditorialCoverProps {
  spec?: MixCoverSpec;
  fallbackUri?: string | null;
  size?: number;
}

/**
 * 12-Theme Studio Cover Engine for Made For You playlists:
 * - Official 3-stem A7 Music vector logo on every generated cover.
 * - Portrait editorial themes (`editorial_portrait`, `africa_kinetic`,
 *   `apple_rap_brutalist`, `apple_radio_editorial`) using cached YouTube artist portraits.
 * - Crisp studio Apple Music themes (`apple_radio_station`, `apple_genre_minimal`,
 *   `silk_wave`, `sunburst_rays`, `sticky_note_pop`, `minimal_orbit`,
 *   `bauhaus_numeral`, `daylist_aurora`).
 */
export const MixEditorialCover: React.FC<MixEditorialCoverProps> = memo(
  ({ spec, fallbackUri, size: targetSize = 166 }) => {
    const size = 166;
    const rawUid = useId();
    const uid = useMemo(() => rawUid.replace(/[^a-zA-Z0-9_-]/g, ''), [rawUid]);

    const sunburstRays = useMemo(() => {
      const originX = 83;
      const originY = 178;
      const count = 26;
      const lines: Array<{ x2: number; y2: number }> = [];
      for (let i = 0; i < count; i++) {
        const angleRad = ((-168 + (i * 156) / (count - 1)) * Math.PI) / 180;
        lines.push({
          x2: originX + Math.cos(angleRad) * 240,
          y2: originY + Math.sin(angleRad) * 240,
        });
      }
      return lines;
    }, []);

    const halftoneDots = useMemo(() => {
      const pts: Array<{ cx: number; cy: number }> = [];
      for (let row = 0; row < 13; row++) {
        for (let col = 0; col < 13; col++) {
          pts.push({ cx: 9 + col * 12.4, cy: 9 + row * 12.4 });
        }
      }
      return pts;
    }, []);

    if (!spec) {
      return (
        <Image
          source={fallbackUri ? { uri: fallbackUri } : undefined}
          style={{ width: targetSize, height: targetSize }}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      );
    }

    const [c0, c1, c2] = spec.palette;
    const isTopRight = spec.logoPosition === 'top-right';
    const wordmarkVariant = spec.wordmarkVariant || 'music';
    const LogoOverlay = (
      <View style={isTopRight ? styles.logoTopRight : styles.logoTopLeft}>
        <A7OfficialLogoMark color={spec.logoColor} variant={wordmarkVariant} />
      </View>
    );

    const renderStage = (): React.ReactElement => {

    // 1. Apple Music 'R&B NOW' Editorial Artist Portrait
    if (spec.template === 'editorial_portrait' && spec.artistPortraitUri) {
      const auraId = `aura_${uid}`;
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            locations={[0, 0.52, 1]}
            start={{ x: 0.15, y: 0 }}
            end={{ x: 0.85, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
            <Defs>
              <RadialGradient id={auraId} cx="56%" cy="54%" rx="48%" ry="48%">
                <Stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.45" />
                <Stop offset="65%" stopColor={spec.accentBlob} stopOpacity="0.16" />
                <Stop offset="100%" stopColor={spec.accentBlob} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width={size} height={size} fill={`url(#${auraId})`} />
          </Svg>

          <View style={styles.portraitHeaderLeft} pointerEvents="none">
            {spec.headlineTop ? (
              <Text style={styles.portraitHeadTop} numberOfLines={1}>
                {spec.headlineTop}
              </Text>
            ) : null}
            <Text style={styles.portraitHeadMain} numberOfLines={1}>
              {spec.headlineMain}
            </Text>
          </View>

          <View style={styles.portraitStage}>
            <Image
              source={{ uri: spec.artistPortraitUri }}
              style={styles.portraitImage}
              contentFit="cover"
              contentPosition="top"
              cachePolicy="memory-disk"
              transition={120}
            />
            <LinearGradient
              colors={['transparent', 'transparent', `${c2}E6`]}
              locations={[0, 0.62, 1]}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          </View>
          {LogoOverlay}
        </View>
      );
    }

    // 2. Apple Music 'AFRICA RISING' Kinetic Chevron Portrait
    if (spec.template === 'africa_kinetic' && spec.artistPortraitUri) {
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} viewBox="0 0 166 166" style={StyleSheet.absoluteFill}>
            <Path
              d="M0 36 L68 36 L44 68 L112 68 L84 106 L166 106 M20 128 L98 128 L72 162 L156 162"
              stroke="rgba(255,255,255,0.20)"
              strokeWidth={2}
              fill="none"
            />
          </Svg>

          <View style={styles.kineticHeaderLeft} pointerEvents="none">
            <Text style={styles.kineticHeadTop} numberOfLines={1}>
              {spec.headlineTop}
            </Text>
            <Text style={styles.kineticHeadMain} numberOfLines={1}>
              {spec.headlineMain}
            </Text>
          </View>

          <View style={styles.kineticPortraitFrame}>
            <Image
              source={{ uri: spec.artistPortraitUri }}
              style={styles.portraitImage}
              contentFit="cover"
              contentPosition="top"
              cachePolicy="memory-disk"
              transition={120}
            />
            <LinearGradient
              colors={['transparent', `${c2}EB`]}
              locations={[0.55, 1]}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          </View>

          {spec.artistName ? (
            <View style={styles.kineticFooterBadge} pointerEvents="none">
              <Text style={styles.kineticArtistTag} numberOfLines={1}>
                {`>>> ${spec.artistName.toUpperCase()}`}
              </Text>
            </View>
          ) : null}

          <View style={styles.logoTopLeft}>
            <A7OfficialLogoMark color={spec.logoColor} variant="music" />
          </View>
        </View>
      );
    }

    // 3. Apple Music Broadcast Radio Station Card (Música Uno / Club / Chill / 1)
    if (spec.template === 'apple_radio_station') {
      const isGiantNumeral = spec.headlineMain.length <= 2;
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0.2, y: 0 }}
            end={{ x: 0.8, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.radioStationCenter}>
            {isGiantNumeral ? (
              <Text
                style={[styles.radioStationNumeral, { color: spec.accentBlob }]}
                numberOfLines={1}
              >
                {spec.headlineMain}
              </Text>
            ) : (
              <View style={styles.radioStationWordWrap}>
                {spec.headlineTop ? (
                  <Text
                    style={[styles.radioStationSup, { color: spec.accentBlob }]}
                    numberOfLines={1}
                  >
                    {spec.headlineTop}
                  </Text>
                ) : null}
                <Text
                  style={[styles.radioStationDisplay, { color: spec.accentBlob }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {spec.headlineMain}
                </Text>
              </View>
            )}
          </View>

          <View style={styles.radioStationFooter}>
            <A7OfficialLogoMark
              color={spec.logoColor}
              variant="a7music"
              accentWordColor={spec.accentBlob}
            />
          </View>
        </View>
      );
    }

    // 4. Apple Music 'RAP LIFE' Brutalist Halftone Poster + Acid Color Type
    if (spec.template === 'apple_rap_brutalist') {
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} viewBox="0 0 166 166" style={StyleSheet.absoluteFill}>
            {halftoneDots.map((dot, idx) => (
              <Circle
                key={`dot-${idx}`}
                cx={dot.cx}
                cy={dot.cy}
                r={1.15}
                fill="#9CA3AF"
                fillOpacity={0.34}
              />
            ))}
          </Svg>

          <View style={styles.brutalistHeadWrap} pointerEvents="none">
            <Text
              style={[styles.brutalistBigWord, { color: spec.accentBlob }]}
              numberOfLines={1}
            >
              {spec.headlineTop}
            </Text>
            <Text
              style={[styles.brutalistBigWord, styles.brutalistSecondLine, { color: spec.accentBlob }]}
              numberOfLines={1}
            >
              {spec.headlineMain}
            </Text>
          </View>

          {spec.artistPortraitUri ? (
            <View style={styles.brutalistPortraitFrame}>
              <Image
                source={{ uri: spec.artistPortraitUri }}
                style={styles.portraitImage}
                contentFit="cover"
                contentPosition="top"
                cachePolicy="memory-disk"
                transition={120}
              />
            </View>
          ) : (
            <View style={styles.brutalistAbstractBadge}>
              <Svg width={68} height={68} viewBox="0 0 68 68">
                <Circle cx={34} cy={34} r={30} fill="#111827" />
                <Circle cx={34} cy={34} r={19} stroke={spec.accentBlob} strokeWidth={2.5} fill="none" />
                <Circle cx={34} cy={34} r={6} fill={spec.accentBlob} />
              </Svg>
            </View>
          )}

          <View style={styles.logoTopRight}>
            <A7OfficialLogoMark color="#0A0C12" variant="music" />
          </View>
        </View>
      );
    }

    // 5. Apple Music 'Stations by Genre' Satin Gradient Minimalist
    if (spec.template === 'apple_genre_minimal') {
      const satGlowId = `sat_${uid}`;
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
            <Defs>
              <RadialGradient id={satGlowId} cx="78%" cy="76%" rx="68%" ry="68%">
                <Stop offset="0%" stopColor={spec.accentBlob} stopOpacity="0.62" />
                <Stop offset="100%" stopColor={c2} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width={size} height={size} fill={`url(#${satGlowId})`} />
          </Svg>
          <View style={styles.logoTopRight}>
            <A7OfficialLogoMark color={spec.logoColor} variant="music" />
          </View>
          <View style={styles.genreMinimalLabelWrap} pointerEvents="none">
            <Text style={styles.genreMinimalSub} numberOfLines={1}>
              {spec.headlineTop}
            </Text>
            <Text style={styles.genreMinimalMain} numberOfLines={2}>
              {spec.headlineMain}
            </Text>
          </View>
        </View>
      );
    }

    // 6. Apple Music 'Tokyo Highway / J-Pop Now' Broadcast Editorial Spotlight
    if (spec.template === 'apple_radio_editorial') {
      const haloId = `halo_${uid}`;
      const isDarkCard = spec.inkColor === '#FFFFFF';
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0.1, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
            <Defs>
              <RadialGradient id={haloId} cx="52%" cy="62%" rx="48%" ry="46%">
                <Stop offset="0%" stopColor={spec.accentBlob} stopOpacity="0.88" />
                <Stop offset="60%" stopColor={c1} stopOpacity="0.32" />
                <Stop offset="100%" stopColor={c0} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width={size} height={size} fill={`url(#${haloId})`} />
          </Svg>

          <View style={styles.editorialShowHeaderLeft} pointerEvents="none">
            <Text
              style={[
                styles.editorialShowTitleTop,
                { color: isDarkCard ? '#FFFFFF' : '#0A0C12' },
              ]}
              numberOfLines={1}
            >
              {spec.headlineTop}
            </Text>
            <Text
              style={[
                styles.editorialShowTitleSub,
                {
                  color: isDarkCard
                    ? 'rgba(255,255,255,0.78)'
                    : 'rgba(10,12,18,0.74)',
                },
              ]}
              numberOfLines={2}
            >
              {spec.headlineMain}
            </Text>
          </View>

          {spec.artistPortraitUri ? (
            <View style={styles.editorialSpotlightFrame}>
              <Image
                source={{ uri: spec.artistPortraitUri }}
                style={styles.portraitImage}
                contentFit="cover"
                contentPosition="top"
                cachePolicy="memory-disk"
                transition={120}
              />
            </View>
          ) : (
            <View style={styles.editorialWaveBadge} pointerEvents="none">
              <Svg width={86} height={36} viewBox="0 0 86 36">
                <Line x1={12} y1={10} x2={12} y2={26} stroke={spec.accentBlob} strokeWidth={5} strokeLinecap="round" />
                <Line x1={27} y1={4} x2={27} y2={32} stroke="#FFFFFF" strokeWidth={5} strokeLinecap="round" />
                <Line x1={43} y1={9} x2={43} y2={27} stroke={spec.accentBlob} strokeWidth={5} strokeLinecap="round" />
                <Line x1={59} y1={2} x2={59} y2={34} stroke="#FFFFFF" strokeWidth={5} strokeLinecap="round" />
                <Line x1={74} y1={12} x2={74} y2={24} stroke={spec.accentBlob} strokeWidth={5} strokeLinecap="round" />
              </Svg>
            </View>
          )}

          <View style={styles.logoTopRight}>
            <A7OfficialLogoMark color={spec.logoColor} variant="music" />
          </View>
        </View>
      );
    }

    // 7. Apple Music 'Feeling Good' Sunburst Rays
    if (spec.template === 'sunburst_rays') {
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} viewBox="0 0 166 166" style={StyleSheet.absoluteFill}>
            {sunburstRays.map((ray, idx) => (
              <Line
                key={`ray-${idx}`}
                x1="83"
                y1="178"
                x2={ray.x2}
                y2={ray.y2}
                stroke={spec.accentBlob}
                strokeWidth="2.3"
                strokeOpacity="0.72"
              />
            ))}
          </Svg>
          {LogoOverlay}
          <View style={styles.sunburstTitleWrap} pointerEvents="none">
            <Text style={[styles.sunburstTitle, { color: spec.inkColor }]} numberOfLines={1}>
              {spec.headlineMain}
            </Text>
          </View>
        </View>
      );
    }

    // 8. Apple Music 'OFFICE DJ' Sticky Note Pop-Art
    if (spec.template === 'sticky_note_pop') {
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          {LogoOverlay}
          <View
            style={[
              styles.stickyCard,
              {
                backgroundColor: spec.accentBlob,
                transform: [{ rotate: '-3.5deg' }],
              },
            ]}
          >
            {spec.headlineTop ? (
              <Text style={styles.stickyHeadTop} numberOfLines={1}>
                {spec.headlineTop}
              </Text>
            ) : null}
            <Text style={styles.stickyHeadMain} numberOfLines={2}>
              {spec.headlineMain}
            </Text>
          </View>
        </View>
      );
    }

    // 9. Apple Music 'Minimal Orbit' Sculptural Saturn Disc
    if (spec.template === 'minimal_orbit') {
      const orbId = `orb_${uid}`;
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} viewBox="0 0 166 166" style={StyleSheet.absoluteFill}>
            <Defs>
              <RadialGradient id={orbId} cx="42%" cy="38%" rx="50%" ry="50%">
                <Stop offset="0%" stopColor="#FFFBEB" stopOpacity="1" />
                <Stop offset="60%" stopColor={spec.accentBlob} stopOpacity="0.95" />
                <Stop offset="100%" stopColor="#D97706" stopOpacity="0.9" />
              </RadialGradient>
            </Defs>
            <Circle cx="83" cy="79" r="35" fill={`url(#${orbId})`} />
            <Ellipse
              cx="83"
              cy="81"
              rx="66"
              ry="16"
              rotation="-13"
              origin="83, 81"
              stroke="#B45309"
              strokeWidth="8"
              strokeOpacity="0.62"
              fill="none"
            />
          </Svg>
          {LogoOverlay}
          <View style={styles.orbitTitleWrap} pointerEvents="none">
            <Text style={[styles.orbitTitle, { color: spec.inkColor }]} numberOfLines={1}>
              {spec.headlineMain}
            </Text>
          </View>
        </View>
      );
    }

    // 10. Apple Music 'Best Songs' Sculptural Bauhaus Numerals
    if (spec.template === 'bauhaus_numeral') {
      const arc1Id = `arc1_${uid}`;
      const arc2Id = `arc2_${uid}`;
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} viewBox="0 0 166 166" style={StyleSheet.absoluteFill}>
            <Defs>
              <SvgLinearGradient id={arc1Id} x1="0%" y1="0%" x2="100%" y2="100%">
                <Stop offset="0%" stopColor="#67E8F9" stopOpacity="0.88" />
                <Stop offset="100%" stopColor={spec.accentBlob} stopOpacity="0.92" />
              </SvgLinearGradient>
              <SvgLinearGradient id={arc2Id} x1="100%" y1="0%" x2="0%" y2="100%">
                <Stop offset="0%" stopColor="#FB923C" stopOpacity="0.9" />
                <Stop offset="100%" stopColor={c1} stopOpacity="0.82" />
              </SvgLinearGradient>
            </Defs>
            <Path
              d="M-8 55 C20 6 104 4 118 68 C130 120 56 154 -8 166 Z"
              fill={`url(#${arc1Id})`}
            />
            <Path
              d="M110 8 L166 8 L166 166 L96 166 L96 76 C96 36 122 20 110 8 Z"
              fill={`url(#${arc2Id})`}
            />
          </Svg>
          {LogoOverlay}
          <View style={styles.bauhausTitleWrap} pointerEvents="none">
            {spec.headlineTop ? (
              <Text style={styles.bauhausHeadTop} numberOfLines={1}>
                {spec.headlineTop}
              </Text>
            ) : null}
            <Text style={styles.bauhausHeadMain} numberOfLines={2}>
              {spec.headlineMain}
            </Text>
          </View>
        </View>
      );
    }

    // 11. Dreamy Aurora Mesh ('daylist')
    if (spec.template === 'daylist_aurora') {
      const sunId = `sun_${uid}`;
      return (
        <View style={[styles.canvas, { width: size, height: size }]}>
          <LinearGradient
            colors={[c0, c1, c2]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
            <Defs>
              <RadialGradient id={sunId} cx="54%" cy="74%" rx="58%" ry="52%">
                <Stop offset="0%" stopColor={spec.accentBlob} stopOpacity="0.94" />
                <Stop offset="55%" stopColor={c2} stopOpacity="0.45" />
                <Stop offset="100%" stopColor={c0} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width={size} height={size} fill={`url(#${sunId})`} />
          </Svg>
          <LinearGradient
            colors={['rgba(255,255,255,0.16)', 'transparent', 'rgba(0,0,0,0.14)']}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.logoTopLeft}>
            <A7OfficialLogoMark color={spec.logoColor} variant="compact" />
          </View>
          <View style={styles.daylistTitleWrap} pointerEvents="none">
            <Text style={styles.daylistTitle} numberOfLines={1}>
              {spec.headlineMain}
            </Text>
          </View>
        </View>
      );
    }

    // 12. Apple Music 'New Music Mix' / 'Favorites Mix' Silk Liquid Wave
    const sweepId = `sweep_${uid}`;
    const orbId = `silkOrb_${uid}`;
    return (
      <View style={[styles.canvas, { width: size, height: size }]}>
        <LinearGradient
          colors={[c0, c1, c2]}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <Svg width={size} height={size} viewBox="0 0 166 166" style={StyleSheet.absoluteFill}>
          <Defs>
            <SvgLinearGradient id={sweepId} x1="0%" y1="15%" x2="100%" y2="85%">
              <Stop offset="0%" stopColor={spec.accentBlob} stopOpacity="0.72" />
              <Stop offset="55%" stopColor="#FFFFFF" stopOpacity="0.42" />
              <Stop offset="100%" stopColor={c2} stopOpacity="0.88" />
            </SvgLinearGradient>
            <RadialGradient id={orbId} cx="72%" cy="32%" rx="48%" ry="48%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.56" />
              <Stop offset="100%" stopColor={c1} stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Circle cx="118" cy="54" r="78" fill={`url(#${orbId})`} />
          <Path
            d="M0 105 C42 52 96 14 148 42 C178 58 178 118 134 152 C92 184 22 162 0 105 Z"
            fill={`url(#${sweepId})`}
          />
        </Svg>

        <View style={styles.logoTopLeft}>
          <A7OfficialLogoMark color={spec.logoColor} variant="music" />
        </View>

        <View style={styles.meshTitleWrap} pointerEvents="none">
          {spec.headlineTop ? (
            <Text style={styles.meshHeadTop} numberOfLines={1}>
              {spec.headlineTop}
            </Text>
          ) : null}
          <Text style={styles.meshHeadMain} numberOfLines={1}>
            {spec.headlineMain}
          </Text>
        </View>
      </View>
      );
    };

    const stageNode = renderStage();
    if (targetSize === 166) {
      return stageNode;
    }
    const scale = targetSize / 166;
    return (
      <View
        style={{
          width: targetSize,
          height: targetSize,
          overflow: 'hidden',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View style={{ width: 166, height: 166, transform: [{ scale }] }}>
          {stageNode}
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  canvas: {
    position: 'relative',
    overflow: 'hidden',
  },
  brandMarkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.5,
  },
  brandWordmark: {
    fontSize: 11.5,
    fontWeight: '700',
    letterSpacing: -0.35,
  },
  brandWordmarkStation: {
    fontSize: 12.5,
    fontWeight: '800',
    letterSpacing: -0.45,
  },
  logoTopLeft: {
    position: 'absolute',
    top: 10,
    left: 11,
    zIndex: 8,
  },
  logoTopRight: {
    position: 'absolute',
    top: 10,
    right: 11,
    zIndex: 8,
  },
  portraitHeaderLeft: {
    position: 'absolute',
    top: 10,
    left: 11,
    right: 62,
    zIndex: 3,
  },
  portraitHeadTop: {
    color: 'rgba(255, 255, 255, 0.90)',
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: -0.6,
    lineHeight: 18,
  },
  portraitHeadMain: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: -0.8,
    lineHeight: 22,
  },
  portraitStage: {
    position: 'absolute',
    bottom: 0,
    left: 22,
    right: 12,
    top: 40,
    borderTopLeftRadius: 68,
    borderTopRightRadius: 68,
    overflow: 'hidden',
    zIndex: 4,
  },
  portraitImage: {
    width: '100%',
    height: '100%',
  },
  kineticHeaderLeft: {
    position: 'absolute',
    top: 28,
    left: 11,
    right: 11,
    zIndex: 4,
  },
  kineticHeadTop: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '900',
    letterSpacing: -0.5,
    lineHeight: 17,
  },
  kineticHeadMain: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 17,
    fontWeight: '900',
    letterSpacing: -0.6,
    lineHeight: 19,
  },
  kineticPortraitFrame: {
    position: 'absolute',
    bottom: 0,
    left: 28,
    right: 10,
    top: 56,
    borderTopLeftRadius: 56,
    borderTopRightRadius: 56,
    overflow: 'hidden',
    zIndex: 5,
  },
  kineticFooterBadge: {
    position: 'absolute',
    bottom: 10,
    left: 12,
    right: 48,
    zIndex: 7,
  },
  kineticArtistTag: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  radioStationCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  radioStationNumeral: {
    fontSize: 78,
    fontWeight: '900',
    letterSpacing: -4,
    lineHeight: 82,
  },
  radioStationWordWrap: {
    alignItems: 'center',
  },
  radioStationSup: {
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: -0.6,
    fontStyle: 'italic',
    lineHeight: 22,
  },
  radioStationDisplay: {
    fontSize: 32,
    fontWeight: '900',
    letterSpacing: -1.4,
    fontStyle: 'italic',
    lineHeight: 34,
  },
  radioStationFooter: {
    position: 'absolute',
    bottom: 12,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 6,
  },
  brutalistHeadWrap: {
    position: 'absolute',
    top: 24,
    left: 10,
    right: 10,
    zIndex: 2,
  },
  brutalistBigWord: {
    fontSize: 40,
    fontWeight: '900',
    letterSpacing: -1.8,
    lineHeight: 40,
    textShadowColor: 'rgba(10,12,18,0.14)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  brutalistSecondLine: {
    marginLeft: 18,
    marginTop: -4,
  },
  brutalistPortraitFrame: {
    position: 'absolute',
    bottom: 0,
    left: 26,
    right: 22,
    top: 52,
    borderTopLeftRadius: 48,
    borderTopRightRadius: 48,
    overflow: 'hidden',
    zIndex: 5,
  },
  brutalistAbstractBadge: {
    position: 'absolute',
    bottom: 14,
    right: 14,
    zIndex: 5,
  },
  genreMinimalLabelWrap: {
    position: 'absolute',
    left: 13,
    right: 13,
    bottom: 12,
    zIndex: 6,
  },
  genreMinimalSub: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: -0.2,
    textTransform: 'uppercase',
  },
  genreMinimalMain: {
    color: '#FFFFFF',
    fontSize: 18.5,
    fontWeight: '800',
    letterSpacing: -0.5,
    lineHeight: 21,
  },
  editorialShowHeaderLeft: {
    position: 'absolute',
    top: 10,
    left: 11,
    right: 68,
    zIndex: 6,
  },
  editorialShowTitleTop: {
    fontSize: 12.5,
    fontWeight: '900',
    letterSpacing: -0.35,
    lineHeight: 14,
  },
  editorialShowTitleSub: {
    fontSize: 11.5,
    fontWeight: '800',
    letterSpacing: -0.3,
    lineHeight: 13,
    marginTop: 1,
  },
  editorialSpotlightFrame: {
    position: 'absolute',
    width: 96,
    height: 96,
    borderRadius: 48,
    bottom: 16,
    alignSelf: 'center',
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.22)',
    zIndex: 5,
  },
  editorialWaveBadge: {
    position: 'absolute',
    bottom: 26,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 5,
  },
  sunburstTitleWrap: {
    position: 'absolute',
    left: 12,
    right: 42,
    bottom: 11,
    zIndex: 6,
  },
  sunburstTitle: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.6,
  },
  stickyCard: {
    position: 'absolute',
    left: 26,
    right: 26,
    top: 38,
    bottom: 24,
    borderRadius: 4,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 5,
  },
  stickyHeadTop: {
    color: '#0A0C12',
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  stickyHeadMain: {
    color: '#0A0C12',
    fontSize: 18,
    fontWeight: '900',
    textAlign: 'center',
    letterSpacing: -0.5,
    marginTop: 2,
  },
  orbitTitleWrap: {
    position: 'absolute',
    left: 12,
    right: 44,
    bottom: 10,
    zIndex: 6,
  },
  orbitTitle: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  bauhausTitleWrap: {
    position: 'absolute',
    left: 12,
    right: 16,
    top: 48,
    zIndex: 6,
  },
  bauhausHeadTop: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '900',
    letterSpacing: -0.4,
  },
  bauhausHeadMain: {
    color: 'rgba(255, 255, 255, 0.86)',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: -0.3,
    lineHeight: 16,
  },
  daylistTitleWrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    zIndex: 6,
  },
  daylistTitle: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.7,
    textShadowColor: 'rgba(0,0,0,0.16)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  meshTitleWrap: {
    position: 'absolute',
    top: 32,
    left: 12,
    right: 12,
    zIndex: 6,
  },
  meshHeadTop: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.6,
    lineHeight: 23,
    textShadowColor: 'rgba(0,0,0,0.15)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  meshHeadMain: {
    color: 'rgba(255, 255, 255, 0.92)',
    fontSize: 20,
    fontWeight: '300',
    letterSpacing: -0.5,
    lineHeight: 23,
  },
});
