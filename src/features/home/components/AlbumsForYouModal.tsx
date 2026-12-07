import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useTheme } from '../../../theme/ThemeContext';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import { AppleReactiveBackdrop } from '../../../components/AppleReactiveBackdrop';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import {
  getUniversalStudioArtwork,
  getUniversalStudioArtworkSource,
} from '../../../utils/artworkHelper';
import { fetchExtendedAlbumsForYou } from '../../../services/recommendation';
import type { ArtistAlbumItem } from '../../../services/youtubeMusicService';

interface AlbumsForYouModalProps {
  visible: boolean;
  albums: ArtistAlbumItem[];
  seedArtists?: string[];
  scopeKey?: string;
  isAr: boolean;
  onClose: () => void;
  onSelectAlbum: (album: ArtistAlbumItem) => void;
}

const TARGET_ALBUMS_COUNT = 20;

export const AlbumsForYouModal: React.FC<AlbumsForYouModalProps> = memo(
  ({
    visible,
    albums,
    seedArtists = [],
    scopeKey = 'guest',
    isAr,
    onClose,
    onSelectAlbum,
  }) => {
    const { theme, isDark } = useTheme();
    const { safeInsets } = useDynamicOrientationMotion();

    const [displayAlbums, setDisplayAlbums] = useState<ArtistAlbumItem[]>(
      () => (albums || []).slice(0, TARGET_ALBUMS_COUNT)
    );
    const [loadingMore, setLoadingMore] = useState(false);

    useEffect(() => {
      const base = (albums || []).slice(0, TARGET_ALBUMS_COUNT);
      setDisplayAlbums(base);

      if (!visible || base.length >= TARGET_ALBUMS_COUNT) {
        setLoadingMore(false);
        return;
      }

      let alive = true;
      setLoadingMore(true);

      const artistSeeds =
        seedArtists.length > 0
          ? seedArtists
          : base.map((a) => a.artist || '').filter(Boolean);

      fetchExtendedAlbumsForYou(artistSeeds, base, TARGET_ALBUMS_COUNT, scopeKey)
        .then((expanded) => {
          if (alive && expanded.length > 0) {
            setDisplayAlbums(expanded.slice(0, TARGET_ALBUMS_COUNT));
          }
        })
        .catch(() => {})
        .finally(() => {
          if (alive) setLoadingMore(false);
        });

      return () => {
        alive = false;
      };
    }, [visible, albums, seedArtists, scopeKey]);

    const leadCoverUri = useMemo(() => {
      const first = displayAlbums[0];
      if (!first) return '';
      return getUniversalStudioArtwork(first.cover, first.title, first.artist || '');
    }, [displayAlbums]);

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const topPadding =
      Platform.OS === 'ios' ? Math.max(16, safeInsets.top * 0.45) : Math.max(safeInsets.top + 10, 22);
    const horizPadding = Math.max(16, safeInsets.horizontalEdge);

    const handlePickAlbum = useCallback(
      (item: ArtistAlbumItem) => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        onClose();
        setTimeout(() => onSelectAlbum(item), 60);
      },
      [onClose, onSelectAlbum]
    );

    const renderAlbumRow = useCallback(
      ({ item, index }: { item: ArtistAlbumItem; index: number }) => {
        const source = getUniversalStudioArtworkSource(
          item.cover,
          item.title,
          item.artist || ''
        );
        const typeLabel =
          item.type === 'ep'
            ? 'EP'
            : item.type === 'single'
              ? isAr
                ? 'أغنية منفردة'
                : 'Single'
              : isAr
                ? 'ألبوم'
                : 'Album';
        const metaParts = [
          item.artist || '',
          item.year || typeLabel,
          item.trackCount
            ? `${item.trackCount} ${isAr ? 'مقطع' : 'tracks'}`
            : '',
        ].filter(Boolean);

        return (
          <TouchableOpacity
            activeOpacity={0.78}
            onPress={() => handlePickAlbum(item)}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={16}
              style={[
                styles.albumRowCard,
                {
                  flexDirection: rowDirection,
                  backgroundColor: isDark
                    ? 'rgba(255,255,255,0.06)'
                    : 'rgba(255,255,255,0.68)',
                  borderColor: isDark
                    ? 'rgba(255,255,255,0.14)'
                    : 'rgba(255,255,255,0.78)',
                },
              ]}
            >
              <Text
                style={[
                  styles.rankIndex,
                  { color: theme.textSecondary },
                ]}
              >
                {String(index + 1).padStart(2, '0')}
              </Text>

              <CachedArtwork
                source={source}
                uri={item.cover}
                title={item.title}
                artist={item.artist}
                mediaType={item.type === 'playlist' ? 'track' : 'album'}
                style={styles.rowArtwork}
                borderRadius={10}
                priority="normal"
                allowDownscaling
                recyclingKey={`modal-${item.id}`}
              />

              <View
                style={[
                  styles.rowInfo,
                  { alignItems: isAr ? 'flex-end' : 'flex-start' },
                ]}
              >
                <Text
                  style={[
                    styles.rowTitle,
                    { color: theme.textPrimary, textAlign, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {item.title}
                </Text>
                {metaParts.length > 0 ? (
                  <Text
                    style={[
                      styles.rowMeta,
                      { color: theme.textSecondary, textAlign, writingDirection },
                    ]}
                    numberOfLines={1}
                  >
                    {metaParts.join(' • ')}
                  </Text>
                ) : null}
              </View>

              <Ionicons
                name={isAr ? 'chevron-back' : 'chevron-forward'}
                size={18}
                color={theme.textSecondary}
              />
            </LiquidGlassSurface>
          </TouchableOpacity>
        );
      },
      [
        isDark,
        isAr,
        rowDirection,
        textAlign,
        writingDirection,
        theme.textPrimary,
        theme.textSecondary,
        handlePickAlbum,
      ]
    );

    return (
      <Modal
        visible={visible}
        animationType="slide"
        presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
        onRequestClose={onClose}
      >
        <View
          style={[
            styles.modalRoot,
            { backgroundColor: isDark ? '#0B0D14' : '#ECEFF6' },
          ]}
        >
          <AppleReactiveBackdrop
            variant="collection"
            imageUri={leadCoverUri}
            fallbackTrack={
              displayAlbums[0]
                ? {
                    videoId: displayAlbums[0].id,
                    title: displayAlbums[0].title,
                    artist: displayAlbums[0].artist || '',
                    thumbnail: leadCoverUri,
                  }
                : undefined
            }
            isDark={isDark}
          />

          {/* Top Frosted Window Header */}
          <View
            style={[
              styles.modalHeaderWrap,
              {
                paddingTop: topPadding,
                paddingHorizontal: horizPadding,
                borderBottomColor: isDark
                  ? 'rgba(255,255,255,0.12)'
                  : 'rgba(15,23,42,0.08)',
              },
            ]}
          >
            <BlurView
              intensity={isDark ? 65 : 75}
              tint={isDark ? 'dark' : 'light'}
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: isDark
                    ? 'rgba(12,14,20,0.52)'
                    : 'rgba(255,255,255,0.62)',
                },
              ]}
            />

            <View style={[styles.headerContent, { flexDirection: rowDirection }]}>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text
                  style={[
                    styles.modalTitle,
                    { color: theme.textPrimary, textAlign, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {isAr ? 'ألبومات مقترحة لك' : 'Albums For You'}
                </Text>
                <Text
                  style={[
                    styles.modalCount,
                    { color: theme.textSecondary, textAlign, writingDirection },
                  ]}
                >
                  {isAr
                    ? `${displayAlbums.length} ألبوم مختار لذوقك`
                    : `${displayAlbums.length} curated albums`}
                </Text>
              </View>

              <TouchableOpacity
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  onClose();
                }}
                activeOpacity={0.78}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <LiquidGlassSurface
                  glassStyle="clear"
                  isDark={isDark}
                  isInteractive
                  borderRadius={18}
                  style={[
                    styles.closeBtn,
                    {
                      backgroundColor: isDark
                        ? 'rgba(255,255,255,0.14)'
                        : 'rgba(15,23,42,0.08)',
                      borderColor: isDark
                        ? 'rgba(255,255,255,0.22)'
                        : 'rgba(15,23,42,0.12)',
                    },
                  ]}
                >
                  <Ionicons
                    name="close"
                    size={20}
                    color={isDark ? '#FFFFFF' : '#0F172A'}
                  />
                </LiquidGlassSurface>
              </TouchableOpacity>
            </View>
          </View>

          <FlatList
            data={displayAlbums}
            keyExtractor={(item, idx) => `modal-alb-${item.id}-${idx}`}
            renderItem={renderAlbumRow}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[
              styles.listContainer,
              {
                paddingHorizontal: horizPadding,
                paddingBottom: Math.max(safeInsets.bottom + 24, 34),
              },
            ]}
            ListFooterComponent={
              loadingMore ? (
                <View style={styles.loadingMoreFooter}>
                  <ActivityIndicator
                    size="small"
                    color={isDark ? '#FFFFFF' : '#0F172A'}
                  />
                </View>
              ) : undefined
            }
          />
        </View>
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  modalHeaderWrap: {
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  headerContent: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  modalTitle: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  modalCount: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 2,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  listContainer: {
    paddingTop: 14,
    gap: 10,
  },
  albumRowCard: {
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 12,
    overflow: 'hidden',
  },
  rankIndex: {
    width: 24,
    fontSize: 12.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  rowArtwork: {
    width: 60,
    height: 60,
    borderRadius: 10,
  },
  rowInfo: {
    flex: 1,
    gap: 3,
  },
  rowTitle: {
    fontSize: 15.5,
    fontWeight: '700',
  },
  rowMeta: {
    fontSize: 13,
    fontWeight: '500',
  },
  loadingMoreFooter: {
    paddingVertical: 18,
    alignItems: 'center',
  },
});
