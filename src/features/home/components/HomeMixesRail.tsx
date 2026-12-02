import React, { memo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { useTheme } from '../../../theme/ThemeContext';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import type { HomeMixCollection } from '../../../services/recommendation/types';
import { HomeSectionHeader } from './HomeSectionHeader';
import { MixEditorialCover } from './MixEditorialCover';

interface HomeMixesRailProps {
  mixes: HomeMixCollection[];
  isAr: boolean;
  onOpenMix: (mix: HomeMixCollection) => void;
  onPlayMix: (mix: HomeMixCollection) => void;
}

export const HomeMixesRail: React.FC<HomeMixesRailProps> = memo(
  ({ mixes, isAr, onOpenMix }) => {
    const { theme, isDark } = useTheme();

    const renderItem = useCallback(
      ({ item }: { item: HomeMixCollection }) => (
        <TouchableOpacity
          activeOpacity={0.86}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            onOpenMix(item);
          }}
          style={styles.cardWrap}
        >
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive
            borderRadius={10}
            style={[
              styles.artBox,
              {
                borderColor: isDark
                  ? 'rgba(255,255,255,0.16)'
                  : 'rgba(15,23,42,0.08)',
              },
            ]}
          >
            <MixEditorialCover
              spec={item.coverSpec}
              fallbackUri={item.cover}
              size={166}
            />
          </LiquidGlassSurface>

          <Text
            style={[
              styles.title,
              { color: theme.textPrimary, textAlign: isAr ? 'right' : 'left' },
            ]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: theme.textSecondary, textAlign: isAr ? 'right' : 'left' },
            ]}
            numberOfLines={1}
          >
            {item.subtitle}
          </Text>
        </TouchableOpacity>
      ),
      [isDark, theme.textPrimary, theme.textSecondary, isAr, onOpenMix]
    );

    if (!mixes || mixes.length === 0) return null;

    return (
      <View style={styles.section}>
        <HomeSectionHeader
          title={isAr ? 'مختارات صُمّمت لك' : 'Made For You'}
          subtitle={
            isAr
              ? 'محطات متجددة بأغلفة ذكية تتطور مع ذوقك'
              : 'Dynamic studio mixes tailored to your taste'
          }
          isAr={isAr}
        />

        <FlatList
          horizontal
          data={mixes}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          initialNumToRender={3}
          maxToRenderPerBatch={3}
          removeClippedSubviews
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  section: {
    marginTop: 22,
  },
  listContent: {
    paddingHorizontal: 16,
    gap: 14,
  },
  cardWrap: {
    width: 166,
  },
  artBox: {
    width: 166,
    height: 166,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  title: {
    fontSize: 14.5,
    fontWeight: '700',
    marginTop: 8,
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
});
